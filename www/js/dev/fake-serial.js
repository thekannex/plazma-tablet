// Sahte FluidNC seri cihazı: Node testlerinde ve tarayıcıda (?fake=1) kullanılır (Node içe aktarımı yok).
// UsbConnection'ın taşıyıcı arayüzünü sağlar: open, write, close, onData, onDetach.
// Benzetilen: durum raporu, ok, $J, $H ($HZ gibi tek eksen dahil), $X, G10 L20, G10 L2, $SD/List, $SD/Show, $SD/Run, $Xmodem/Receive,
// gerçek zamanlı baytlar (? ! ~ 0x18 0x85 0x90 0x91 0x92).

const SOH = 0x01, EOT = 0x04, ACK = 0x06, NAK = 0x15, CAN = 0x18, CRC_REQ = 0x43;
const BLOCK = 128;
const SD_PREFIX = '/sd/';
export const WELCOME = "Grbl 3.7 [FluidNC v3.7.x (usb) '$' for help]";
export const LINE_MS = 20;   // SD işinde satır başına süre (besleme ayarı %100'de)
// Süreler 100 ms'lik durum sorgusunun en az bir kez görebileceği kadar uzun
const HOLD_MS = 150;         // Hold:1 (yavaşlıyor) → Hold:0 (durdu)
const JOG_MS = 50;
const HOME_MS = 250;
const END_MS = 150;          // son satırdan sonra hareketin bitmesi (SD %100 görünür)

