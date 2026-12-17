// Tablette kalıcı kayıt: makrolar, ayarlar, son açılan G-code dosyaları.
// Tek makine vardır (El Terminali'ndeki makine listesi kaldırıldı).
// Depo (localStorage arayüzü: getItem/setItem/removeItem) dışarıdan verilebilir.
// Anahtarlar 'plazma.' ile başlar; kesim kaydı (log:*) ve defter (journal) ile çakışmaz.
const PREFIX = 'plazma.';
const DEFAULT_SETTINGS = { sound: true, vibration: true };

export const MAX_FILES = 10;
// Boyut hesabı: saklanan metnin UTF-16 uzunluğu (String.length) sayılır, bayt değil.
// Toplam ve tek dosya sınırı 2 MB = 2 * 1024 * 1024 birimdir.
export const MAX_TOTAL = 2 * 1024 * 1024;

// Torç / iş mili AÇAN makro bilerek yok. Hepsi düzenlenebilir ya da silinebilir.
const DEFAULT_MACRO_LIST = [
  ['XY sıfıra git', 'G90 G0 X0 Y0'],
  ['Z sıfıra git', 'G90 G0 Z0'],
  ['Z 10 mm yukarı', 'G91 G0 Z10\nG90'],
  ['Z prob (sıfırla)', 'G38.2 Z-20 F50\nG10 L20 P1 Z0\nG91 G0 Z5\nG90'],
  ['Torç / iş mili kapat', 'M5'],
];

export function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `id-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function defaultMacros() {
  return DEFAULT_MACRO_LIST.map(([name, gcode]) => ({ id: newId(), name, gcode }));
}

export function createStore(storage = globalThis.localStorage, { now = () => Date.now() } = {}) {
  const read = (key, fallback) => {
    try {
      const v = storage.getItem(PREFIX + key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  };
  // Başarılıysa true, depolama dolu/kapalıysa false döner.
  const write = (key, value) => {
    try { storage.setItem(PREFIX + key, JSON.stringify(value)); return true; } catch { return false; }
  };

  let defaultsCache = null;

  // Dizin: en eski başta. Her giriş { name, size, openedAt }.
  const readIndex = () => {
    const v = read('files:index', []);
    return Array.isArray(v) ? v.filter((e) => e && typeof e.name === 'string') : [];
  };
  const fileKey = (name) => PREFIX + 'file:' + name;
  const loadText = (name) => { try { return storage.getItem(fileKey(name)); } catch { return null; } };
  const dropFile = (name) => { try { storage.removeItem(fileKey(name)); } catch { /* yok say */ } };

  return {
    // Kayıt yoksa hazır makrolar ilk okumada bir kez üretilir ve saklanır (kimlikler sabit kalır)
    macros() {
      const list = read('macros', null);
      if (Array.isArray(list)) return list;
      if (!defaultsCache) {
        defaultsCache = defaultMacros();
        write('macros', defaultsCache);
      }
      return defaultsCache;
    },
    // Depolama doluysa hata fırlatır (arayüz gösterebilsin)
    saveMacros(macros) {
      if (!write('macros', macros)) throw new Error('Kaydedilemedi: depolama dolu');
      defaultsCache = null;
    },
    getSettings() {
      return { ...DEFAULT_SETTINGS, ...read('settings', {}) };
    },
    // Başarılıysa true, depolama doluysa false
    saveSettings(s) {
      return write('settings', { ...DEFAULT_SETTINGS, ...s });
    },

    // Son dosyalar, en yeni başta.
    recentFiles() {
      return readIndex().slice().reverse().map(({ name, size, openedAt }) => ({ name, size, openedAt }));
    },
    saveFile(name, text) {
      text = String(text);
      const FULL = 'Dosya kaydedilemedi (depolama dolu)';
      if (text.length > MAX_TOTAL) throw new Error('Dosya çok büyük (en çok 2 MB)');
      const full = readIndex();
      const oldEntry = full.find((e) => e.name === name) ?? null;
      const others = full.filter((e) => e.name !== name);
      const oldText = oldEntry ? loadText(name) : null;
      let total = others.reduce((s, e) => s + e.size, 0);
      // Tutarlılık: dizin önce yazılır, veri sonra silinir. Eski (üzerine yazılacak) kayıt
      // yeni veri yazılana kadar dizinde ve depoda yerinde kalır.
      const persist = (list) => storage.setItem(PREFIX + 'files:index', JSON.stringify(list));
      const evict = () => {
        const old = others.shift();
        if (!old) return false;
        try { persist(oldEntry ? [oldEntry, ...others] : others); } catch { throw new Error(FULL); }
        dropFile(old.name);
        total -= old.size;
        return true;
      };
      while (others.length >= MAX_FILES || total + text.length > MAX_TOTAL) evict();

      const commit = () => {
        storage.setItem(fileKey(name), text); // başarısızsa eski veri dokunulmadan kalır
        try {
          persist([...others, { name, size: text.length, openedAt: now() }]);
        } catch (e) {
          // Eski durumu geri koy: eski içerik varsa yaz, yoksa yeni veriyi sil
          try {
            if (oldText != null) storage.setItem(fileKey(name), oldText);
            else dropFile(name);
          } catch { /* yok say */ }
          throw e;
        }
      };
      try {
        commit();
      } catch {
        // Depolama kotası doldu: en eski dosyayı sil, bir kez daha dene
        if (!evict()) throw new Error(FULL);
        try { commit(); } catch { throw new Error(FULL); }
      }
    },
    loadFile(name) {
      try {
        return storage.getItem(fileKey(name));
      } catch {
        return null;
      }
    },
  };
}
