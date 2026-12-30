// SD karta yükleme, doğrulama ve çalıştırma komutları. DOM kullanmaz.
import { xmodemSend } from './xmodem.js';

// Bu değerler Görev 0'da gerçek kartta doğrulanır.
export const UPLOAD_CMD = '$Xmodem/Receive=';
export const SD_PREFIX = '/sd/';
export const JOB_FILE = 'tablet-is.nc';
export const RESUME_FILE = 'tablet-devam.nc';
export const HASH_CMD = null; // kart SHA-256 vermiyorsa null (boyut doğrulaması yapılır)

export const runCommand = (name) => '$SD/Run=' + SD_PREFIX + name;

// → [{ name, size }]; diğer satırlar yok sayılır. FluidNC 4.1.1 biçimi: '[FILE: x.nc|SIZE:384]', klasörün
// içindekiler bir boşluk daha içeriden: '[DIR:alt]', '[FILE:  y.nc|SIZE:12]' → 'alt/y.nc'.
// Boşluksuz biçim ('[FILE:/sd/x.nc|SIZE:384]') de okunur.
export function parseSdList(lines) {
  const out = [];
  const dirs = [];
  for (const line of lines) {
    const d = String(line).trim().match(/^\[DIR:( *)([^\]]+)\]$/i);
    if (d) { dirs.length = Math.min(dirs.length, d[1].length); dirs.push(d[2].trim()); continue; }
    const m = String(line).trim().match(/^\[FILE:([^|\]]+)\|SIZE:(\d+)\]$/i);
    if (!m) continue;
    const depth = Math.max(0, m[1].length - m[1].trimStart().length - 1);
    let name = [...dirs.slice(0, depth), m[1].trim()].join('/');
    if (name.startsWith(SD_PREFIX)) name = name.slice(SD_PREFIX.length);
    out.push({ name, size: Number(m[2]) });
  }
  return out;
}

const FAIL = 'SD dosyası doğrulanamadı';

// Wi-Fi: dosya HTTP ile gider, boyutu yine kartın listesinden doğrulanır
async function uploadOverWifi(conn, name, bytes, onProgress, listTimeoutMs) {
  let onClose;
  const closed = new Promise((_, rej) => { onClose = () => rej(new Error(FAIL + ' (bağlantı koptu)')); });
  closed.catch(() => {});
  conn.addEventListener('close', onClose);
  let onLine;
  let timer;
  try {
    await Promise.race([conn.uploadBytes(name, bytes, onProgress), closed]);
    const lines = [];
    const list = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(FAIL)), listTimeoutMs);
      onLine = (e) => {
        const c = e.detail;
        if (c.type === 'ok') resolve();
        else if (c.type === 'error') reject(new Error(FAIL));
        else lines.push(c.text ?? '');
      };
      conn.addEventListener('line', onLine);
    });
    if (!conn.sendLine('$SD/List')) throw new Error(FAIL);
    await Promise.race([list, closed]);
    const entry = parseSdList(lines).find((f) => f.name === name);
    if (!entry || entry.size !== bytes.length) throw new Error(FAIL);
    return { size: entry.size };
  } finally {
    clearTimeout(timer);
    conn.removeEventListener('close', onClose);
    if (onLine) conn.removeEventListener('line', onLine);
  }
}

