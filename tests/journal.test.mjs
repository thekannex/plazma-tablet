import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJournal, MAX_ENTRIES } from '../www/js/job/journal.js';
import { createStore, MAX_FILES, MAX_TOTAL } from '../www/js/store.js';

class MemStorage {
  constructor() { this.map = new Map(); this.failNext = 0; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) {
    if (this.failNext > 0) { this.failNext--; throw new Error('QuotaExceeded'); }
    this.map.set(k, String(v));
  }
  removeItem(k) { this.map.delete(k); }
}

const E = (n) => ({ date: '2026-12-17', fileName: `p${n}.nc`, edits: [], changes: 0, wco: [0, 0, 0], durationSec: 10, result: 'done', reason: '', amp: null, note: '' });

test('defter: ekle, yeni üstte sırala, get', () => {
  const j = createJournal(new MemStorage());
  const a = j.add(E(1));
  const b = j.add(E(2));
  assert.notEqual(a, b);
  assert.deepEqual(j.list().map((e) => e.fileName), ['p2.nc', 'p1.nc']);
  assert.equal(j.get(a).fileName, 'p1.nc');
  assert.equal(j.get('yok'), null);
});

test('defter: kimlikler artar, aynı ms içinde de ayrışır', () => {
  const j = createJournal(new MemStorage());
  const ids = Array.from({ length: 20 }, (_, i) => j.add(E(i)));
  assert.equal(new Set(ids).size, 20);
  assert.deepEqual([...ids].sort(), ids);
});

test('defter: update yamayı birleştirir, kimlik değişmez', () => {
  const j = createJournal(new MemStorage());
  const id = j.add(E(1));
  j.update(id, { note: 'temiz kesim', amp: 58, id: 'x' });
  const e = j.get(id);
  assert.equal(e.note, 'temiz kesim');
  assert.equal(e.amp, 58);
  assert.equal(e.id, id);
  assert.equal(e.fileName, 'p1.nc');
  assert.equal(j.update('yok', { note: 'a' }), false);
});

test('defter: 501. kayıtta en eski silinir', () => {
  const j = createJournal(new MemStorage());
  for (let i = 0; i < MAX_ENTRIES + 1; i++) j.add(E(i));
  const l = j.list();
  assert.equal(l.length, MAX_ENTRIES);
  assert.equal(l[0].fileName, 'p500.nc');
  assert.equal(l.at(-1).fileName, 'p1.nc');
});

test('defter: kota dolunca en eski atılıp bir kez daha denenir', () => {
  const s = new MemStorage();
  const j = createJournal(s);
  j.add(E(1)); j.add(E(2));
  s.failNext = 1;
  j.add(E(3));
  assert.deepEqual(j.list().map((e) => e.fileName), ['p3.nc', 'p2.nc']);
  s.failNext = 2;
  assert.throws(() => j.add(E(4)), /Defter kaydedilemedi/);
});

test('depo: kaydet, yükle, son dosyalar yeni üstte', () => {
  let t = 100;
  const st = createStore(new MemStorage(), { now: () => t++ });
  st.saveFile('a.nc', 'G0 X1');
  st.saveFile('b.nc', 'G0 X22');
  assert.equal(st.loadFile('a.nc'), 'G0 X1');
  assert.equal(st.loadFile('yok.nc'), null);
  assert.deepEqual(st.recentFiles(), [
    { name: 'b.nc', size: 6, openedAt: 101 },
    { name: 'a.nc', size: 5, openedAt: 100 },
  ]);
});

test('depo: 11. dosyada en eski silinir', () => {
  const s = new MemStorage();
  const st = createStore(s);
  for (let i = 0; i < MAX_FILES + 1; i++) st.saveFile(`f${i}.nc`, 'G0');
  const names = st.recentFiles().map((f) => f.name);
  assert.equal(names.length, MAX_FILES);
  assert.ok(!names.includes('f0.nc'));
  assert.equal(st.loadFile('f0.nc'), null);
  assert.equal(st.loadFile('f10.nc'), 'G0');
});

test('depo: 2 MB aşılınca en eski silinir', () => {
  const st = createStore(new MemStorage());
  const big = 'x'.repeat(MAX_TOTAL / 2 - 10);
  st.saveFile('a.nc', big);
  st.saveFile('b.nc', big);
  st.saveFile('c.nc', big);
  assert.deepEqual(st.recentFiles().map((f) => f.name), ['c.nc', 'b.nc']);
  assert.equal(st.loadFile('a.nc'), null);
});

test('depo: tek dosya 2 MB üstü reddedilir, mevcutlar korunur', () => {
  const st = createStore(new MemStorage());
  st.saveFile('a.nc', 'G0');
  assert.throws(() => st.saveFile('b.nc', 'x'.repeat(MAX_TOTAL + 1)), { message: 'Dosya çok büyük (en çok 2 MB)' });
  assert.equal(st.loadFile('a.nc'), 'G0');
  assert.equal(st.recentFiles().length, 1);
});

