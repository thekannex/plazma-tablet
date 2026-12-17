// Kesim yürütücü: dosyayı SD'ye yükler, SD'den çalıştırır, 100 ms'lik durum raporlarını kayda
// yazar, kesintileri (USB, kart sıfırlaması, alarm, hata, başka cihaz) anlar; Duraklat ve DUR'da
// makineyi durdurup yumuşak sıfırlamayla SD işini bitirir (torç söner). DOM kullanmaz.
// Olaylar: 'change' (durum değişti), 'sample' (detail: örnek), 'progress' (detail: { done, total }),
//          'logerror' (kayıt depoya yazılamadı),
//          'foreign' (tablet iş yürütmüyorken makinede iş görüldü; detail: { sdFile })
// Uygulama yeniden açıldığında tabletin kendi işi (tablet-is.nc / tablet-devam.nc) sürüyorsa ve en yeni
// bitmemiş kayıt o dosyaya aitse kayda yeniden bağlanılır (reattached = true): kesim 'running' sürer.
import { uploadFile, runCommand, JOB_FILE, RESUME_FILE } from '../fluidnc/sdfile.js';
import { stopCommands } from '../safety.js';
import { locateStop } from '../gcode/resume.js';
import { interpret } from '../gcode/interp.js';

export const RECONNECT_WAIT_MS = 5000; // USB koptuktan sonra yürüyen işe yeniden bağlanma süresi
export const HALT_TIMEOUT_MS = 3000;   // '!' sonrası tam durmayı (Hold:0) bekleme sınırı
export const START_TIMEOUT_MS = 5000;  // $SD/Run cevabını bekleme sınırı
export const WCO_WAIT_MS = 1500;      // kart iş sıfırını (WCO) bildirmediyse başlamadan önce bekleme
export const DONE_SD_FALLBACK = 95;   // son torç kapatma bulunamazsa "iş bitti" için gereken SD yüzdesi
const DONE_SD_SLACK = 1;              // bayt konumu yaklaşık: yüzde puanı payı

// "İş bitti" için en son görülen SD yüzdesinin ulaşması gereken değer: son kontürün torç kapatma
// satırının dosyadaki (yaklaşık) bayt konumu. Kart dosyayı ileriden okur; yüzde yürüyen satırın önündedir.
export function donePercent(program) {
  const cs = program?.contours;
  if (!cs?.length) return DONE_SD_FALLBACK;
  const lines = program.lines;
  const upto = cs.at(-1).torchOffLine ?? lines.length - 1;
  let off = 0, total = 0;
  for (let i = 0; i < lines.length; i++) { if (i === upto) off = total; total += lines[i].raw.length + 1; }
  if (!(total > 0)) return DONE_SD_FALLBACK;
  return Math.max(0, Math.min(99, (off / total) * 100 - DONE_SD_SLACK));
}

const safeInterpret = (text) => { try { return text ? interpret(text) : null; } catch { return null; } };
const RUN_FILES = [JOB_FILE, RESUME_FILE];
// Durum raporuna göre SD işi sürüyor mu (G4 beklemesinde FluidNC Idle + SD bildirebilir)
const jobLiveOf = (st) => st?.sd != null && st.state !== 'Alarm';

const FEED_HOLD = 0x21;   // '!'
const SOFT_RESET = 0x18;
const FEED_RESET = 0x90;
const FEED_UP = 0x91;
const FEED_DOWN = 0x92;

const ALARM_RESET = 3; // hareket sürerken sıfırlandı (karşılama satırından önce gelir)
const alarmReason = (c) => (c.code === ALARM_RESET ? 'reset' : 'alarm');
const round3 = (n) => Math.round(n * 1000) / 1000;
const isHold0 = (st) => st?.state === 'Hold' && String(st.subState) === '0';
const ACTIVE = new Set(['running', 'pausing']);
const BUSY = new Set(['uploading', 'starting', 'running', 'pausing']);

