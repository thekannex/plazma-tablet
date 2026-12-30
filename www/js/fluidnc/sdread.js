// Kartın SD kartındaki dosyaları USB üzerinden listeleme ve okuma (ağdan yüklenen G-code'u tablette açmak için).
// Asıl dosyaya yazılmaz: tablet değiştirilmiş kopyayı ayrı adla (tablet-is.nc) yükler. DOM kullanmaz.
import { parseSdList, SD_PREFIX, JOB_FILE, RESUME_FILE } from './sdfile.js';

// Görev 0'da gerçek kartta doğrulanır: FluidNC'nin dosya içeriğini satır satır yazdırıp 'ok' ile bitiren komutu.
export const SHOW_CMD = '$SD/Show=';
export const G_EXT = /\.(nc|gcode|ngc|tap|txt)$/i;

const READ_FAIL = 'Dosya karttan okunamadı';

// Tabletin kendi yazdığı dosyalar ve G-code olmayanlar listede gösterilmez
export function filterJobFiles(files) {
  return files
    .filter((f) => f.name !== JOB_FILE && f.name !== RESUME_FILE && G_EXT.test(f.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'tr'));
}

// Okunan satırlar karttaki boyutla tutuyor mu? Dosya \n ya da \r\n satır sonlu olabilir (ikincisinde
// satır başına 1 bayt fazla). Kart çıktısında atlanan birkaç boş satır / kenar boşluğu için 6 bayt pay var;
// bundan uzun her satır kaybı yakalanır.
const SLACK = 6;
export function sizeMatches(lines, size) {
  if (!lines.length) return size === 0;
  const got = new TextEncoder().encode(lines.join('\n')).length + 1;
  const missing = size - got;
  const near = (target) => missing >= target - 2 && missing <= target + SLACK;
  return near(0) || near(lines.length);
}

// Belirli satırlar gelene dek 'line' olaylarını dinle. onLine true dönerse biter.
// idleMs boyunca hiçbir satır gelmezse ya da bağlantı koparsa / kart sıfırlanırsa hata.
function listen(conn, onLine, idleMs, failText, onBlank = null) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const done = (err, val) => {
      clearTimeout(timer);
      conn.removeEventListener('line', on);
      if (onBlank) conn.removeEventListener('blank', onBlank);
      conn.removeEventListener('close', onClose);
      conn.removeEventListener('reset', onReset);
      if (err) reject(err); else resolve(val);
    };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => done(new Error(failText + ' (kart cevap vermedi)')), idleMs); };
    const onClose = () => done(new Error(failText + ' (bağlantı koptu)'));
    const onReset = () => done(new Error(failText + ' (kart sıfırlandı)'));
    function on(e) {
      const c = e.detail;
      if (c.type === 'status' || c.type === 'msg') return; // 100 ms'lik durum raporları araya girer
      arm();
      if (c.type === 'error' || c.type === 'alarm') { done(Object.assign(new Error(failText), { code: c.code, kind: c.type })); return; }
      try { if (onLine(c)) done(null); } catch (err) { done(err); }
    }
    conn.addEventListener('line', on);
    if (onBlank) conn.addEventListener('blank', onBlank);
    conn.addEventListener('close', onClose);
    conn.addEventListener('reset', onReset);
    arm();
  });
}

// $SD/List → [{ name, size }] (yalnız G-code, tabletin kendi dosyaları hariç, ada göre sıralı)
export async function listSdFiles(session, { idleMs = 5000 } = {}) {
  const conn = session.conn;
  if (!conn?.connected) throw new Error('Makineye bağlı değil');
  const lines = [];
  const p = listen(conn, (c) => {
    if (c.type === 'ok') return true;
    lines.push(c.text ?? '');
    return false;
  }, idleMs, 'Kartın dosya listesi okunamadı');
  if (!conn.sendLine('$SD/List')) throw new Error('Kartın dosya listesi okunamadı');
  await p;
  return filterJobFiles(parseSdList(lines));
}

// Dosyanın içeriğini oku. onProgress(okunanBayt, toplam). Dönüş: metin (satırlar '\n' ile, sonda '\n').
export async function readSdFile(session, name, size, onProgress, { idleMs = 5000 } = {}) {
  const conn = session.conn;
  if (!conn?.connected) throw new Error('Makineye bağlı değil');
  if (conn.downloadText) { // Wi-Fi: dosya tek parça iner
    const text = (await conn.downloadText(name)).replace(/\r\n/g, '\n');
    const all = text.replace(/\n$/, '').split('\n');
    if (!sizeMatches(all, size)) throw new Error(`${READ_FAIL}: eksik geldi (${text.length} / ${size} bayt)`);
    onProgress?.(size, size);
    return all.join('\n') + '\n';
  }
  const enc = new TextEncoder();
  const lines = [];
  let got = 0;
  let lastTick = 0;
  const p = listen(conn, (c) => {
    if (c.type === 'ok') return true;
    const t = c.raw ?? c.text ?? '';
    lines.push(t);
    got += enc.encode(t).length + 1;
    const now = Date.now();
    if (onProgress && now - lastTick > 100) { lastTick = now; onProgress(Math.min(got, size), size); }
    return false;
  }, idleMs, READ_FAIL, () => { lines.push(''); got += 1; });
  if (!conn.sendLine(SHOW_CMD + SD_PREFIX + name)) throw new Error(READ_FAIL);
  try {
    await p;
  } catch (e) {
    // Komut tanınmıyorsa (FluidNC sürüm farkı) bunu açıkça söyle
    if (e.kind === 'error' && !lines.length) throw new Error(`${READ_FAIL}: kart "${SHOW_CMD}" komutunu kabul etmedi (error:${e.code})`);
    throw e;
  }
  if (!sizeMatches(lines, size)) throw new Error(`${READ_FAIL}: eksik geldi (${got} / ${size} bayt)`);
  onProgress?.(size, size);
  return lines.join('\n') + '\n';
}
