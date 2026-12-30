// Seçili makineyle oturum: bağlantı, jog, makro çalıştırıcı, yeniden bağlanma.
// Olaylar: 'change' (durum, bağlantı, uyarı değiştiğinde), 'message' (ALARM / MSG satırları)
import { StepJogger, ContinuousJogger, JOG_CANCEL, SOFT_RESET } from './jog/jog.js';
import { MacroRunner } from './macros/macros.js';
import { allowedActions, stopCommands, torchOffOnStop, TORCH_OFF_LINE, boardNameOf, isNoConfig } from './safety.js';

// Bağlantı (UsbConnection) sonraki görevde eklenir; o zamana dek fabrika dışarıdan verilmelidir.
function defaultConnectionFactory() {
  throw new Error('connectionFactory verilmedi');
}

export const STALE_MS = 1500; // bu süre durum gelmezse makine "cevap vermiyor" sayılır
export const LOG_MAX = 100;
export const RECONNECT_MS = 5000; // bu süre durum gelmezse bağlantı yarı açık sayılır, yeniden kurulur
const RESUME = 0x7e; // '~'

export class Session extends EventTarget {
  constructor(machine, { connectionFactory = defaultConnectionFactory } = {}) {
    super();
    this.machine = machine;
    this.connectionFactory = connectionFactory;
    this.conn = null;
    this.closed = false;
    this.connecting = false;
    this.error = null;
    this.alarmCode = null; // son ALARM kodu; alarm bitince ya da bağlantı kopunca null
    this._epoch = 0; // makine değişince artar: eski bağlantının olayları yok sayılır
    this._retry = null;
    this._staleTimer = setInterval(() => this._checkStale(), 500);
    // Satır sırası sayaçları: "makine yerleşti mi?" kararı için
    this._seq = 0;
    this._pending = 0;
    this._lastReplySeq = 0;
    this._lastStatusSeq = 0;
    this.boardName = null; // kartın bildirdiği makine adı ($I); null: henüz sorulmadı
    this.log = []; // { time, kind: sent|ok|error|alarm|msg|info, text }

    const send = (l) => this.sendLine(l);
    const rt = (c) => this.conn?.sendRealtime(c);
    const position = () => (this.live ? this.conn.status?.mpos ?? null : null);
    this.stepJogger = new StepJogger({ sendLine: send, getPosition: position, isSettled: () => this.settled() });
    this.contJogger = new ContinuousJogger({
      sendLine: send,
      sendRealtime: rt,
      getPosition: position,
      getStatusAge: () => this.conn?.statusAge() ?? Infinity,
      canStart: () => this.settled(),
    });
    this.macroRunner = new MacroRunner({ sendLine: send });
  }

  get connected() { return !!this.conn?.connected; }
  get status() { return this.conn?.status ?? null; }
  get live() { return this.connected && this.conn.statusAge() < STALE_MS; }

  get allowed() {
    const a = allowedActions(this.status?.state ?? null, this.live);
    // Makro çalışırken jog yok (ör. prob makrosu sırasında eksen oynamasın)
    if (this.macroRunner.running) a.jog = false;
    return a;
  }

  // Makine Idle ve bu Idle raporu son gönderilen komutun cevabından sonra geldi.
  settled() {
    return this.live && this.status?.state === 'Idle' && this._pending === 0 && this._lastStatusSeq > this._lastReplySeq;
  }

  _emit() { this.dispatchEvent(new Event('change')); }

  // Kayıt akışı (durum raporları hariç), en fazla LOG_MAX satır
  addLog(kind, text) {
    this.log.push({ time: Date.now(), kind, text });
    if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
    this.dispatchEvent(new Event('log'));
  }

  // Wi-Fi kısa süre koptuğunda soket "açık" görünüp hiç veri getirmeyebilir;
  // uzun süre durum gelmezse bağlantıyı kapatıp yeniden kur.
  _checkStale() {
    // Yeni bağlantıdan henüz hiç durum gelmediyse yaş sonsuzdur: süreyi bağlandığı andan say,
    // yoksa bu denetim taze bağlantıyı ilk raporu beklemeden kapatır.
    const age = this.connected ? this.conn.statusAge() : 0;
    const silent = age === Infinity ? Date.now() - this._connAt : age;
    if (this.connected && silent > RECONNECT_MS) {
      const c = this.conn;
      this.conn = null;
      c.close();
      this._lost();
      return;
    }
    this._emit();
  }

  // Başka makineye geç (USB kablosu ya da ağdaki bir kart): eski bağlantı kapanır, yenisi açılır
  switchMachine(machine) {
    this._epoch++;
    clearTimeout(this._retry);
    this._retry = null;
    this.contJogger.stop();
    this.stepJogger.reset();
    this.macroRunner.cancel();
    const old = this.conn;
    this.conn = null;
    this.machine = machine;
    this.connecting = false;
    this.error = null;
    this.alarmCode = null;
    this._pending = 0;
    old?.close();
    this._emit();
    return this.open();
  }

