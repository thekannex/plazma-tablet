// Kesim defteri: her kesimin parametreleri, sonucu ve kullanıcı notu.
// DOM kullanmaz; depo (localStorage arayüzü) dışarıdan verilir.
// Tek anahtar altında JSON dizisi (en eski başta) saklanır. Kesim kaydı (log:*) ve
// dosya deposu (plazma.*) anahtarlarıyla çakışmaz.
export const MAX_ENTRIES = 500;
const KEY = 'journal';

export function createJournal(storage = globalThis.localStorage) {
  // corrupt: değer var ama okunamıyor (bozuk JSON / dizi değil)
  const readState = () => {
    let raw = null;
    try { raw = storage.getItem(KEY); } catch { /* yok say */ }
    if (raw == null) return { list: [], corrupt: false, raw };
    try {
      const v = JSON.parse(raw);
      if (Array.isArray(v)) return { list: v, corrupt: false, raw };
    } catch { /* bozuk */ }
    return { list: [], corrupt: true, raw };
  };
  const read = () => readState().list;
  // Kota dolarsa en eski kaydı atıp bir kez daha dener; yine olmazsa Türkçe hata verir.
  const write = (list) => {
    try {
      storage.setItem(KEY, JSON.stringify(list));
    } catch {
      if (list.length <= 1) throw new Error('Defter kaydedilemedi (depolama dolu)');
      try {
        storage.setItem(KEY, JSON.stringify(list.slice(1)));
      } catch {
        throw new Error('Defter kaydedilemedi (depolama dolu)');
      }
    }
  };
  // Artan kimlik: zaman damgası + sayaç. Son saklanan kimlikten türetilir; böylece
  // saat geri gitse ya da başka örnek eklese de kimlikler artmaya devam eder.
  const newId = (list) => {
    const m = /^(\d+)-(\d+)$/.exec(String(list.at(-1)?.id ?? ''));
    const lt = m ? Number(m[1]) : 0;
    const lc = m ? Number(m[2]) : 0;
    const t = Date.now();
    const [stamp, c] = t > lt ? [t, 0] : [lt, lc + 1];
    return `${stamp}-${String(c).padStart(4, '0')}`;
  };

  return {
    add(entry) {
      const { list, corrupt, raw } = readState();
      // Bozuk defter sessizce ezilmez: yedek anahtara kopyalanır
      if (corrupt) { try { storage.setItem(KEY + '.bozuk', raw); } catch { /* yok say */ } }
      const e = { note: '', ...entry, id: newId(list) };
      list.push(e);
      while (list.length > MAX_ENTRIES) list.shift();
      write(list);
      return e.id;
    },
    // Yeni üstte
    list() {
      return read().reverse();
    },
    get(id) {
      return read().find((e) => e.id === id) ?? null;
    },
    update(id, patch) {
      const list = read();
      const i = list.findIndex((e) => e.id === id);
      if (i < 0) return false;
      list[i] = { ...list[i], ...patch, id };
      write(list);
      return true;
    },
  };
}