function crc16(bytes) {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

const enc = (s) => new TextEncoder().encode(s);
const f3 = (v) => v.map((n) => n.toFixed(3)).join(',');
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const round3 = (n) => Math.round(n * 1000) / 1000;
const unref = (t) => { if (t && t.unref) t.unref(); return t; };

// 'X10 Y-2.5' → { X: 10, Y: -2.5 }
function axisWords(text) {
  const out = {};
  for (const m of text.toUpperCase().matchAll(/([XYZ])\s*(-?\d*\.?\d+)/g)) out[m[1]] = Number(m[2]);
  return out;
}

export class FakeSerial {
  constructor() {
    this.files = new Map();       // ad → Uint8Array
    this._cb = null;
    this._detachCb = null;
    this._out = [];               // teslim edilmeyi bekleyen parçalar
    this._flushTimer = null;
    this._rx = null;              // XMODEM alma durumu
    this._corrupt = new Set();    // ilk gönderimde bozulacak blok numaraları
    this._cancelAfter = null;
    this._line = [];              // gelen komut satırı baytları
    this.closed = false;
    // Makine durumu
    this.state = 'Idle';
    this.subState = null;
    this.mpos = [0, 0, 0];
    this.wco = [0, 0, 0];
    this.feedOv = 100;
    this.job = null;              // { name, lines, line, timer, abs }
    this.lines = [];              // alınan komut satırları (test için)
    // Test ayarları
    this.okAfterUpload = true;    // EOT ACK'iyle aynı parçada 'ok'
    this.deferRunAck = true;      // FluidNC 4.1.1: $SD/Run'ın 'ok'u iş bitince gelir (false: hemen)
    this._ackOwed = false;
    this.answerSdList = true;
    this.answerSdShow = true;     // false: $SD/Show tanınmaz (error:3)
    this.showDropLine = null;     // $SD/Show çıktısında yutulacak satır (test)
    // Gerçek FluidNC gibi: hareket sürerken (Run, Hold:1, Jog, Home) 0x18 → ALARM:3, konum kaybı.
    // Varsayılan kapalı (eski testler sıfırlamadan sonra Idle bekler).
    this.alarmOnReset = false;
    this.critical = false;        // alarm 1/2/13: gerçek kart gibi sıfırlanana dek $X ve $H işe yaramaz
    this.pins = '';               // durum raporundaki Pn alanı (ör. 'PXYZ')
    // WCO alanı: null → her raporda (eski davranış); N → N raporda bir ve her değişiklikten sonra (gerçek FluidNC gibi)
    this.wcoEvery = null;
    this.sendWco = true;          // false: WCO hiç gönderilmez (test)
    this._wcoDirty = true;
    this._reports = 0;
    // SD işindeki G38.x probunun bittiği makine Z'si: sayı ya da sırayla kullanılan dizi
    this.probeZ = -40;
    // Son prob sonucu: yalnız bellekte; elektrik kesilince silinir (bkz. powerCycle)
    this.probeOk = false;
    this._prb = [0, 0, 0];
    // Okunabilen kart ayarları ('$/axes/x/max_travel_mm' → '1750.000'); boşsa yalnız 'ok' (eski davranış)
    this.settings = {};
    // SD işinde satır başına süre (tarayıcıda denemek için uzatılabilir)
    this.lineMs = LINE_MS;
    // true: detach() sonrası kablo attach() çağrılana dek takılmaz (open hata verir)
    this.holdDetach = false;
    this._unplugged = false;
  }

  // --- taşıyıcı arayüzü ---

  async open() {
    if (this._unplugged) throw new Error('USB aygıtı bulunamadı');
    this.closed = false;
    this._wcoDirty = true; // FluidNC gibi: bağlantıdan sonraki ilk raporda WCO
  }

  close() {
    this.closed = true;
    this._out = [];
  }

  onData(cb) {
    this._cb = cb;
    this._schedule();
  }

  onDetach(cb) { this._detachCb = cb; }

  // Test kancası: kablo yeniden takıldı (holdDetach açıkken)
  attach() { this._unplugged = false; }

  // Test kancası: USB kablosu çekildi
  detach() {
    this._unplugged = this.holdDetach;
    this.closed = true;
    this._out = [];
    this._detachCb?.();
  }

  // Çıktı sırayla ve eşzamansız teslim edilir (gerçek seri hat gibi: cevap, yazan çağrının içinde gelmez)
  _emit(bytes) {
    if (this.closed) return;
    this._out.push(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes));
    this._schedule();
  }

  _schedule() {
    if (this._flushTimer || !this._cb || !this._out.length) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      const o = this._out; this._out = [];
      for (const b of o) if (this._cb && !this.closed) this._cb(b);
      this._schedule();
    }, 0);
  }

  _say(text) { this._emit(enc(text + '\r\n')); }

  corruptBlock(n) { this._corrupt.add(n); }

  // --- test kancaları ---

  // Kartın kendisinden bir satır (ör. 'error:20', '[MSG:...]')
  inject(text) { this._say(text); }

  // Alarm (ör. sınır anahtarı): iş durur, ALARM:<kod>
  alarm(code = 1) {
    this._stopJob();
    this.critical = [1, 2, 13].includes(code);
    this._setState('Alarm');
    this._say('ALARM:' + code);
  }

  _prbLine() { return `[PRB:${f3(this._prb)}:${this.probeOk ? 1 : 0}]`; }

  // Elektrik kesilip geldi: iş ve konum gider, prob kaydı silinir, kart Home bekler. Hat da kopar
  // (USB: detach, ağ: istemci kapanır); iş sıfırı (WCO) kalıcı hafızada olduğundan durur.
  powerCycle() {
    if (this.job) clearTimeout(this.job.timer);
    this.job = null;
    this._ackOwed = false;
    this._line = [];
    this._out = [];
    this.mpos = [0, 0, 0];
    this.probeOk = false;
    this._prb = [0, 0, 0];
    this._setState('Alarm');
  }

  // Bu hattın dışından (THC Nano uart1'den) gelen yumuşak sıfırlama
  externalReset() { this._softReset(); }

  // Başka cihazdan (Wi-Fi) gelen komut satırı; cevabı da bu hatta görünmez ama durum raporları görür
  foreignCommand(line) {
    const out = this._out.length;
    this._command(line);
    this._out.splice(out); // cevap diğer cihaza gider
  }
  cancelAfter(n) { this._cancelAfter = n; }

  // --- XMODEM alıcı ---

  // XMODEM alma kipine gir: ilk blok gelene dek 'C' gönder. ok: bitince 'ok' de ($Xmodem/Receive gibi)
  startReceive(name, { ok = false } = {}) {
    this._rx = { name, buf: [], data: [], expected: 1, acked: 0, started: false, dead: false, timer: null, ok };
    this._emit([CRC_REQ]);
    this._rx.timer = unref(setInterval(() => {
      if (this._rx && !this._rx.started) this._emit([CRC_REQ]);
    }, 3000));
  }

  _finishRx() {
    if (this._rx?.timer) clearInterval(this._rx.timer);
  }

  _rxWrite(bytes) {
    const rx = this._rx;
    if (rx.dead) return;
    rx.buf.push(...bytes);
    for (;;) {
      if (rx.buf[0] === EOT) {
        rx.buf.shift();
        this.files.set(rx.name, Uint8Array.from(rx.data));
        this._finishRx(); this._rx = null;
        // FluidNC son ACK'in hemen ardından 'ok' yollar: ikisi aynı parçada gelir
        this._emit(rx.ok && this.okAfterUpload ? [ACK, ...enc('ok\r\n')] : [ACK]);
        return;
      }
      if (rx.buf[0] !== SOH) { rx.buf.shift(); if (!rx.buf.length) return; continue; }
      if (rx.buf.length < 3 + BLOCK + 2) return;
      const pkt = rx.buf.splice(0, 3 + BLOCK + 2);
      rx.started = true;
      const num = pkt[1];
      const body = pkt.slice(3, 3 + BLOCK);
      if (this._corrupt.has(num)) { this._corrupt.delete(num); body[0] ^= 0xff; } // hat gürültüsü
      const crc = (pkt[3 + BLOCK] << 8) | pkt[4 + BLOCK];
      if (pkt[2] !== 0xff - num || crc16(body) !== crc) { this._emit([NAK]); continue; }
      if (num === (rx.expected & 0xff)) {
        rx.data.push(...body);
        rx.expected++; rx.acked++;
      } // yinelenen blok: yalnız ACK
      this._emit([ACK]);
      if (this._cancelAfter !== null && rx.acked >= this._cancelAfter) {
        rx.dead = true; this._finishRx(); this._rx = null;
        this._emit([CAN, CAN]);
        return;
      }
    }
  }

  // --- gelen baytlar ---

  write(bytes) {
    if (this.closed) return;
    if (this._rx) { this._rxWrite(bytes); return; }
    for (const b of bytes) {
      if (this._rx) { this._rxWrite([b]); continue; } // önceki komut XMODEM'i başlattı
      if (this._realtime(b)) continue;
      if (b === 0x0a || b === 0x0d) {
        if (this._line.length) {
          const line = new TextDecoder().decode(Uint8Array.from(this._line)).trim();
          this._line = [];
          if (line) this._command(line);
        }
        continue;
      }
      this._line.push(b);
    }
  }

  _realtime(b) {
    switch (b) {
      case 0x3f: this._report(); return true;
      case 0x21: this._feedHold(); return true;
      case 0x7e: this._cycleStart(); return true;
      case 0x18: this._softReset(); return true;
      case 0x85: if (this.state === 'Jog') { clearTimeout(this._jogTimer); this._setState('Idle'); } return true;
      case 0x90: this.feedOv = 100; return true;
      case 0x91: this.feedOv = clamp(this.feedOv + 10, 10, 200); return true;
      case 0x92: this.feedOv = clamp(this.feedOv - 10, 10, 200); return true;
      default: return b >= 0x80; // diğer genişletilmiş gerçek zamanlı baytlar yok sayılır
    }
  }

  _setState(state, subState = null) { this.state = state; this.subState = subState; }

  _report() {
    const st = this.subState == null ? this.state : this.state + ':' + this.subState;
    const withWco = this.sendWco && (this.wcoEvery == null || this._wcoDirty || this._reports % this.wcoEvery === 0);
    this._reports++;
    this._wcoDirty = false;
    let r = `<${st}|MPos:${f3(this.mpos)}|FS:0,0${withWco ? '|WCO:' + f3(this.wco) : ''}|Ov:${this.feedOv},100,100`;
    if (this.pins) r += `|Pn:${this.pins}`;
    // hideSd: kart dosyayı sonuna kadar okuyup kapattı (küçük dosya), hareket sürerken SD alanı artık yok
    if (this.job && !this.hideSd) r += `|SD:${this._jobPercent().toFixed(2)},${SD_PREFIX}${this.job.name}`;
    this._say(r + '>');
  }

  _feedHold() {
    if (this.state === 'Jog') { clearTimeout(this._jogTimer); this._setState('Idle'); return; }
    if (this.state !== 'Run' && this.state !== 'Idle') return;
    this._pauseJob();
    this._setState('Hold', 1);
    clearTimeout(this._holdTimer);
    this._holdTimer = unref(setTimeout(() => { if (this.state === 'Hold') this.subState = 0; }, HOLD_MS));
  }

  _cycleStart() {
    if (this.state !== 'Hold') return;
    clearTimeout(this._holdTimer);
    if (this.job) { this._setState('Run'); this._runJob(); } else this._setState('Idle');
  }

  _softReset() {
    const moving = this.state === 'Run' || this.state === 'Jog' || this.state === 'Home'
      || (this.state === 'Hold' && this.subState !== 0);
    clearTimeout(this._jogTimer); clearTimeout(this._homeTimer); clearTimeout(this._holdTimer);
    this._stopJob();
    this._prb = [0, 0, 0]; // FluidNC konumu siler ama başarı işareti (:1) kalır
    this._line = [];
    if (this.critical) {
      this.critical = false;
      this._setState('Alarm');
      this._say('ALARM:14');
    } else if (this.alarmOnReset && moving) {
      this._setState('Alarm');
      this._say('ALARM:3');
    } else this._setState('Idle');
    this._emit(enc('\r\n' + WELCOME + '\r\n'));
  }

  // --- komut satırları ---

  _sdName(line) {
    const name = line.slice(line.indexOf('=') + 1).trim();
    return name.startsWith(SD_PREFIX) ? name.slice(SD_PREFIX.length) : name;
  }

  _command(line) {
    this.lines.push(line);
    const up = line.toUpperCase();
    if (up.startsWith('$XMODEM/RECEIVE=')) {
      this.startReceive(this._sdName(line), { ok: true });
      return;
    }
    if (up === '$SD/LIST') {
      if (!this.answerSdList) return;
      for (const [name, data] of this.files) this._say(`[FILE: ${name}|SIZE:${data.length}]`); // 4.1.1 biçimi
      this._say('ok');
      return;
    }
    if (up.startsWith('$SD/SHOW=')) {
      // Dosyayı satır satır yazdır (FluidNC'deki gibi; gerçek biçim Görev 0'da doğrulanır)
      if (!this.answerSdShow) { this._say('error:3'); return; }
      const data = this.files.get(this._sdName(line));
      if (!data || this.state !== 'Idle') { this._say('error:60'); return; }
      const lines = new TextDecoder().decode(data).replace(/\n$/, '').split(/\r?\n/);
      const drop = this.showDropLine; // test: bir satırı yut (eksik okuma)
      lines.forEach((l, i) => { if (i !== drop) this._say(l); });
      this._say('ok');
      return;
    }
    if (up.startsWith('$SD/RUN=')) {
      const name = this._sdName(line);
      const data = this.files.get(name);
      if (!data || this.state !== 'Idle') { this._say('error:60'); return; }
      if (this.deferRunAck) this._ackOwed = true; else this._say('ok');
      const lines = new TextDecoder().decode(data).split(/\r?\n/).map((l) => l.trim()).filter((l) => l);
      this.job = { name, lines, line: 0, timer: null, abs: true };
      this._setState('Run');
      this._runJob();
      return;
    }
    if (up === '$#') {
      this._say(`[G54:${f3(this.wco)}]`);
      this._say(this._prbLine());
      this._say('ok');
      return;
    }
    if (up === '$X') {
      if (this.critical) { this._say('ok'); return; }
      if (this.state === 'Alarm') this._setState('Idle');
      this._say('[MSG:Caution: Unlocked]');
      this._say('ok');
      return;
    }
    if (/^\$H[XYZ]*$/.test(up)) { // $H: tüm eksenler; $HZ, $HXY: yalnız yazılan eksenler
      if (this.critical || (this.state !== 'Idle' && this.state !== 'Alarm')) { this._say('error:8'); return; }
      const only = up.slice(2);
      this._setState('Home');
      this._homeTimer = unref(setTimeout(() => {
        this.mpos = this.mpos.map((v, i) => (!only || only.includes('XYZ'[i]) ? 0 : v));
        this._setState('Idle');
        this._say('ok');
      }, HOME_MS));
      return;
    }
    if (up.startsWith('$J=')) {
      if (this.state !== 'Idle' && this.state !== 'Jog') { this._say('error:8'); return; }
      const body = up.slice(3);
      const w = axisWords(body.replace(/F\s*-?\d*\.?\d+/g, ''));
      const rel = /G91/.test(body);
      const mach = /G53/.test(body);
      const target = this.mpos.slice();
      ['X', 'Y', 'Z'].forEach((a, i) => {
        if (w[a] === undefined) return;
        target[i] = rel ? this.mpos[i] + w[a] : (mach ? w[a] : w[a] + this.wco[i]);
      });
      this._say('ok');
      this._setState('Jog');
      clearTimeout(this._jogTimer);
      this._jogTimer = unref(setTimeout(() => {
        this.mpos = target.map(round3);
        if (this.state === 'Jog') this._setState('Idle');
      }, JOG_MS));
      return;
    }
    if (/^G10\s*L\s*20/.test(up)) {
      const w = axisWords(up.replace(/^G10\s*L\s*20\s*P\s*\d+/, ''));
      this._setWco(w);
      this._say('ok');
      return;
    }
    if (/^G10\s*L\s*2\s*P/.test(up)) { // G10 L2: WCO doğrudan verilen değer
      const w = axisWords(up.replace(/^G10\s*L\s*2\s*P\s*\d+/, ''));
      ['X', 'Y', 'Z'].forEach((a, i) => { if (w[a] !== undefined) this.wco[i] = round3(w[a]); });
      this._wcoDirty = true;
      this._say('ok');
      return;
    }
    if (line.startsWith('$/') && !line.includes('=')) {
      const v = this.settings[line];
      if (v !== undefined) this._say(`${line}=${v}`);
      this._say('ok');
      return;
    }
    // Elle verilen G-code (makrolar: XY sıfıra git, Z yukarı, prob): boştayken hareket hemen uygulanır.
    // G90/G91 kipi iş satırlarından ayrı tutulur.
    if (/^[GM]/.test(up) && this.state === 'Idle') {
      this.mdi ??= { abs: true };
      this._execLine(line, this.mdi);
    }
    this._say('ok'); // diğer her şey kabul edilir
  }

  // --- SD işi benzetimi ---

  _jobPercent() {
    const j = this.job;
    return j.lines.length ? Math.min(100, (j.line / j.lines.length) * 100) : 100;
  }

  _runJob() {
    const j = this.job;
    if (!j) return;
    clearTimeout(j.timer);
    const step = () => {
      if (this.job !== j || this.state !== 'Run') return;
      if (j.line >= j.lines.length) { this._stopJob('ok'); this._setState('Idle'); return; }
      this._execLine(j.lines[j.line]);
      j.line++;
      const wait = j.line >= j.lines.length ? END_MS : (this.lineMs * 100) / this.feedOv;
      j.timer = unref(setTimeout(step, wait));
    };
    j.timer = unref(setTimeout(step, (this.lineMs * 100) / this.feedOv));
  }

  // G10 L20: verilen eksenlerde iş konumu = değer olacak şekilde WCO; sonraki raporda WCO gönderilir
  _setWco(w) {
    ['X', 'Y', 'Z'].forEach((a, i) => { if (w[a] !== undefined) this.wco[i] = round3(this.mpos[i] - w[a]); });
    this._wcoDirty = true;
  }

  // modal: { abs } (G90/G91 kipi); varsayılan çalışan iş
  _execLine(line, modal = this.job) {
    const up = line.toUpperCase().replace(/\(.*?\)|;.*$/g, '').trim();
    if (/^G10\s*L\s*20/.test(up)) { this._setWco(axisWords(up.replace(/^G10\s*L\s*20\s*P\s*\d+/, ''))); return; }
    if (/G38\.\d/.test(up)) { // prob: Z sacın yüzeyinde durur
      const z = Array.isArray(this.probeZ) ? this.probeZ.shift() : this.probeZ;
      this.mpos[2] = round3(z);
      this.probeOk = true;
      this._prb = this.mpos.slice();
      this._say(this._prbLine()); // FluidNC her probdan sonra kendiliğinden bildirir
      return;
    }
    if (/G90(?!\d)/.test(up)) modal.abs = true;
    if (/G91(?!\d)/.test(up)) modal.abs = false;
    const w = axisWords(up.replace(/[FSPIJKR]\s*-?\d*\.?\d+/g, ''));
    ['X', 'Y', 'Z'].forEach((a, i) => {
      if (w[a] === undefined) return;
      this.mpos[i] = round3(modal.abs ? w[a] + this.wco[i] : this.mpos[i] + w[a]);
    });
  }

  _pauseJob() { if (this.job) clearTimeout(this.job.timer); }

  // ack: ertelenmiş $SD/Run cevabı (yarıda kesilen iş: error:113, Reset)
  _stopJob(ack = 'error:113') {
    if (this.job) clearTimeout(this.job.timer);
    this.job = null;
    if (this._ackOwed) { this._ackOwed = false; this._say(ack); }
  }
}
