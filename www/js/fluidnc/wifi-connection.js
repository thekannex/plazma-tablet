import { classifyLine, StatusTracker } from './parse.js';
import { httpGet } from '../net/http.js';
import { WELCOME } from './usb-connection.js';

// Kart bunları metin çerçevesiyle yollar; makine satırı değildir (v4: 'currentID:3', 'PING\n')
const CONTROL_FRAME = /^(CURRENT_ID|ACTIVE_ID|currentID|activeID|PING|DHT|ERROR)\s*(:|$)/;

// Tek bir FluidNC makinesine Wi-Fi (WebSocket) bağlantısı. UsbConnection ile aynı yüzey; fark:
// dosyalar XMODEM yerine HTTP ile gider (uploadBytes) ve gelir (downloadText).
// Olaylar: 'open', 'close', 'status' (detail: durum), 'line' (detail: classifyLine çıktısı),
//          'reset' (detail: karşılama satırı; kart yeniden başladı)
export class WifiConnection extends EventTarget {
  constructor({
    ip, port = 80, wsPort = null,
    WebSocketImpl = globalThis.WebSocket, httpGetImpl = httpGet,
    pollMs = 200, now = () => Date.now(),
    connectTimeoutMs = 2000, modeProbeMs = 1000, files = null,
  }) {
    super();
    Object.assign(this, { ip, port, wsPort, WebSocketImpl, httpGetImpl, pollMs, now, connectTimeoutMs, modeProbeMs });
    this.ws = null;
    this.connected = false;
    this.inputMode = null; // 'ws' | 'http'
    this.currentId = 0;
    this.status = null;
    this.lastStatusAt = null;
    this._tracker = new StatusTracker();
    this._buf = '';
    this._poll = null;
    this._decoder = new TextDecoder();
    this._files = files; // { upload({url, name, bytes, onProgress}), download(url) } (wifi-files.js)
    this._io = false;    // dosya aktarımı sürüyor
  }

  get wifi() { return true; }
  get rawActive() { return false; } // ham kip yok: aktarım sürerken DUR baytları ayrı kanaldan gider

  async connect() {
    const ports = [...new Set([this.wsPort, 81, 80].filter((p) => p))];
    for (const p of ports) {
      try {
        this.ws = await this._open(p);
        break;
      } catch {
        this.ws = null;
      }
    }
    if (!this.ws) throw new Error('Bağlantı kurulamadı');
    this.connected = true;
    this.ws.onmessage = (ev) => this._onMessage(ev.data);
    this.ws.onclose = () => this._onClose();
    this.ws.onerror = () => {};
    await this._detectInputMode();
    if (!this.connected) throw new Error('Bağlantı kurulamadı');
    this._poll = setInterval(() => this.sendRealtime(0x3f), this.pollMs);
    this.dispatchEvent(new Event('open'));
  }

  _open(port) {
    return new Promise((resolve, reject) => {
      let done = false;
      const ws = new this.WebSocketImpl(`ws://${this.ip}:${port}/`);
      ws.binaryType = 'arraybuffer';
      const timer = setTimeout(() => finish(false), this.connectTimeoutMs);
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (ok) resolve(ws);
        else {
          try { ws.close(); } catch { /* yok say */ }
          reject(new Error('açılmadı'));
        }
      };
      ws.onopen = () => finish(true);
      ws.onerror = () => finish(false);
      ws.onclose = () => finish(false);
    });
  }

  // Bazı FluidNC sürümleri WebSocket'ten gelen komutu kabul eder, eskileri yalnızca
  // HTTP /command ile alır. '?' gönderip durum raporu gelip gelmediğine bakılır.
  _detectInputMode() {
    this.inputMode = 'ws';
    return new Promise((resolve) => {
      const onStatus = () => finish('ws');
      const timer = setTimeout(() => finish('http'), this.modeProbeMs);
      const finish = (mode) => {
        clearTimeout(timer);
        this.removeEventListener('status', onStatus);
        this.inputMode = mode;
        resolve();
      };
      this.addEventListener('status', onStatus);
      this.ws.send('?');
    });
  }

  _onMessage(data) {
    let text;
    if (typeof data === 'string') {
      if (CONTROL_FRAME.test(data)) {
        const m = data.match(/^(CURRENT_ID|currentID):(\d+)/);
        if (m) this.currentId = Number(m[2]);
        return;
      }
      text = data;
    } else {
      text = this._decoder.decode(data instanceof ArrayBuffer ? new Uint8Array(data) : data, { stream: true });
    }
    this._buf += text;
    const parts = this._buf.split(/\r?\n/);
    this._buf = parts.pop();
    for (const raw of parts) {
      const line = raw.replace(/\r$/, '').trim();
      if (!line) continue;
      const c = classifyLine(line);
      if (c.type === 'other' && WELCOME.test(line)) this.dispatchEvent(new CustomEvent('reset', { detail: line }));
      if (c.type === 'status') {
        this.status = this._tracker.update(c.status);
        this.lastStatusAt = this.now();
        this.dispatchEvent(new CustomEvent('status', { detail: this.status }));
      }
      this.dispatchEvent(new CustomEvent('line', { detail: c }));
    }
  }

  _onClose() {
    if (!this.connected) return;
    this.connected = false;
    clearInterval(this._poll);
    this._poll = null;
    this.dispatchEvent(new Event('close'));
  }

  _httpSend(text) {
    const url = `http://${this.ip}:${this.port}/command?commandText=${encodeURIComponent(text)}&PAGEID=${this.currentId}`;
    this.httpGetImpl(url, 2000);
  }

  sendLine(line) {
    if (!this.connected) return false;
    if (this.inputMode === 'http') this._httpSend(line);
    else this.ws.send(line + '\n');
    return true;
  }

  // Gerçek zamanlı komut (?, !, ~, 0x85 jog iptali, 0x18 sıfırlama).
  // Metin çerçevesi olarak gider; 0x80 üstü karakterler UTF-8 kodlanır (FluidNC WebUI gibi).
  sendRealtime(code) {
    if (!this.connected) return false;
    const ch = String.fromCharCode(code);
    if (this.inputMode === 'http') this._httpSend(ch);
    else this.ws.send(ch);
    return true;
  }

  // Büyük dosya yüklenirken kart durum yollamayı geciktirebilir: oturum bağlantıyı bayat sayıp koparmasın
  // (ölü hattı aktarımın kendi zaman aşımı yakalar).
  statusAge() {
    if (this._io) return 0;
    return this.lastStatusAt == null ? Infinity : this.now() - this.lastStatusAt;
  }

  async _transfer(fn) {
    if (!this.connected) throw new Error('Makineye bağlı değil');
    if (this._io) throw new Error('Dosya aktarımı sürüyor');
    this._io = true;
    try { return await fn(); } finally {
      this._io = false;
      if (this.lastStatusAt != null) this.lastStatusAt = this.now();
    }
  }

  uploadBytes(name, bytes, onProgress) {
    return this._transfer(() => this._files.upload({ url: `http://${this.ip}:${this.port}`, name, bytes, onProgress }));
  }

  downloadText(name) {
    const path = name.split('/').map(encodeURIComponent).join('/');
    return this._transfer(() => this._files.download(`http://${this.ip}:${this.port}/sd/${path}`));
  }

  close() {
    clearInterval(this._poll);
    this._poll = null;
    const ws = this.ws;
    if (ws) {
      try { ws.close(); } catch { /* yok say */ }
    }
    this._onClose();
  }
}
