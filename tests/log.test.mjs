import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JobLog, MAX_LOGS } from '../www/js/job/log.js';

// localStorage taklidi (Map üzerinde), yazımları sayar
class MemStorage {
  constructor() { this.map = new Map(); this.writes = []; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.writes.push(k); this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
}

function clock(t = 1000) {
  const c = () => c.t;
  c.t = t;
  return c;
}

const META = { fileName: 'parca.nc', runFile: 'tablet-is.nc', text: 'G0 X1\n', edits: [], wco: [10, 20, -5], startedAt: 1000 };

test('start kaydı oluşturur, meta saklanır', () => {
  const storage = new MemStorage();
  const now = clock();
  const log = new JobLog({ storage, now });
  const id = log.start(META);
  const e = JobLog.load(id, storage);
  assert.deepEqual(e.meta, META);
  assert.equal(e.result, null);
  assert.deepEqual(e.samples, []);
  assert.equal(JobLog.list(storage)[0].id, id);
});

test('örnekler bellekte birikir, 1 s\'de bir yazılır', () => {
  const storage = new MemStorage();
  const now = clock();
  const log = new JobLog({ storage, now });
  const id = log.start(META);
  for (let i = 1; i <= 9; i++) { now.t = 1000 + i * 100; log.add([now.t, 'Run', i, 0, 0, i]); }
  assert.equal(JobLog.load(id, storage).samples.length, 0, '1 s dolmadan yazılmaz');
  now.t = 2000; log.add([2000, 'Run', 10, 0, 0, 10]);
  assert.equal(JobLog.load(id, storage).samples.length, 10, '1 s dolunca yazılır');
  now.t = 2100; log.add([2100, 'Run', 11, 0, 0, 11]);
  assert.equal(JobLog.load(id, storage).samples.length, 10);
  log.finish('done');
  const e = JobLog.load(id, storage);
  assert.equal(e.samples.length, 11, 'bitişte kalan da yazılır');
  assert.equal(e.result, 'done');
  assert.equal(e.endedAt, 2100);
  assert.deepEqual(e.samples[10], [2100, 'Run', 11, 0, 0, 11]);
});

test('kuru kesim kaydı devam penceresine düşmez, yeniden bağlanmada bulunur', () => {
  const storage = new MemStorage();
  const now = clock();
  const real = new JobLog({ storage, now });
  const a = real.start(META);
  real.finish('usb');
  now.t += 1000;
  const dry = new JobLog({ storage, now });
  const d = dry.start({ ...META, dryRun: true });
  assert.equal(JobLog.lastUnfinished(storage), a, 'kuru kesim atlanır, yarım gerçek kesim bulunur');
  assert.equal(JobLog.lastUnfinished(storage, { includeDry: true }), d);
  dry.finish('stop');
  assert.equal(JobLog.lastUnfinished(storage), a);
  // uygulama kuru kesim sürerken kapandı: yeniden açılınca kayda bağlanılabilir
  const now2 = clock(9000);
  const d2 = new JobLog({ storage, now: now2 }).start({ ...META, dryRun: true });
  const again = new JobLog({ storage, now: now2 });
  assert.equal(again.attachUnfinished(META.runFile)?.id, d2);
});

test('21. iş eklenince en eski silinir', () => {
  const storage = new MemStorage();
  const now = clock();
  const ids = [];
  for (let i = 0; i < MAX_LOGS + 1; i++) {
    now.t = 1000 + i * 1000;
    const log = new JobLog({ storage, now });
    ids.push(log.start({ ...META, startedAt: now.t }));
    log.finish('done');
  }
  assert.equal(MAX_LOGS, 20);
  const list = JobLog.list(storage);
  assert.equal(list.length, 20);
  assert.equal(list[0].id, ids[20], 'en yeni başta');
  assert.ok(!list.some((x) => x.id === ids[0]));
  assert.equal(JobLog.load(ids[0], storage), null, 'eski kaydın verisi de silinir');
  assert.ok(JobLog.load(ids[1], storage));
});

test('lastUnfinished bitmemiş en yeni kaydı döner; markResumed ile düşer', () => {
  const storage = new MemStorage();
  const now = clock();
  const mk = (result) => {
    now.t += 1000;
    const log = new JobLog({ storage, now });
    const id = log.start(META);
    if (result) log.finish(result);
    return id;
  };
  assert.equal(JobLog.lastUnfinished(storage), null);
  const a = mk('usb');
  mk('done');
  assert.equal(JobLog.lastUnfinished(storage), a, 'done atlanır');
  const b = mk(null); // uygulama kesim sırasında kapandı: sonuç yok
  assert.equal(JobLog.lastUnfinished(storage), b);
  JobLog.markResumed(b, storage);
  assert.equal(JobLog.load(b, storage).result, 'resumed');
  assert.equal(JobLog.lastUnfinished(storage), a);
  JobLog.markResumed(a, storage);
  assert.equal(JobLog.lastUnfinished(storage), null);
});

test('reopen: kesinti geri alınınca kayıt sürer', () => {
  const storage = new MemStorage();
  const now = clock();
  const log = new JobLog({ storage, now });
  const id = log.start(META);
  log.add([1100, 'Run', 1, 0, 0, 1]);
  log.finish('usb');
  assert.equal(JobLog.lastUnfinished(storage), id);
  log.reopen();
  assert.equal(JobLog.load(id, storage).result, null);
  now.t = 3000; log.add([3000, 'Run', 2, 0, 0, 2]);
  log.finish('done');
  const e = JobLog.load(id, storage);
  assert.equal(e.result, 'done');
  assert.equal(e.samples.length, 2);
  assert.equal(JobLog.lastUnfinished(storage), null);
});

test('bozuk ya da eksik kayıt hata vermez', () => {
  const storage = new MemStorage();
  storage.setItem('log:index', '{bozuk');
  assert.deepEqual(JobLog.list(storage), []);
  assert.equal(JobLog.load('yok', storage), null);
  assert.equal(JobLog.lastUnfinished(storage), null);
});

test('parçalı yazım: meta bir kez, yalnız açık parça yeniden yazılır', () => {
  const storage = new MemStorage();
  const now = clock();
  const log = new JobLog({ storage, now, chunkSize: 5 });
  const id = log.start(META);
  for (let i = 1; i <= 12; i++) { now.t += 1000; log.add([now.t, 'Run', i, 0, 0, i]); }
  assert.ok(storage.getItem(`log:${id}:0`) && storage.getItem(`log:${id}:1`) && storage.getItem(`log:${id}:2`));
  const mark = storage.writes.length;
  now.t += 1000; log.add([now.t, 'Run', 13, 0, 0, 13]);
  const keys = storage.writes.slice(mark);
  assert.deepEqual(keys, [`log:${id}:2`], 'yalnız açık parça yazıldı');
  assert.equal(storage.writes.filter((k) => k === `log:${id}:meta`).length, 1, 'meta bir kez');
  assert.equal(JSON.parse(storage.getItem(`log:${id}:0`)).length, 5);
  log.finish('done');
  const e = JobLog.load(id, storage);
  assert.equal(e.samples.length, 13);
  assert.deepEqual(e.samples.map((s) => s[2]), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.equal(e.result, 'done');
  assert.ok(!storage.writes.slice(mark).includes(`log:${id}:0`));
});

test('silinen kaydın bütün parçaları gider', () => {
  const storage = new MemStorage();
  const now = clock();
  const first = new JobLog({ storage, now, chunkSize: 2 });
  const id0 = first.start(META);
  for (let i = 0; i < 5; i++) { now.t += 1000; first.add([now.t, 'Run', i, 0, 0, i]); }
  first.note({ kind: 'error', code: 20 });
  first.finish('done');
  for (let i = 0; i < MAX_LOGS; i++) { now.t += 1000; const l = new JobLog({ storage, now }); l.start(META); l.finish('done'); }
  assert.ok(![...storage.map.keys()].some((k) => k.startsWith(`log:${id0}:`)));
});

test('notlar (hata, WCO değişimi) kayda girer', () => {
  const storage = new MemStorage();
  const now = clock();
  const log = new JobLog({ storage, now });
  const id = log.start(META);
  log.note({ t: 1500, kind: 'error', code: 20 });
  log.note({ t: 1600, kind: 'wco', wco: [0, 0, -37.7] });
  assert.deepEqual(JobLog.load(id, storage).notes, [{ t: 1500, kind: 'error', code: 20 }, { t: 1600, kind: 'wco', wco: [0, 0, -37.7] }]);
});

test('yazılamazsa sessiz kalmaz: writeFailed ve writeerror olayı', () => {
  const storage = new MemStorage();
  const now = clock();
  const log = new JobLog({ storage, now });
  log.start(META);
  let events = 0;
  log.addEventListener('writeerror', () => events++);
  storage.setItem = () => { throw new Error('QuotaExceededError'); };
  now.t += 1000; log.add([now.t, 'Run', 1, 0, 0, 1]);
  assert.equal(log.writeFailed, true);
  assert.ok(events >= 1);
});

// ---- Son düzeltme dalgası: depolama bütçesi ----
import { LOG_BUDGET } from '../www/js/job/log.js';

// Sınırlı depo: toplam karakter sınırı aşılırsa setItem hata verir (localStorage kotası gibi)
class CapStorage extends MemStorage {
  constructor(cap) { super(); this.cap = cap; }
  size() { let n = 0; for (const [k, v] of this.map) n += k.length + v.length; return n; }
  setItem(k, v) {
    const old = this.map.has(k) ? k.length + this.map.get(k).length : 0;
    if (this.size() - old + k.length + String(v).length > this.cap) throw new Error('QuotaExceededError');
    super.setItem(k, v);
  }
}
const logChars = (storage) => [...storage.map].filter(([k]) => k.startsWith('log:') && k !== 'log:index')
  .reduce((n, [k, v]) => n + k.length + v.length, 0);

test('bütçe: yeni kayıttan önce eski bitmiş kayıtlar silinir, toplam bütçenin altında kalır', () => {
  assert.ok(LOG_BUDGET >= 1_000_000 && LOG_BUDGET <= 3_000_000);
  const storage = new MemStorage();
  const now = clock();
  const big = { ...META, text: 'G1 X1\n'.repeat(500) }; // ~3000 karakter
  const ids = [];
  for (let i = 0; i < 8; i++) {
    now.t += 1000;
    const log = new JobLog({ storage, now, budget: 10000 });
    ids.push(log.start(big));
    log.finish('done');
    assert.ok(logChars(storage) <= 10000, 'kayıt ' + i + ': ' + logChars(storage));
  }
  assert.ok(JobLog.load(ids.at(-1), storage), 'yeni kayıt duruyor');
  assert.equal(JobLog.load(ids[0], storage), null, 'en eski silindi');
  assert.ok(!JobLog.list(storage).some((x) => x.id === ids[0]), 'dizinden de silindi');
});

test('bütçe: devam edilmemiş (lastUnfinished) kayıt hiç silinmez', () => {
  const storage = new MemStorage();
  const now = clock();
  const big = { ...META, text: 'G1 X1\n'.repeat(500) };
  const first = new JobLog({ storage, now, budget: 10000 });
  const keep = first.start(big);
  first.finish('usb'); // yarım kaldı
  for (let i = 0; i < 8; i++) {
    now.t += 1000;
    const log = new JobLog({ storage, now, budget: 10000 });
    log.start(big);
    log.finish('done');
  }
  assert.equal(JobLog.lastUnfinished(storage), keep);
  assert.ok(JobLog.load(keep, storage), 'yarım kayıt duruyor');
});

test('kota doldu: yazım sırasında da yarım kayıt silinmez (yalnız bitmişler)', () => {
  const storage = new CapStorage(20000);
  const now = clock();
  const big = { ...META, text: 'G1 X1\n'.repeat(500) };
  const first = new JobLog({ storage, now });
  const keep = first.start(big);
  first.finish('pause');
  now.t += 1000;
  const done1 = new JobLog({ storage, now });
  const d = done1.start(big); done1.finish('done');
  now.t += 1000;
  const log = new JobLog({ storage, now });
  log.start(META);
  for (let i = 0; i < 4000; i++) { now.t += 100; log.add([now.t, 'Run', i, i, 1.5, 50]); }
  log.finish('done');
  assert.ok(JobLog.load(keep, storage), 'yarım kayıt korundu');
  assert.equal(JobLog.load(d, storage), null, 'bitmiş kayıt yer açmak için silindi');
});
