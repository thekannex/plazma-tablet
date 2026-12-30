// FluidNC kartına USB seri bağlantı. El Terminali'nin FluidConnection arayüzüyle aynı yüzey,
// böylece Session değişmeden çalışır. DOM kullanmaz, Node'da test edilir.
// Olaylar: 'open', 'close', 'status' (detail: durum), 'line' (detail: classifyLine çıktısı),
//          'reset' (detail: karşılama satırı; kart yeniden başladı)
// transport: { open() → Promise, write(Uint8Array), close(), onData(cb(Uint8Array)), onDetach(cb) }
import { classifyLine, StatusTracker } from './parse.js';
import { Session } from '../session.js';

const STATUS_QUERY = 0x3f; // '?'
const LF = 0x0a;
const STOP_BYTES = [0x18, 0x85, 0x21]; // sıfırlama, jog iptali, ilerlemeyi durdur
export const WELCOME = /^Grbl \S+ \[FluidNC|^Grbl /;

export class UsbConnection extends EventTarget {
  constructor({ transport, pollMs = 100, now = () => Date.now() }) {
    super();
    this.transport = transport;
    this.pollMs = pollMs;
    this.now = now;
    this.connected = false;
    this.status = null;
    this.lastStatusAt = null;
    this._tracker = new StatusTracker();
    this._buf = '';
    this._poll = null;
    this._raw = null; // ham kip işleyicisi (XMODEM)
    this._dead = false; // kapandı / çıkarıldı: eski taşıyıcıdan gelen bayt yok sayılır
    this._decoder = new TextDecoder();
    this._encoder = new TextEncoder();
  }

  async connect() {
    const t = this.transport;
    t.onData((chunk) => this._onData(chunk));
    // USB çıkarıldı: taşıyıcıyı da kapat (dinleyicileri kalkar), yoksa eski bağlantı veri almaya devam eder
    t.onDetach(() => this.close());
    await t.open();
    this.connected = true;
    this._startPoll();
    this.sendRealtime(STATUS_QUERY); // ilk durumu beklemeden iste
    this.dispatchEvent(new Event('open'));
  }

  _startPoll() {
    clearInterval(this._poll);
    this._poll = setInterval(() => this.sendRealtime(STATUS_QUERY), this.pollMs);
  }

  _stopPoll() {
    clearInterval(this._poll);
    this._poll = null;
  }

  _onData(chunk) {
    if (this._dead) return;
    if (!(chunk instanceof Uint8Array)) chunk = Uint8Array.from(chunk);
    if (this._raw) {
      // Ham kipe geçerken yarım kalmış bir metin satırı (ör. durum raporu) varsa önce onu tamamla
      if (this._buf.length) {
        const nl = chunk.indexOf(LF);
        if (nl < 0) { this._text(chunk); return; }
        this._text(chunk.subarray(0, nl + 1));
        chunk = chunk.subarray(nl + 1);
        if (!this._raw) { if (chunk.length) this._text(chunk); return; }
      }
      if (chunk.length) this._raw(chunk);
      return;
    }
    this._text(chunk);
  }

  _text(bytes) {
    this._buf += this._decoder.decode(bytes, { stream: true });
    const parts = this._buf.split(/\r?\n/);
    this._buf = parts.pop();
    for (const raw of parts) {
      const line = raw.replace(/\r$/, '').trim();
      if (!line) { this.dispatchEvent(new Event('blank')); continue; } // dosya okurken boş satırlar da sayılır
      const c = classifyLine(line);
      Object.defineProperty(c, 'raw', { value: raw.replace(/\r$/, '') }); // kırpılmamış satır (dosya okuma boyut sayar)
      if (c.type === 'status') {
        this.status = this._tracker.update(c.status);
        this.lastStatusAt = this.now();
        this.dispatchEvent(new CustomEvent('status', { detail: this.status }));
      }
      if (c.type === 'other' && WELCOME.test(line)) this.dispatchEvent(new CustomEvent('reset', { detail: line }));
      this.dispatchEvent(new CustomEvent('line', { detail: c }));
    }
  }

  // Ham kip: handler varken gelen baytlar satır ayrıştırıcıya değil handler'a gider, durum sorgusu durur.
  // rawMode(null, leftover): handler'ın tüketmediği baytlar (ör. son ACK'ten sonra gelen 'ok\n')
  // satır ayrıştırıcıya geri verilir.
  rawMode(handler, leftover = null) {
    if (handler) {
      this._raw = handler;
      this._stopPoll();
      return;
    }
    const wasRaw = !!this._raw;
    this._raw = null;
    // Ham kipte durum gelmedi; çıkışta sayaç sıfırlanır ki oturum hemen "bayat" saymasın
    if (wasRaw && this.lastStatusAt != null) this.lastStatusAt = this.now();
    if (leftover && leftover.length) this._text(leftover instanceof Uint8Array ? leftover : Uint8Array.from(leftover));
    if (wasRaw && this.connected) this._startPoll();
  }

  _write(bytes) {
    try {
      const r = this.transport.write(bytes);
      if (r && typeof r.catch === 'function') r.catch(() => {});
      return r;
    } catch {
      return undefined;
    }
  }

  get rawActive() { return !!this._raw; }

  // Ham bayt yazımı (XMODEM blokları). Yerli taşıyıcıda söz döner; sırası korunur.
  writeRaw(bytes) {
    if (!this.connected) return undefined;
    return this._write(bytes);
  }

  // Ham kipte (XMODEM sürerken) satır ve gerçek zamanlı bayt gönderilmez: aktarımı bozar.
  sendLine(line) {
    if (!this.connected || this._raw) return false;
    this._write(this._encoder.encode(line + '\n'));
    return true;
  }

  // Gerçek zamanlı komut (?, !, ~, 0x18, 0x85, 0x90-0x92): tek ham bayt, UTF-8 kodlanmaz.
  // Ham kipte yalnız DUR baytları (0x18, 0x85, '!') gider: DUR her zaman karta ulaşmalı;
  // XMODEM aktarımı bozulursa uploadFile hatayla çıkar.
  sendRealtime(code) {
    if (!this.connected) return false;
    if (this._raw && !STOP_BYTES.includes(code & 0xff)) return false;
    this._write(Uint8Array.of(code & 0xff));
    return true;
  }

  // Ham kipte sorgu durur; yükleme uzun sürse de oturum bağlantıyı bayat sayıp kopartmasın
  // (ölü hattı XMODEM'in kendi zaman aşımları yakalar).
  statusAge() {
    if (this._raw) return 0;
    return this.lastStatusAt == null ? Infinity : this.now() - this.lastStatusAt;
  }

  _onClose() {
    this._stopPoll();
    if (!this.connected) return;
    this.connected = false;
    this.dispatchEvent(new Event('close'));
  }

  close() {
    if (this._dead) return;
    this._dead = true;
    this._stopPoll();
    this._raw = null;
    try { this.transport.close(); } catch { /* yok say */ }
    this._onClose();
  }
}

// Tek makine kaydıyla oturum: her (yeniden) bağlanmada taşıyıcı fabrikadan yenisi alınır.
export function createUsbSession(transportFactory) {
  return new Session({ id: 'usb', name: 'Plazma (USB)' }, {
    connectionFactory: () => new UsbConnection({ transport: transportFactory() }),
  });
}