// session.conn: rawMode(handler|null, leftover), sendLine(line), writeRaw(Uint8Array), 'line' olayları (classifyLine çıktısı)
export async function uploadFile(session, name, text, onProgress, opts = {}) {
  const conn = session.conn;
  const bytes = new TextEncoder().encode(text);
  const { okTimeoutMs = 5000, listTimeoutMs = 5000, ...xopts } = opts;
  if (conn?.uploadBytes) return uploadOverWifi(conn, name, bytes, onProgress, listTimeoutMs);

  // Gelen ham baytları xmodem'in okuyacağı kuyruğa topla. Aktarım başlamadan gelen
  // '<...>' durum raporları atılır: içlerindeki 'C' (ör. WCO) yanlış başlangıç sayılmasın.
  const queue = [];
  let waiter = null;
  // Bağlantı koparsa beklemeler hemen biter (10 × 10 s XMODEM yeniden denemesi beklenmez)
  let dead = !conn?.connected;
  let rejectClosed = null;
  const closed = new Promise((_, rej) => { rejectClosed = rej; });
  closed.catch(() => {});
  const onClose = () => {
    dead = true;
    rejectClosed(new Error(FAIL + ' (bağlantı koptu)'));
    if (waiter) { const w = waiter; waiter = null; w(); }
  };
  const alive = (p) => Promise.race([p, closed]);
  let inReport = false;
  const handler = (chunk) => {
    for (const b of chunk) {
      if (inReport) { if (b === 0x3e || b === 0x0a) inReport = false; continue; }
      if (b === 0x3c && !queue.length) { inReport = true; continue; }
      queue.push(b);
    }
    if (waiter) { const w = waiter; waiter = null; w(); }
  };
  const io = {
    write: (b) => conn.writeRaw(b),
    readByte(timeoutMs) {
      return new Promise((resolve) => {
        const take = () => resolve(queue.length ? queue.shift() : null);
        if (queue.length || dead) return take();
        const t = setTimeout(() => { waiter = null; take(); }, timeoutMs);
        waiter = () => { clearTimeout(t); take(); };
      });
    },
  };

  // Belirli bir satır koşulu gelene dek 'line' olaylarını topla.
  // soft: zaman aşımında hata yerine o ana dek toplananla çözülür.
  // Söz hemen bir yakalayıcıya bağlanır: beklenmeden reddedilse de "işlenmemiş ret" olmaz.
  const collect = (isDone, timeoutMs, soft = false) => {
    const p = new Promise((resolve, reject) => {
      const lines = [];
      const t = setTimeout(() => {
        conn.removeEventListener('line', on);
        if (soft) resolve(lines); else reject(new Error(FAIL));
      }, timeoutMs);
      function on(e) {
        const c = e.detail;
        lines.push(c.type === 'ok' ? 'ok' : c.text ?? '');
        if (isDone(c)) { clearTimeout(t); conn.removeEventListener('line', on); resolve(lines); }
        else if (c.type === 'error') { clearTimeout(t); conn.removeEventListener('line', on); reject(new Error(FAIL)); }
      }
      conn.addEventListener('line', on);
    });
    p.catch(() => {});
    return p;
  };

  conn.addEventListener('close', onClose);
  try {
    if (dead || !conn.sendLine(UPLOAD_CMD + SD_PREFIX + name)) throw new Error(FAIL);
    conn.rawMode(handler); // durum sorgusu durur; ham kipte satır gönderilmez
    await alive(xmodemSend(bytes, io, { ...xopts, onProgress }));
    // Son ACK'le aynı parçada gelmiş olabilecek 'ok' / [MSG:…] kuyrukta kalır: satır ayrıştırıcıya geri ver.
    // 'ok' gelmemesi hata değildir; kararı $SD/List'teki boyut verir.
    const okWait = collect((c) => c.type === 'ok', okTimeoutMs, true);
    conn.rawMode(null, Uint8Array.from(queue.splice(0)));
    await alive(okWait);

    const listWait = collect((c) => c.type === 'ok', listTimeoutMs);
    conn.sendLine('$SD/List');
    const entry = parseSdList(await alive(listWait)).find((f) => f.name === name);
    const padded = Math.ceil(bytes.length / 128) * 128;
    if (!entry || (entry.size !== bytes.length && entry.size !== padded)) throw new Error(FAIL);
    return { size: entry.size };
  } catch (e) {
    conn.rawMode(null);
    throw e;
  } finally {
    conn.removeEventListener('close', onClose);
  }
}