export class JobRunner extends EventTarget {
  constructor({ session, log, now = () => Date.now(), reconnectMs = RECONNECT_WAIT_MS,
    haltTimeoutMs = HALT_TIMEOUT_MS, startTimeoutMs = START_TIMEOUT_MS, wcoWaitMs = WCO_WAIT_MS }) {
    super();
    this.session = session;
    this.log = log;
    this.now = now;
    this.reconnectMs = reconnectMs;
    this.haltTimeoutMs = haltTimeoutMs;
    this.startTimeoutMs = startTimeoutMs;
    this.wcoWaitMs = wcoWaitMs;

    this.state = 'idle';
    this.interruption = null; // { reason, at, exact }
    this.linkLost = false;    // USB koptu, yeniden bağlanma bekleniyor (iş hâlâ yürüyor sayılır)
    this.logId = null;
    this.runFile = null;
    this.program = null;
    this.lastSampleAt = null;
    this.reattached = false;  // uygulama yeniden açılınca süren işe bağlanıldı

    this._conn = null;
    this._lastSd = null;        // kesimde görülen son SD yüzdesi
    this._donePct = DONE_SD_FALLBACK;
    this._wco = [0, 0, 0];
    this._idleCount = 0;
    this._foreignSeen = false;
    this._lostTimer = null;
    this._halting = null;       // sürmekte olan durdurma sözü
    this._haltReason = null;
    this._stopRequested = false;
    // Bekleyen 0x18: 'halt' (durdururken bağlantı koptu) ya da 'torch' (iş bizim 0x18'imiz olmadan bitti:
    // hata, erken bitiş, USB kopukken bitiş — M3 açık kalmış olabilir). İlk Idle / Hold:0 raporunda gönderilir.
    this._pendingReset = null;
    this._errorPending = false; // 'error:' geldi, sonraki rapor işin sürüp sürmediğini söyleyecek
    this._untrackedHalt = null; // izlenmeyen işi DUR ile bitirme sözü

    // Kayıt depoya yazılamazsa arayüze bildirilir (sessiz kalmaz)
    this._onLogError = () => this.dispatchEvent(new Event('logerror'));
    log.addEventListener?.('writeerror', this._onLogError);

    this._h = {
      status: (e) => this._onStatus(e.target, e.detail),
      line: (e) => this._onLine(e.target, e.detail),
      reset: (e) => this._onReset(e.target),
      close: (e) => this._onClose(e.target),
    };
    this._onSessionChange = () => this._attach();
    session.addEventListener('change', this._onSessionChange);
    this._attach();
  }

  // ---- bağlantı izleme ----

  // Oturum yeniden bağlanınca conn değişir: dinleyiciler yenisine taşınır
  _attach() {
    const conn = this.session.conn;
    if (conn === this._conn) return;
    if (this._conn) for (const [k, fn] of Object.entries(this._h)) this._conn.removeEventListener(k, fn);
    this._conn = conn;
    if (conn) for (const [k, fn] of Object.entries(this._h)) conn.addEventListener(k, fn);
  }

