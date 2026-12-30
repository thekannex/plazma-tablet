// Kesim kaydı: kesim boyunca 100 ms'lik durum örnekleri ve devam için gereken her şey.
// DOM kullanmaz; depo (localStorage arayüzü: getItem/setItem/removeItem) dışarıdan verilebilir.
// Anahtarlar:
//   'log:index'        özet listesi, en yeni başta: { id, startedAt, fileName, result }
//   'log:<id>:meta'    { id, meta, startedAt } — başta bir kez yazılır (meta.text büyük olabilir)
//   'log:<id>:end'     { result, endedAt }
//   'log:<id>:notes'   [{ t, kind, ... }] (ör. hata satırı, WCO değişimi)
//   'log:<id>:<n>'     örnek parçaları (her biri chunkSize örnek); yalnız açık parça yeniden yazılır
// Örnek: [t, durum, wx, wy, wz, sd]  (iş koordinatı, sd yüzde 0..100 ya da null)
// Olay: 'writeerror' (depoya yazılamadı; writeFailed = true)

export const MAX_LOGS = 20;
export const FLUSH_MS = 1000;
export const CHUNK_SIZE = 600; // 100 ms'de bir örnekle 1 dakika
// Kayıtların depoda kaplayabileceği en çok karakter. localStorage (~5 M karakter) dosyalar, ayarlar ve
// defterle paylaşılır: kayıtlar yarısını geçmesin (10 Hz'de 1 saatlik kesim ≈ 1,6 M karakter).
export const LOG_BUDGET = 2_500_000;
const INDEX = 'log:index';
const k = (id, part) => 'log:' + id + ':' + part;

function defaultStorage() {
  return globalThis.localStorage;
}

function readJson(storage, key, fallback) {
  try {
    const v = storage.getItem(key);
    if (v == null) return fallback;
    return JSON.parse(v);
  } catch {
    return fallback;
  }
}

function readIndex(storage) {
  const v = readJson(storage, INDEX, []);
  return Array.isArray(v) ? v : [];
}

// Bir kaydın bütün anahtarlarını sil
function removeLog(storage, id) {
  for (const p of ['meta', 'end', 'notes']) storage.removeItem(k(id, p));
  for (let n = 0; storage.getItem(k(id, n)) != null; n++) storage.removeItem(k(id, n));
}

// Kuru kesim kayıtları (dry) yarım sayılmaz: devam penceresi açılmaz, bütçede korunmaz
const unfinished = (x) => !x.dry && x.result !== 'done' && x.result !== 'resumed';

// Silinmeyecek kayıtlar: yazılan (yürüyen) kayıt ve ondan başka en yeni bitmemiş kayıt (devam penceresinin
// açacağı kayıt). Daha eski bitmemiş kayıtlara devam penceresi zaten ulaşmaz.
function protectedIds(idx, keepId) {
  const ids = new Set([keepId]);
  const u = idx.find((x) => x.id !== keepId && unfinished(x));
  if (u) ids.add(u.id);
  return ids;
}

// Bir kaydın depoda kapladığı karakter (anahtarlar dahil, yaklaşık)
function logSize(storage, id) {
  let n = 0;
  const add = (key) => { const v = storage.getItem(key); if (v != null) n += key.length + v.length; return v != null; };
  for (const p of ['meta', 'end', 'notes']) add(k(id, p));
  for (let c = 0; add(k(id, c)); c++) { /* parçalar */ }
  return n;
}

// Depo dolarsa (çok uzun kesimler) en eski kayıtları silip yeniden dener. Başarısızsa false.
function safeSet(storage, key, value, keepId) {
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    const idx = readIndex(storage);
    const keep = protectedIds(idx, keepId);
    for (let i = idx.length - 1; i >= 0; i--) {
      if (keep.has(idx[i].id)) continue;
      removeLog(storage, idx[i].id);
      idx.splice(i, 1);
      try {
        storage.setItem(INDEX, JSON.stringify(idx));
        storage.setItem(key, value);
        return true;
      } catch { /* bir eskisini daha sil */ }
    }
    return false;
  }
}