test('depo: aynı adla kaydetme üzerine yazar', () => {
  const st = createStore(new MemStorage());
  st.saveFile('a.nc', 'eski');
  st.saveFile('b.nc', 'b');
  st.saveFile('a.nc', 'yeni');
  assert.equal(st.loadFile('a.nc'), 'yeni');
  assert.deepEqual(st.recentFiles().map((f) => f.name), ['a.nc', 'b.nc']);
});

test('depo: yazma kotası dolunca en eski silinip bir kez denenir, olmazsa Türkçe hata', () => {
  const s = new MemStorage();
  const st = createStore(s);
  st.saveFile('a.nc', 'A');
  st.saveFile('b.nc', 'B');
  s.failNext = 1;
  st.saveFile('c.nc', 'C');
  assert.deepEqual(st.recentFiles().map((f) => f.name), ['c.nc', 'b.nc']);
  s.failNext = 2;
  assert.throws(() => st.saveFile('d.nc', 'D'), /Dosya kaydedilemedi/);
  assert.equal(st.loadFile('d.nc'), null);
});

test('depo: makrolar tek makine; kayıt yoksa hazır makrolar, kaydedilince onlar', () => {
  const st = createStore(new MemStorage());
  assert.ok(st.macros().length > 0);
  st.saveMacros([{ id: '1', name: 'A', gcode: 'M5' }]);
  assert.deepEqual(st.macros(), [{ id: '1', name: 'A', gcode: 'M5' }]);
  st.saveMacros([]);
  assert.deepEqual(st.macros(), []);
});

test('depo: anahtarlar kesim kaydı ve defterle çakışmaz', () => {
  const s = new MemStorage();
  const st = createStore(s);
  st.saveFile('a.nc', 'G0');
  st.saveMacros([]);
  createJournal(s).add(E(1));
  const keys = [...s.map.keys()];
  assert.ok(keys.every((k) => k === 'journal' || k.startsWith('plazma.')));
  assert.ok(!keys.some((k) => k.startsWith('log:')));
});

// Her dizin girişinin verisi yüklenebilmeli
const consistent = (st) => st.recentFiles().every((f) => st.loadFile(f.name) != null);

test('depo: başarısız kayıttan sonra dizin ile veri tutarlı', () => {
  const s = new MemStorage();
  const st = createStore(s);
  st.saveFile('a.nc', 'A');
  st.saveFile('b.nc', 'B');
  s.failNext = 2;
  assert.throws(() => st.saveFile('c.nc', 'C'), /Dosya kaydedilemedi/);
  assert.ok(consistent(st));
  assert.equal(st.loadFile('c.nc'), null);
});

test('depo: başarısız üzerine yazma eski içeriği korur', () => {
  const s = new MemStorage();
  const st = createStore(s);
  st.saveFile('x.nc', 'OLD');
  // veri yazımı geçer, dizin yazımı iki kez başarısız
  const orig = s.setItem.bind(s);
  s.setItem = (k, v) => { if (k === 'plazma.files:index') throw new Error('Quota'); orig(k, v); };
  assert.throws(() => st.saveFile('x.nc', 'NEW'), /Dosya kaydedilemedi/);
  assert.equal(st.loadFile('x.nc'), 'OLD');
  assert.equal(st.recentFiles().length, 1);
  assert.ok(consistent(st));
});

test('depo: saveMacros doluyken hata verir, saveSettings false döner', () => {
  const s = new MemStorage();
  const st = createStore(s);
  s.failNext = 1;
  assert.throws(() => st.saveMacros([]), /Kaydedilemedi: depolama dolu/);
  s.failNext = 1;
  assert.equal(st.saveSettings({ sound: false }), false);
  assert.equal(st.saveSettings({ sound: false }), true);
});

test('depo: hazır makrolar ilk okumadan sonra sabit', () => {
  const s = new MemStorage();
  assert.deepEqual(createStore(s).macros(), createStore(s).macros());
  const s2 = new MemStorage();
  s2.failNext = 1; // kayıt başarısız olsa bile aynı örnekte sabit
  const st = createStore(s2);
  assert.equal(st.macros()[0].id, st.macros()[0].id);
});

test('defter: kimlikler örnekler arası ve saat geri gidince artar', () => {
  const s = new MemStorage();
  const a = createJournal(s).add(E(1));
  const b = createJournal(s).add(E(2));
  assert.ok(b > a);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() - 100000;
    const c = createJournal(s).add(E(3));
    assert.ok(c > b);
  } finally { Date.now = realNow; }
});

test('defter: bozuk değer yedeğe alınır, sessizce ezilmez', () => {
  const s = new MemStorage();
  s.map.set('journal', '{bozuk');
  const j = createJournal(s);
  assert.deepEqual(j.list(), []);
  j.add(E(1));
  assert.equal(s.map.get('journal.bozuk'), '{bozuk');
  assert.equal(j.list().length, 1);
});