  _emit() { this.dispatchEvent(new Event('change')); }

  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    this._emit();
  }

  _ours(st) {
    if (!st.sdFile || !this.runFile) return true;
    return st.sdFile === this.runFile || st.sdFile.endsWith('/' + this.runFile);
  }

  _onStatus(conn, st) {
    if (conn !== this._conn || !st) return;

    this._pendingCheck(conn, st);

    // Kartın bildirdiği WCO izlenir (her kontürde prob + G10 L20 Z sıfırını yeniden yazar)
    if (st.wcoKnown && st.wco && st.wco.some((v, i) => v !== this._wco[i])) {
      this._wco = st.wco.slice();
      if (ACTIVE.has(this.state)) this.log.note({ t: this.now(), kind: 'wco', wco: this._wco.slice() });
    }

    const jobLive = jobLiveOf(st);

    // Kopan USB'den sonra yeni bağlantının ilk raporu: iş sürüyor mu?
    if (this.linkLost && this.state === 'running') {
      if (jobLive && this._ours(st)) {
        this.linkLost = false;
        clearTimeout(this._lostTimer);
        this._emit();
      } else {
        if (jobLive) this._interrupt('other');
        else { this._interrupt('usb'); this._torchOff(conn, st); }
        return;
      }
    }

    // Kesinti (usb) yazıldıktan sonra geç bağlanıldı ve iş hâlâ yürüyor: kesintiyi geri al
    if (this.state === 'interrupted' && this.interruption?.reason === 'usb' && jobLive && this._ours(st)) {
      this.interruption = null;
      this.log.reopen();
      this._idleCount = 0;
      this._setState('running');
    }

    if (ACTIVE.has(this.state)) {
      this._sample(st);
      if (st.sd != null && this._ours(st)) this._lastSd = st.sd;
      if (this.state !== 'running') return;
      if (st.sdFile && !this._ours(st)) { this._interrupt('other'); return; }
      // 'error:' satırından sonraki rapor: iş sürüyorsa hata tabletin kendi satırınındı (yok sayılır)
      if (this._errorPending) {
        this._errorPending = false;
        if (!(jobLive && this._ours(st))) { this._interrupt('error'); this._torchOff(conn, st); return; }
      }
      if (st.state === 'Alarm') { this._interrupt('alarm'); return; }
      if (st.state === 'Idle' && st.sd == null) {
        if (++this._idleCount >= 2) {
          // İş ancak dosyanın sonuna (son torç kapatmanın ötesine) gelindiyse bitmiştir. Değilse kart iş
          // ortasında durmuş (ör. THC Nano sıfırladı ama karşılama satırı USB'ye gelmedi): kesinti.
          if (this._lastSd != null && this._lastSd >= this._donePct) this._finishDone();
          else { this._interrupt('reset'); this._torchOff(conn, st); }
        }
      } else this._idleCount = 0;
      return;
    }

    // Uygulama yeniden açıldı ve tabletin işi sürüyor: kayda yeniden bağlan
    if (this.state === 'idle' && (st.state === 'Run' || st.state === 'Hold') && jobLiveOf(st) && this._reattach(st)) return;

    // Tablet iş yürütmüyor: makinede iş görüldüyse (başka cihaz) yalnız uyar
    if (this.state === 'uploading' || this.state === 'starting') return;
    if (st.state === 'Run') {
      if (!this._foreignSeen) {
        this._foreignSeen = true;
        this.dispatchEvent(new CustomEvent('foreign', { detail: { sdFile: st.sdFile ?? null } }));
      }
    } else if (st.state !== 'Hold') this._foreignSeen = false;
  }

  // Bekleyen 0x18 (bkz. _pendingReset). Soft reset Idle / Hold:0'da konumu korur.
  _pendingCheck(conn, st) {
    const m = this._pendingReset;
    if (!m) return;
    const live = jobLiveOf(st);
    if (m === 'torch' && live) { this._pendingReset = null; return; } // iş sürüyor (ör. USB geç bağlandı)
    if (isHold0(st) || st.state === 'Idle') { conn.sendRealtime(SOFT_RESET); this._pendingReset = null; }
    else if (m === 'halt' && st.state === 'Run') conn.sendRealtime(FEED_HOLD);
    else if (st.state !== 'Hold') this._pendingReset = null;
  }

  // İş bizim 0x18'imiz olmadan bitti: torç (M3) açık kalmasın diye ilk Idle / Hold:0'da 0x18
  _torchOff(conn, st = null) {
    if (!this._pendingReset) this._pendingReset = 'torch';
    if (conn && st) this._pendingCheck(conn, st);
  }

  _reattach(st) {
    const f = st.sdFile;
    const runFile = f && RUN_FILES.find((n) => f === n || f.endsWith('/' + n));
    if (!runFile || typeof this.log.attachUnfinished !== 'function') return false;
    const entry = this.log.attachUnfinished(runFile);
    if (!entry) return false;
    this.logId = entry.id;
    this.runFile = runFile;
    this.program = safeInterpret(entry.meta?.text);
    this._donePct = donePercent(this.program);
    if (st.wcoKnown && st.wco) this._wco = st.wco.slice();
    else if (Array.isArray(entry.meta?.wco)) this._wco = entry.meta.wco.slice();
    this.interruption = null;
    this.linkLost = false;
    this.lastSampleAt = null;
    this._lastSd = st.sd;
    this._idleCount = 0;
    this._errorPending = false;
    this._stopRequested = false;
    this._foreignSeen = false;
    this.reattached = true;
    this._setState('running');
    this._sample(st);
    return true;
  }

  _sample(st) {
    const t = this.now();
    // Bu bağlantıda kart WCO'yu bildirdiyse iş konumu karttan; yoksa (yeniden bağlanınca kart WCO'yu
    // hemen göndermeyebilir) son bilinen WCO ile hesaplanır
    const w = st.wcoKnown && st.wpos ? st.wpos
      : st.mpos ? st.mpos.map((v, i) => round3(v - this._wco[i])) : (st.wpos ?? [null, null, null]);
    const sample = [t, st.state, w[0], w[1], w[2], st.sd ?? null];
    this.lastSampleAt = t;
    this.log.add(sample);
    this.dispatchEvent(new CustomEvent('sample', { detail: sample }));
  }

  _onLine(conn, c) {
    if (conn !== this._conn) return;
    if (this.state === 'running') {
      if (c.type === 'alarm') this._interrupt(alarmReason(c));
      else if (c.type === 'error') {
        // Kesinti hemen yazılmaz: sonraki durum raporu işin sürüp sürmediğini söyler
        this._errorPending = true;
        this.log.note({ t: this.now(), kind: 'error', code: c.code });
      }
    } else if (this.state === 'pausing' && c.type === 'alarm') {
      this._interrupt(alarmReason(c));
    }
  }

  // Karşılama satırı: kart yeniden başladı (THC Nano'nun 0x18'i dahil). Bizim 0x18'imiz
  // gönderildiği anda durum 'interrupted' olduğundan buraya düşmez.
  _onReset(conn) {
    if (conn !== this._conn) return;
    if (ACTIVE.has(this.state)) this._interrupt('reset');
  }

  _onClose(conn) {
    if (conn !== this._conn) return;
    this._linkDown();
  }

  _linkDown() {
    if (this.state !== 'running' || this.linkLost) return;
    // Hemen kesinti yazılmaz: kablo yeniden takılabilir, kart işi sürdürüyor olabilir
    this.linkLost = true;
    clearTimeout(this._lostTimer);
    this._lostTimer = setTimeout(() => {
      if (this.linkLost && this.state === 'running') this._interrupt('usb');
    }, this.reconnectMs);
    this._emit();
  }

  _interrupt(reason, { exact = false } = {}) {
    clearTimeout(this._lostTimer);
    this.linkLost = false;
    // USB kopukken iş bitmiş olabilir (ör. hatayla): bağlanınca Idle görülürse 0x18
    if (reason === 'usb') this._torchOff();
    this.interruption = { reason, at: this.lastSampleAt ?? this.now(), exact };
    this.log.finish(reason);
    this._setState('interrupted');
  }

  _finishDone() {
    clearTimeout(this._lostTimer);
    this.linkLost = false;
    this.log.finish('done');
    this._setState('done');
  }

  // ---- başlatma ----

  start({ fileName, text, program = null, meta = {} } = {}) {
    return this._run(JOB_FILE, { fileName, text, program, meta });
  }

  startResume({ text, program = null, meta = {} } = {}) {
    return this._run(RESUME_FILE, { fileName: meta.fileName, text, program, meta });
  }

  async _run(runFile, { fileName, text, program, meta }) {
    if (BUSY.has(this.state)) throw new Error('Kesim sürüyor');
    if (!this.session.settled()) throw new Error('Makine hazır değil');
    // İş sıfırı bilinmeden kayda [0,0,0] yazılmaz: devamda sıfır karşılaştırması anlamsız olurdu.
    // Bu bağlantıda bildirilmediyse kısa süre beklenir; olmazsa son bilinen kullanılır; o da yoksa reddedilir.
    // Önceki bağlantının WCO'su kullanılmaz (kablo değişirken sıfır değişmiş olabilir): bildirilmezse reddedilir.
    if (!this.session.status?.wcoKnown) await this._waitWco();
    if (BUSY.has(this.state)) throw new Error('Kesim sürüyor');
    if (!this.session.settled()) throw new Error('Makine hazır değil'); // beklerken durum değişmiş olabilir
    const st = this.session.status;
    if (!(st?.wcoKnown && st.wco)) throw new Error('İş sıfırı okunamadı (kart WCO bildirmedi)');
    this._wco = st.wco.slice();
    this._errorPending = false;
    this.interruption = null;
    this.linkLost = false;
    this.program = program;
    this.runFile = runFile;
    this.logId = null;
    this.lastSampleAt = null;
    this.reattached = false;
    this._lastSd = null;
    this._donePct = donePercent(program ?? safeInterpret(text));
    this._pendingReset = null;
    this._idleCount = 0;
    this._stopRequested = false;
    this._setState('uploading');

    let started;
    try {
      await uploadFile(this.session, runFile, text, (done, total) => {
        this.dispatchEvent(new CustomEvent('progress', { detail: { done, total } }));
      });
      if (this._stopRequested) throw new Error('Durduruldu');
      this._setState('starting');
      started = await this._sendRun(runCommand(runFile));
    } catch (e) {
      this._setState('idle');
      throw e;
    }

    this.logId = this.log.start({
      ...meta,
      fileName: fileName ?? meta.fileName ?? '',
      runFile,
      text,
      edits: meta.edits ?? [],
      wco: this._wco.slice(),
      startedAt: this.now(),
    });
    this._foreignSeen = false;
    this._setState('running');
    // Komut gitti ama cevap gelmeden bağlantı koptu: iş başlamış sayılır, yeniden bağlanma kuralı işler
    if (started === 'closed') this._linkDown();
    if (this._stopRequested) await this.stop();
  }

  _waitWco() {
    const conn = this.session.conn;
    return new Promise((resolve) => {
      if (!conn) { resolve(); return; }
      const done = () => { clearTimeout(timer); conn.removeEventListener('status', on); resolve(); };
      const on = (e) => { if (e.detail?.wcoKnown) done(); };
      const timer = setTimeout(done, this.wcoWaitMs);
      conn.addEventListener('status', on);
    });
  }

  // $SD/Run gönder, 'ok' bekle ('error:' gelirse ya da süre dolarsa hata).
  // Dönüş: 'ok' ya da 'closed' (gönderildikten sonra bağlantı koptu: iş başlamış olabilir)
  _sendRun(line) {
    const conn = this.session.conn;
    return new Promise((resolve, reject) => {
      let sent = false;
      const done = (err, how = 'ok') => {
        clearTimeout(timer);
        conn?.removeEventListener('line', on);
        conn?.removeEventListener('close', onClose);
        if (err) reject(err); else resolve(how);
      };
      const onClose = () => { if (sent) done(null, 'closed'); else done(new Error('Makine hazır değil')); };
      const on = (e) => {
        const c = e.detail;
        if (c.type === 'ok') done();
        else if (c.type === 'error') done(new Error('Kesim başlatılamadı (error:' + c.code + ')'));
        else if (c.type === 'alarm') done(new Error('Kesim başlatılamadı (ALARM:' + c.code + ')'));
      };
      const timer = setTimeout(() => done(new Error('Kesim başlatılamadı (cevap yok)')), this.startTimeoutMs);
      conn?.addEventListener('line', on);
      conn?.addEventListener('close', onClose);
      sent = true;
      if (!conn || !this.session.sendLine(line)) { sent = false; done(new Error('Makine hazır değil')); }
    });
  }

  // ---- durdurma ----

  // '!' gönderildikten sonra makinenin tam durmasını bekle, sonra 0x18 ile SD işini bitir.
  // Dönüş: 'hold0' (durdu, konum kesin) | 'idle' (iş zaten bitmiş) | 'alarm' | 'timeout' | 'closed'
  // shouldReset: 0x18 gönderilmeden hemen önce sorulur (ör. bu arada başka kesinti yazıldıysa gönderme)
  _haltMachine(shouldReset = () => this.state === 'pausing') {
    const conn = this.session.conn;
    return new Promise((resolve) => {
      let timer = null;
      const finish = (how) => {
        clearTimeout(timer);
        conn?.removeEventListener('status', onStatus);
        conn?.removeEventListener('close', onClose);
        if (how === 'closed') this._pendingReset = 'halt';
        // Süre dolsa da 0x18 gönderilir: torç açık kalmamalı (makine kayıyorsa alarm verir)
        else if ((how === 'hold0' || how === 'timeout') && shouldReset()) conn.sendRealtime(SOFT_RESET);
        resolve(how);
      };
      const onStatus = (e) => {
        const st = e.detail;
        if (isHold0(st)) finish('hold0');
        else if (st?.state === 'Idle') finish('idle');
        else if (st?.state === 'Alarm') finish('alarm');
      };
      const onClose = () => finish('closed');
      if (!conn || !conn.connected) { finish('closed'); return; }
      conn.addEventListener('status', onStatus);
      conn.addEventListener('close', onClose);
      timer = setTimeout(() => finish('timeout'), this.haltTimeoutMs);
    });
  }

  async _halt(reason) {
    this._haltReason = reason;
    this._setState('pausing');
    const how = await this._haltMachine();
    if (this.state !== 'pausing') return; // bu arada başka bir kesinti yazıldı (ör. alarm)
    this._interrupt(this._haltReason, { exact: how === 'hold0' || how === 'idle' });
  }

  // Duraklat: yavaşlayarak dur, tam durunca yumuşak sıfırla (torç söner, konum korunur)
  pause() {
    if (this.state === 'pausing') return this._halting;
    if (this.state !== 'running') return Promise.resolve();
    this.session.conn?.sendRealtime(FEED_HOLD);
    this._halting = this._halt('pause');
    return this._halting;
  }

  // DUR: durdurma baytları hemen; iş yürüyorsa tam durunca 0x18 ile iş bitirilir.
  // Karar makinenin durumuna göre de verilir: tabletin izlemediği bir SD işi (başka cihaz, kesinti
  // sonrası süren iş) Run ya da Hold'daysa o da bitirilir, torç Hold'da yanık kalmasın.
  stop() {
    const conn = this.session.conn;
    const st = this.session.status;
    for (const c of stopCommands(st?.state ?? null)) conn?.sendRealtime(c);
    if (this.state === 'pausing') { this._haltReason = 'stop'; return this._halting; }
    if (this.state === 'uploading' || this.state === 'starting') { this._stopRequested = true; return Promise.resolve(); }
    if (this.state === 'running') {
      this._halting = this._halt('stop');
      return this._halting;
    }
    const machineJob = st && this.session.connected
      && (st.state === 'Run' || (st.state === 'Hold' && st.sd != null));
    if (!machineJob) return Promise.resolve();
    if (!this._untrackedHalt) {
      this._untrackedHalt = this._haltMachine(() => true).finally(() => { this._untrackedHalt = null; });
    }
    return this._untrackedHalt;
  }

  // Canlı hız ayarı: +10 / -10 / 0 (100'e dön); yalnız kesim sürerken
  feedOverride(delta) {
    if (this.state !== 'running') return false;
    const code = delta > 0 ? FEED_UP : delta < 0 ? FEED_DOWN : FEED_RESET;
    return !!this.session.conn?.sendRealtime(code);
  }

  // Kalınan yer (Görev 5'in locateStop'u): son kesintinin kaydıyla
  stopPoint(program = this.program) {
    if (!program || !this.interruption) return null;
    return locateStop(program, this.log.samples, { stopAt: this.interruption.at, exact: this.interruption.exact });
  }

  dispose() {
    clearTimeout(this._lostTimer);
    this.session.removeEventListener('change', this._onSessionChange);
    this.log.removeEventListener?.('writeerror', this._onLogError);
    if (this._conn) for (const [k, fn] of Object.entries(this._h)) this._conn.removeEventListener(k, fn);
    this._conn = null;
  }
}