function setResult(storage, id, result, endedAt) {
  let ok = safeSet(storage, k(id, 'end'), JSON.stringify({ result, endedAt }), id);
  const idx = readIndex(storage);
  const it = idx.find((x) => x.id === id);
  if (it) { it.result = result; ok = safeSet(storage, INDEX, JSON.stringify(idx), id) && ok; }
  return ok;
}

export class JobLog extends EventTarget {
  constructor({ storage = defaultStorage(), now = () => Date.now(), flushMs = FLUSH_MS, chunkSize = CHUNK_SIZE, budget = LOG_BUDGET } = {}) {
    super();
    this.storage = storage;
    this.now = now;
    this.flushMs = flushMs;
    this.chunkSize = chunkSize;
    this.budget = budget;
    this.entry = null;
    this.writeFailed = false;
    this._lastFlush = 0;
    this._saved = 0; // tamamı yazılmış parçaların kapsadığı örnek sayısı
  }

  get id() { return this.entry?.id ?? null; }
  get samples() { return this.entry?.samples ?? []; }

  _check(ok) {
    if (!ok) {
      this.writeFailed = true;
      this.dispatchEvent(new Event('writeerror'));
    }
    return ok;
  }

  // meta: { fileName, runFile, text, edits, wco, startedAt, ... } → id
  start(meta) {
    const t = this.now();
    const idx = readIndex(this.storage);
    let id = String(t);
    for (let n = 2; idx.some((x) => x.id === id); n++) id = t + '-' + n;
    const startedAt = meta?.startedAt ?? t;
    this.entry = { id, meta, samples: [], notes: [], result: null, startedAt, endedAt: null };
    this.writeFailed = false;
    this._saved = 0;
    this._lastFlush = t;
    idx.unshift({ id, startedAt, fileName: meta?.fileName ?? '', result: null, ...(meta?.dryRun ? { dry: true } : {}) });
    // Son MAX_LOGS kayıt tutulur; fazlası bütün parçalarıyla silinir
    for (const old of idx.splice(MAX_LOGS)) removeLog(this.storage, old.id);
    const s = this.storage;
    // Bütçe: yeni kaydın başı da sığsın diye en eskiden başlayarak silinir (korunanlar hariç)
    const keep = protectedIds(idx, id);
    const sizes = new Map(idx.map((x) => [x.id, x.id === id ? 0 : logSize(s, x.id)]));
    let total = [...sizes.values()].reduce((a, b) => a + b, 0) + JSON.stringify(meta ?? null).length + 200;
    for (let i = idx.length - 1; i >= 0 && total > this.budget; i--) {
      if (keep.has(idx[i].id)) continue;
      total -= sizes.get(idx[i].id);
      removeLog(s, idx[i].id);
      idx.splice(i, 1);
    }
    this._check(safeSet(s, INDEX, JSON.stringify(idx), id)
      && safeSet(s, k(id, 'meta'), JSON.stringify({ id, meta, startedAt }), id)
      && safeSet(s, k(id, 'end'), JSON.stringify({ result: null, endedAt: null }), id));
    return id;
  }

  // Bellekte biriktirir; son yazımdan flushMs geçtiyse depoya yazar
  add(sample) {
    if (!this.entry) return;
    this.entry.samples.push(sample);
    if (this.now() - this._lastFlush >= this.flushMs) this.flush();
  }

  // Yazılmamış örnekleri içeren parçaları (normalde yalnız açık parça) yazar
  flush() {
    if (!this.entry) return;
    this._lastFlush = this.now();
    const { id, samples } = this.entry;
    const size = this.chunkSize;
    let ok = true;
    for (let n = Math.floor(this._saved / size); n * size < samples.length; n++) {
      const part = samples.slice(n * size, (n + 1) * size);
      ok = safeSet(this.storage, k(id, n), JSON.stringify(part), id) && ok;
      if (ok && part.length === size) this._saved = (n + 1) * size;
    }
    this._check(ok);
  }

