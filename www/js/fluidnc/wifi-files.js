// SD kart dosyaları Wi-Fi üzerinden: FluidNC'nin web arayüzünün kullandığı kapılar.
//   yükleme: POST /upload (multipart; dosya adı '/ad.nc', boyut '/ad.ncS' alanında ve adreste)
//   okuma:   GET /sd/ad.nc
// Android'de yerli LocalNet eklentisi yükler (CORS yok, yüzde bildirir); tarayıcıda fetch.
import { httpGet } from '../net/http.js';
import { nativeHttpUpload, bytesToBase64 } from '../native.js';

const READ_TIMEOUT_MS = 30000;

// Kartın cevabı: { files: [...], status: 'Ok' } ya da { status: 'Upload failed' }
export function checkUploadReply(text) {
  let j = null;
  try { j = JSON.parse(text); } catch { /* JSON değil: kararı $SD/List'teki boyut verir */ }
  const st = String(j?.status ?? '');
  if (/fail|no sd|error/i.test(st)) throw new Error(/no sd/i.test(st) ? 'Kartta SD kart yok' : 'Dosya karta yüklenemedi');
}

export function uploadUrl(base, name, size) {
  return `${base}/upload?${encodeURIComponent('/' + name + 'S')}=${size}`;
}

export const wifiFiles = {
  async upload({ url, name, bytes, onProgress }) {
    const full = uploadUrl(url, name, bytes.length);
    onProgress?.(0, bytes.length);
    let reply;
    if (nativeHttpUpload) {
      reply = await nativeHttpUpload({ url: full, name: '/' + name, data: bytesToBase64(bytes) }, onProgress);
    } else {
      const fd = new FormData();
      fd.append('path', '/');
      fd.append('/' + name + 'S', String(bytes.length));
      fd.append('myfile[]', new Blob([bytes]), '/' + name);
      const res = await fetch(full, { method: 'POST', body: fd });
      if (!res.ok) throw new Error('Dosya karta yüklenemedi (HTTP ' + res.status + ')');
      reply = await res.text();
    }
    checkUploadReply(reply);
    onProgress?.(bytes.length, bytes.length);
  },
  async download(url) {
    const t = await httpGet(url, READ_TIMEOUT_MS);
    if (t == null) throw new Error('Dosya karttan okunamadı');
    return t;
  },
};
