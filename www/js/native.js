// Android'e özgü işler (yerli eklentiler: UsbSerial, Device, Updater). Tarayıcıda zararsız boş işlem.
// Android köprüsü eklentileri Capacitor.Plugins.<Ad> olarak yayınlar; @capacitor/core
// yüklenmediği için registerPlugin yoktur, doğrudan vekil kullanılır.
import { subnetsToScan } from './net/subnet.js';
const cap = globalThis.Capacitor;
export const isNative = !!cap?.isNativePlatform?.();
const plugin = (name) => (isNative ? cap.Plugins?.[name] ?? null : null);
const Device = plugin('Device');
const Updater = plugin('Updater');
const LocalNet = plugin('LocalNet');

// --- base64 (eklenti köprüsü ikili veriyi base64 metin olarak taşır) ---

export function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToBytes(b64) {
  const s = atob(b64 ?? '');
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// --- USB seri taşıyıcı (UsbConnection için) ---

// Bilinen USB seri yongaları: CP210x, CH340/CH341, ESP32 yerli USB
export const SERIAL_VENDORS = [0x10c4, 0x1a86, 0x303a];

// Listeden açılacak kart: önce bilinen üretici, sonra sürücüsü tanınan (serial: true) cihaz.
// Hub, klavye, bellek gibi cihazlar seçilmez.
export function pickSerialDevice(devices) {
  const list = devices ?? [];
  return list.find((d) => SERIAL_VENDORS.includes(d.vendorId)) ?? list.find((d) => d.serial === true) ?? null;
}

// deviceId verilmezse listeden seri kart seçilip açılır.
// Eklentinin olay akışı ve kapısı uygulama genelinde tektir: bu taşıyıcı yalnız kendi açtığını kapatır,
// çıkarılınca dinleyicilerini hemen bırakır (eski bağlantıya veri gitmesin).
export function nativeUsbTransport({ deviceId = null, baud = 115200 } = {}, Usb = plugin('UsbSerial')) {
  let dataCb = null;
  let detachCb = null;
  let handles = [];
  let isOpen = false;
  const removeAll = () => { for (const h of handles) { try { h.remove(); } catch { /* yok say */ } } handles = []; };
  return {
    async open() {
      if (!Usb) throw new Error('USB yalnızca Android uygulamasında kullanılır');
      removeAll();
      handles.push(await Usb.addListener('data', (e) => dataCb?.(base64ToBytes(e?.data))));
      handles.push(await Usb.addListener('detached', () => {
        if (!isOpen) return;
        isOpen = false; // eklenti kapıyı zaten kapattı
        removeAll();
        detachCb?.();
      }));
      try {
        let id = deviceId;
        if (id == null) {
          const r = await Usb.list();
          const dev = pickSerialDevice(r?.devices);
          if (!dev) throw new Error('USB seri kart bulunamadı');
          id = dev.deviceId;
        }
        await Usb.open({ deviceId: id, baud });
        isOpen = true;
      } catch (e) {
        removeAll();
        throw e;
      }
    },
    write(bytes) { return Usb.write({ data: bytesToBase64(bytes) }); },
    close() {
      removeAll();
      if (!isOpen) return; // açılmadı ya da zaten kapandı: başkasının kapısına dokunma
      isOpen = false;
      try { Usb?.close()?.catch?.(() => {}); } catch { /* yok say */ }
    },
    onData(cb) { dataCb = cb; },
    onDetach(cb) { detachCb = cb; },
  };
}

// Bağlı USB seri cihazlar: [{ deviceId, vendorId, productId, name }]
export async function listUsbDevices() {
  const Usb = plugin('UsbSerial');
  if (!Usb) return [];
  try { return (await Usb.list())?.devices ?? []; } catch { return []; }
}

// --- Ağ (Wi-Fi ile bağlanma) ---

// Taranacak /24 ağlar: tabletin bütün ağ arayüzleri. Tarayıcıda boş liste.
export async function getScanSubnets() {
  if (!LocalNet) return [];
  try { return subnetsToScan((await LocalNet.getLocalAddresses())?.addresses); } catch { return []; }
}

// Dosyayı karta HTTP ile yükler; kartın cevap metni. Tarayıcıda null (fetch kullanılır).
export const nativeHttpUpload = LocalNet ? async (opts, onProgress) => {
  const h = await LocalNet.addListener('uploadProgress', (e) => onProgress?.(e.done, e.total));
  try { return (await LocalNet.upload(opts))?.text ?? ''; } finally { h.remove(); }
} : null;

// --- Cihaz ---

// Batarya { level: 0..100, charging } (tarayıcıda null)
export async function getBattery() {
  if (!Device) return null;
  try { return await Device.battery(); } catch { return null; }
}

export async function setKeepAwake(on) {
  if (!Device) return;
  try { await Device.keepAwake({ on: !!on }); } catch { /* yok say */ }
}

// Kısa titreşim (WebView Vibration API; VIBRATE izni manifestte).
export function vibrate(ms) {
  try { globalThis.navigator?.vibrate?.(ms); } catch { /* yok */ }
}

// --- Güncelleme ---

// İnternetten metin al (yalnız Android: Capacitor'ın yerli HTTP eklentisi). Tarayıcıda hiç istek
// yapılmaz, null döner. Hata ya da zaman aşımında da null.
export async function httpGetText(url, timeoutMs = 8000) {
  const http = isNative ? cap.Plugins?.CapacitorHttp : null;
  if (!http) return null;
  try {
    const res = await http.request({ url, method: 'GET', connectTimeout: timeoutMs, readTimeout: timeoutMs, responseType: 'text' });
    if (res.status < 200 || res.status >= 300) return null;
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  } catch {
    return null;
  }
}

// Kurulu uygulama sürümü (tarayıcıda null)
export async function getAppVersion() {
  if (!Updater) return null;
  try {
    const r = await Updater.getAppVersion();
    return r?.version ?? null;
  } catch {
    return null;
  }
}

// APK'yı indirip Android kurulum ekranını açar. Hata kodları: PERMISSION, DOWNLOAD, BAD_URL
export async function installUpdate(url) {
  if (!Updater) throw new Error('Güncelleme yalnızca Android uygulamasında yapılır');
  await Updater.downloadAndInstall({ url });
}