  // Örnek dışı olay (hata satırı, WCO değişimi): hemen yazılır
  note(obj) {
    if (!this.entry) return;
    this.entry.notes.push(obj);
    this._check(safeSet(this.storage, k(this.entry.id, 'notes'), JSON.stringify(this.entry.notes), this.entry.id));
  }

  // result: 'done' ya da kesinti nedeni ('pause', 'stop', 'usb', 'power', 'reset', 'alarm', 'error', 'other')
  finish(result) {
    if (!this.entry) return;
    this.flush();
    this.entry.result = result;
    this.entry.endedAt = this.now();
    this._check(setResult(this.storage, this.entry.id, result, this.entry.endedAt));
  }

  // Kesinti nedeni sonradan netleşti (bağlantı koptu → elektrik kesildi). Kayıt bu arada kapatıldıysa
  // (ör. 'resumed') dokunulmaz. → değiştiyse true
  reclassify(result) {
    const e = this.entry;
    if (!e?.result || readIndex(this.storage).find((x) => x.id === e.id)?.result !== e.result) return false;
    e.result = result;
    this._check(setResult(this.storage, e.id, result, e.endedAt));
    return true;
  }

  // Kesinti geri alındı (ör. USB geç bağlandı, iş sürüyordu): kayıt sürer
  reopen() {
    if (!this.entry) return;
    this.entry.result = null;
    this.entry.endedAt = null;
    this._check(setResult(this.storage, this.entry.id, null, null));
  }

  // Uygulama yeniden açıldı, iş sürüyor: en yeni bitmemiş kayıt runFile'a aitse belleğe alınır ve
  // sürdürülür (sonuç yeniden boş yazılır). Dönüş: kayıt (entry) ya da null.
  attachUnfinished(runFile) {
    const id = JobLog.lastUnfinished(this.storage, { includeDry: true });
    if (!id) return null;
    const e = JobLog.load(id, this.storage);
    if (!e || e.meta?.runFile !== runFile) return null;
    this.entry = { id, meta: e.meta, samples: e.samples, notes: e.notes, result: null, startedAt: e.startedAt, endedAt: null };
    this.writeFailed = false;
    this._saved = Math.floor(e.samples.length / this.chunkSize) * this.chunkSize;
    this._lastFlush = this.now();
    this._check(setResult(this.storage, id, null, null));
    return this.entry;
  }

  // { id, meta, startedAt, samples, notes, result, endedAt } ya da null
  static load(id, storage = defaultStorage()) {
    const head = readJson(storage, k(id, 'meta'), null);
    if (!head || typeof head !== 'object') return null;
    const end = readJson(storage, k(id, 'end'), {}) || {};
    const notes = readJson(storage, k(id, 'notes'), []);
    const samples = [];
    for (let n = 0; ; n++) {
      const part = readJson(storage, k(id, n), null);
      if (!Array.isArray(part)) break;
      samples.push(...part);
    }
    return {
      id, meta: head.meta, startedAt: head.startedAt, samples,
      notes: Array.isArray(notes) ? notes : [], result: end.result ?? null, endedAt: end.endedAt ?? null,
    };
  }

  // Özetler, en yeni başta (en çok MAX_LOGS)
  static list(storage = defaultStorage()) {
    return readIndex(storage).slice(0, MAX_LOGS);
  }

  // Bitmemiş (sonucu 'done' ya da 'resumed' olmayan) en yeni kayıt; yoksa null.
  // Kuru kesim kayıtları yalnız includeDry ile (uygulama kuru kesim sürerken yeniden açıldıysa bağlanmak için)
  static lastUnfinished(storage = defaultStorage(), { includeDry = false } = {}) {
    const it = readIndex(storage).find((x) => (includeDry || !x.dry) && x.result !== 'done' && x.result !== 'resumed');
    return it ? it.id : null;
  }

  // Devam dosyası başlatıldı: bu kayıt artık "yarım" sayılmaz
  static markResumed(id, storage = defaultStorage()) {
    const end = readJson(storage, k(id, 'end'), {}) || {};
    return setResult(storage, id, 'resumed', end.endedAt ?? null);
  }
}
