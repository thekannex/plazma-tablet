// Tablette kalıcı kayıt: makrolar, ayarlar, son açılan G-code dosyaları.
// Makine listesi (ağdaki kartlar) El Terminali'ndeki gibidir; makrolar ve reçeteler bütün makinelerde ortaktır.
// Depo (localStorage arayüzü: getItem/setItem/removeItem) dışarıdan verilebilir.
// Anahtarlar 'plazma.' ile başlar; kesim kaydı (log:*) ve defter (journal) ile çakışmaz.
import { defaultRecipes, cleanRecipes } from './ui/recipes.js';

const PREFIX = 'plazma.';
// link: bağlanılacak makine; 'usb', kayıtlı makinenin kimliği ya da null (henüz seçilmedi)
// headOffset: bu makinenin prob anahtarı boşluğu (G10 L20 Z değeri, mm). Dosya başka değer taşısa da açılışta buna çevrilir.
const DEFAULT_SETTINGS = { sound: true, vibration: true, scanSubnet: '', scanPort: 80, link: null, headOffset: -2 };

export const MAX_FILES = 10;
// Boyut hesabı: saklanan metnin UTF-16 uzunluğu (String.length) sayılır, bayt değil.
// Toplam ve tek dosya sınırı 2 MB = 2 * 1024 * 1024 birimdir.
export const MAX_TOTAL = 2 * 1024 * 1024;

// Torcu açan tek hazır makro 'Torç testi'dir (çalıştırmadan önce onay sorulur). Hepsi düzenlenebilir ya da silinebilir.
const DEFAULT_MACRO_LIST = [
  ['XY sıfıra git', 'G90 G0 X0 Y0'],
  ['Z sıfıra git', 'G90 G0 Z0'],
  ['Z 10 mm yukarı', 'G91 G0 Z10\nG90'],
  ['Z prob (sıfırla)', 'G38.2 Z-20 F50\nG10 L20 P1 Z0\nG91 G0 Z5\nG90'],
  ['Torç / iş mili kapat', 'M3 S0'],
  // Torcu yarım saniye yakıp söndürür: röle, tetik ve hava denenir. Torcun altı boş olmalı
  ['Torç testi', 'M3 S1000\nG4 P0.5\nM3 S0'],
  // Z Home'da en üste çıkar (makine ayarı): sac yüklerken / sarf değiştirirken torç kenara takılmaz
  ['Torcu en üste çek', '$HZ'],
  ['Kaldır, XY sıfıra git', '$HZ\nG90 G0 X0 Y0'],
  // Prob girişini dener: değmezse kart hata verir; iş sıfırını DEĞİŞTİRMEZ
  ['Prob testi (sıfırlamaz)', 'G91\nG38.2 Z-30 F60\nG0 Z10\nG90'],
  // Yarım kalan kesimden sonra kalan kipleri temizler (göreli kip, inç vb.)
  ['Kipleri sıfırla', 'M3 S0\nG90 G21 G17 G94 G54'],
];

export function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `id-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// Kayıtlı listede (aynı G-code ile) bulunmayan hazır makrolar: "Hazır makroları geri getir" bunları ekler
export function missingDefaults(list) {
  const have = new Set((list ?? []).map((m) => String(m.gcode).trim()));
  return defaultMacros().filter((m) => !have.has(m.gcode.trim()));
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
  let recipesCache = null;

  // Dizin: en eski başta. Her giriş { name, size, openedAt }.
  const readIndex = () => {
    const v = read('files:index', []);
    return Array.isArray(v) ? v.filter((e) => e && typeof e.name === 'string') : [];
  };
  const fileKey = (name) => PREFIX + 'file:' + name;
  const loadText = (name) => { try { return storage.getItem(fileKey(name)); } catch { return null; } };
  const dropFile = (name) => { try { storage.removeItem(fileKey(name)); } catch { /* yok say */ } };

  const listMachines = () => {
    const v = read('machines', []);
    return Array.isArray(v) ? v.filter((m) => m && m.id && m.lastIp) : [];
  };

  return {
    listMachines,
    saveMachine(m) {
      const list = listMachines();
      const full = { port: 80, wsPort: null, hostname: null, ...m, id: m.id ?? newId() };
      const i = list.findIndex((x) => x.id === full.id);
      if (i >= 0) list[i] = full; else list.push(full);
      write('machines', list);
      return full;
    },
    removeMachine(id) { write('machines', listMachines().filter((x) => x.id !== id)); },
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
    // Reçeteler: kayıt yoksa başlangıç reçetesi ilk okumada bir kez üretilir (makrolar gibi)
    recipes() {
      const list = cleanRecipes(read('recipes', null));
      if (list) return list;
      if (!recipesCache) {
        recipesCache = defaultRecipes();
        write('recipes', recipesCache);
      }
      return recipesCache;
    },
    saveRecipes(list) {
      if (!write('recipes', list)) throw new Error('Kaydedilemedi: depolama dolu');
      recipesCache = null;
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

// Taramada bulunan kartları kayıtlı makinelerle eşleştirir.
// Aynı hostname birden fazla kartta/kayıtta varsa ve IP de tutmuyorsa tahmin etmez: 'ambiguous'.
export function matchFound(machines, found) {
  const matches = {};
  const ambiguous = [];
  const used = new Set();
  const count = (arr, h) => arr.filter((x) => x.hostname === h).length;

  for (const f of found) {
    // Adı başka bir kayıtlı makineyle ortaksa IP'ye de güvenilmez (DHCP iki kartın adresini değiştirebilir)
    if (f.hostname && count(machines, f.hostname) > 1) continue;
    const byIp = machines.filter((m) => m.lastIp === f.ip && (!m.hostname || !f.hostname || m.hostname === f.hostname));
    if (byIp.length === 1 && !used.has(byIp[0].id)) {
      matches[f.ip] = byIp[0].id;
      used.add(byIp[0].id);
    }
  }
  for (const f of found) {
    if (matches[f.ip] || !f.hostname) continue;
    const stored = machines.filter((m) => m.hostname === f.hostname && !used.has(m.id));
    if (stored.length === 0) continue;
    if (stored.length === 1 && count(found, f.hostname) === 1 && count(machines, f.hostname) === 1) {
      matches[f.ip] = stored[0].id;
      used.add(stored[0].id);
    } else {
      ambiguous.push(f.ip);
    }
  }
  return { matches, ambiguous };
}
