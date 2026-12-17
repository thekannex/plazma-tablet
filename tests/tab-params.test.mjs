import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { paramModel, setParamEdit, setFeedPercent, parseNum, validFor, editsKey, restoreEdits } from '../www/js/ui/tab-params.js';
import { interpret } from '../www/js/gcode/interp.js';
import { findParams, applyParams } from '../www/js/gcode/params.js';

const text = readFileSync(new URL('./fixtures/delik-testi.gcode', import.meta.url), 'utf8');
const program = interpret(text);
const { groups } = findParams(text, program);

const rows = (m, kind) => m.find((g) => g.kind === kind).rows;

test('paramModel: delik testinde kesim hızı üç satır (her biri 3 satırda geçer), değişmemiş', () => {
  const m = paramModel(groups, {});
  const cf = rows(m, 'cutFeed');
  assert.deepEqual(cf.map((r) => [r.value, r.count, r.current, r.changed]),
    [[1000, 3, 1000, false], [1250, 3, 1250, false], [1500, 3, 1500, false]]);
  assert.equal(m.find((g) => g.kind === 'cutFeed').label, 'Kesim hızı');
});

test('setParamEdit: 1500 → 1600 yalnız o satırı değiştirir; eski değere dönünce kayıt silinir', () => {
  const e = setParamEdit({}, 'cutFeed', 1500, 1600);
  assert.deepEqual(e, { cutFeed: { 1500: 1600 } });
  const cf = rows(paramModel(groups, e), 'cutFeed');
  assert.deepEqual(cf.map((r) => [r.current, r.changed]), [[1000, false], [1250, false], [1600, true]]);
  const out = applyParams(text, program, e);
  assert.equal(out.changes.length, 3, 'deliğin üç kesim satırında F1500 → F1600');
  assert.ok(out.changes.every((c) => c.after.includes('F1600')));
  assert.deepEqual(setParamEdit(e, 'cutFeed', 1500, 1500), {});
});

test('setFeedPercent: oran tüm kesim hızlarına; açık düzenleme önce gelir', () => {
  let e = setFeedPercent({}, 110);
  assert.deepEqual(rows(paramModel(groups, e), 'cutFeed').map((r) => r.current), [1100, 1375, 1650]);
  e = setParamEdit(e, 'cutFeed', 1000, 900);
  assert.deepEqual(rows(paramModel(groups, e), 'cutFeed').map((r) => r.current), [900, 1375, 1650]);
  // oranla aynı değer yazılırsa açık kayıt gereksiz
  assert.deepEqual(setParamEdit(e, 'cutFeed', 1000, 1100).cutFeed, undefined);
  assert.equal(setFeedPercent(e, null).cutFeedPercent, undefined);
  assert.equal(setFeedPercent(e, 100).cutFeedPercent, undefined, '%100 = oran yok');
});

test('parseNum ve validFor', () => {
  assert.equal(parseNum('1,5'), 1.5);
  assert.equal(parseNum(' -2.3 '), -2.3);
  assert.ok(Number.isNaN(parseNum('')));
  assert.ok(Number.isNaN(parseNum('abc')));
  assert.ok(Number.isNaN(parseNum('1.2.3')));
  assert.equal(validFor('cutFeed', 0), false);
  assert.equal(validFor('cutFeed', 1600), true);
  assert.equal(validFor('pierceDelay', 0), true);
  assert.equal(validFor('pierceDelay', -1), false);
  assert.equal(validFor('headOffset', -2.3), true);
  assert.equal(validFor('safeZ', NaN), false);
});

test('validFor: yükseklikler sıfırdan büyük (Z0 sac yüzeyi), kafa ofseti serbest', () => {
  for (const k of ['cutZ', 'pierceZ', 'safeZ']) {
    assert.equal(validFor(k, 0), false, k + ' 0');
    assert.equal(validFor(k, -1.5), false, k + ' eksi');
    assert.equal(validFor(k, 1.5), true, k + ' artı');
  }
  assert.equal(validFor('probeFeed', 0), false);
  assert.equal(validFor('headOffset', 0), true);
  assert.equal(validFor('headOffset', -2.3), true);
});

test('editsKey / restoreEdits: düzenlemeler yalnız aynı dosyaya geri yüklenir', () => {
  const e = setParamEdit({}, 'cutFeed', 1500, 1600);
  const saved = { key: editsKey('delik.nc', text), edits: e };
  assert.deepEqual(restoreEdits(saved, 'delik.nc', text), { edits: e, dropped: false });
  // içerik değişti (aynı ad, aynı uzunluk bile olsa özet farklı)
  const other = text.replace('F1500', 'F1600');
  assert.equal(other.length, text.length);
  assert.notEqual(editsKey('delik.nc', other), saved.key);
  assert.deepEqual(restoreEdits(saved, 'delik.nc', other), { edits: {}, dropped: true });
  assert.deepEqual(restoreEdits(saved, 'baska.nc', text), { edits: {}, dropped: true });
  // kayıt yok ya da boş düzenleme: uyarı yok
  assert.deepEqual(restoreEdits(null, 'delik.nc', text), { edits: {}, dropped: false });
  assert.deepEqual(restoreEdits({ key: 'x', edits: {} }, 'delik.nc', text), { edits: {}, dropped: false });
});