  async open() {
    if (this.closed || this.connecting) return;
    const epoch = this._epoch;
    this.connecting = true;
    this._emit();
    const m = this.machine;
    const conn = this.connectionFactory({ ip: m.lastIp, port: m.port || 80, wsPort: m.wsPort, machine: m });
    // Kart sıfırlandı: bekleyen cevaplar artık gelmez
    // Kart sıfırlandı: bekleyen cevaplar artık gelmez; makine adı yeniden sorulur (ayarsız açılmış olabilir)
    conn.addEventListener('reset', () => { if (epoch === this._epoch) { this._pending = 0; this.boardName = null; this._emit(); } });
    conn.addEventListener('line', (e) => {
      if (epoch !== this._epoch) return;
      const c = e.detail;
      this._seq++;
      if (c.type === 'status') this._lastStatusSeq = this._seq;
      if (c.type === 'ok' || c.type === 'error') {
        this._lastReplySeq = this._seq;
        if (this._pending > 0) this._pending--;
      }
      if (c.type === 'alarm') this.alarmCode = c.code;
      if (c.type === 'alarm') this._pending = 0; // alarmda FluidNC bekleyen satırları atar
      if (c.type === 'ok') this.addLog('ok', 'ok');
      else if (c.type === 'error') this.addLog('error', 'error:' + c.code);
      else if (c.type === 'alarm') this.addLog('alarm', 'ALARM:' + c.code);
      else if (c.type === 'msg') {
        this.addLog('msg', c.text);
        const name = boardNameOf(c.text);
        if (name && name !== this.boardName) { this.boardName = name; this._emit(); }
      }
      else if (c.type === 'other' && c.text) this.addLog('info', c.text);
      this.stepJogger.onLine(c);
      this.macroRunner.onLine(c);
      if (c.type === 'alarm' || c.type === 'msg') this.dispatchEvent(new CustomEvent('message', { detail: c }));
    });
    conn.addEventListener('status', () => {
      if (epoch !== this._epoch) return;
      if (conn.status?.state !== 'Alarm') this.alarmCode = null;
      if (this.contJogger.active && !this.allowed.jog) this.contJogger.stop();
      this._emit();
    });
    conn.addEventListener('close', () => { if (epoch === this._epoch) this._lost(); });
    try {
      await conn.connect();
      if (this.closed || epoch !== this._epoch) { conn.close(); return; }
      this.conn = conn;
      this.boardName = null;
      this._connAt = Date.now();
      this._pending = 0;
      this.error = null;
    } catch (e) {
      if (epoch !== this._epoch) return;
      this.error = e.message;
      this._scheduleRetry();
    } finally {
      if (epoch === this._epoch) {
        this.connecting = false;
        this._emit();
      }
    }
  }

  _lost() {
    this.contJogger.stop();
    this.stepJogger.reset();
    this.macroRunner.cancel();
    this._pending = 0;
    this.alarmCode = null;
    this.error = 'Bağlantı koptu';
    this._emit();
    this._scheduleRetry();
  }

  _scheduleRetry() {
    if (this.closed || this._retry) return;
    this._retry = setTimeout(() => { this._retry = null; this.open(); }, 2000);
  }

  // Kart çöküp ayarsız açıldı mı ('Default (Test Drive)')
  get noConfig() { return isNoConfig(this.boardName); }

  sendLine(line) {
    if (!this.live) return false;
    const ok = this.conn.sendLine(line);
    if (ok) {
      this.addLog('sent', line);
      this._pending++;
      this._lastReplySeq = ++this._seq; // gönderim anı: bundan önceki durum raporları eski sayılır
    }
    return ok;
  }

  // DUR: makroyu kes, sürekli jog'u bırak, kuyruktaki jog'ları iptal et;
  // bilgisayardan iş çalışıyorsa '!' ile duraklat.
  stopAll() {
    this.macroRunner.cancel();
    this.contJogger.stop();
    this.stepJogger.reset();
    for (const c of stopCommands(this.status?.state ?? null)) this.conn?.sendRealtime(c);
    if (torchOffOnStop(this.status?.state ?? null)) this.sendLine(TORCH_OFF_LINE);
  }

  // Uygulama arka plana düştü / ekran kapandı / odak kayboldu: jog'ları (adımlı dahil) iptal et.
  // Yükleme (ham kip) sürerken jog olamaz; 0x85 XMODEM akışına karışmasın diye gönderilmez.
  // (DUR baytları ham kipte de her zaman gider: stopAll / runner.stop.)
  safetyStop() {
    const wasActive = this.contJogger.active;
    this.contJogger.stop();
    this.stepJogger.reset();
    if (!wasActive && !this.conn?.rawActive) this.conn?.sendRealtime(JOG_CANCEL);
  }

  resume() {
    this.conn?.sendRealtime(RESUME);
  }

  softReset() {
    this.conn?.sendRealtime(SOFT_RESET);
    this._pending = 0; // sıfırlama tamponu boşaltır, bekleyen cevap gelmez
    this._lastReplySeq = ++this._seq;
  }

  close() {
    this.closed = true;
    this.contJogger.stop();
    this.macroRunner.cancel();
    clearTimeout(this._retry);
    clearInterval(this._staleTimer);
    this.conn?.close();
    this.conn = null;
  }
}
