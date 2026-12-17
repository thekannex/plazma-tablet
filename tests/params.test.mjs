import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret } from '../www/js/gcode/interp.js';
import { PARAM_KINDS, PARAM_LABELS, findParams, applyParams } from '../www/js/gcode/params.js';

const read = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');

test('delik testi grupları', () => {
  const t = read('delik-testi.gcode'); const g = findParams(t, interpret(t)).groups;
  assert.deepEqual(g.cutFeed.map((x) => [x.value, x.count]), [[1000, 3], [1250, 3], [1500, 3]]);
  assert.deepEqual(g.pierceDelay.map((x) => x.value), [1.5]);
  assert.deepEqual(g.headOffset.map((x) => x.value), [-2.3]);
  assert.deepEqual(g.cutZ.map((x) => x.value), [1.5]);
  assert.deepEqual(g.probeFeed.map((x) => [x.value, x.count]), [[300, 3]]);
  assert.deepEqual(g.pierceZ.map((x) => x.value), [3.8]);
  assert.deepEqual(g.safeZ.map((x) => [x.value, x.count]), [[10, 4]]);
});
test('el yazısı dosyada dalış F500 kesim hızı sayılmaz', () => {
  const t = read('uc-sekil.nc'); const g = findParams(t, interpret(t)).groups;
  assert.ok(!g.cutFeed.some((x) => x.value === 500));
  assert.deepEqual(g.cutFeed.map((x) => x.value), [4000]);
  assert.deepEqual(g.cutZ.map((x) => x.value), [1.5]);
});
test('yalnız seçilen rol değişir, aynı sayı başka rolde kalır', () => {
  const t = 'G90\nG0 Z1.5\nG0 X0 Y0\nG38.2 Z-50 F300\nG10 L20 P1 Z-2.3\nG0 Z3.8\nM3 S1000\nG4 P1.5\nG1 X5 Z1.5 F2500\nM5\nG0 Z10\n';
  const { text, changes } = applyParams(t, interpret(t), { cutZ: { '1.5': 1.2 } });
  assert.match(text, /G0 Z1\.5\n/);          // güvenli hareket değişmedi
  assert.match(text, /G1 X5 Z1\.2 F2500/);
  assert.equal(changes.length, 1);
});
test('yüzde ile hız, CRLF ve yorum korunur', () => {
  const t = 'G0 X0 Y0\r\nG38.2 Z-50 F300\r\nG10 L20 Z-2\r\nG0 Z3.8\r\nM3\r\nG4 P1\r\ng1x5f2000 ; giris\r\nM5\r\n';
  const { text } = applyParams(t, interpret(t), { cutFeedPercent: 110 });
  assert.equal(text, t.replace('f2000', 'f2200'));
});
test('tanınmayan kontür listelenir ve değişmez', () => {
  const t = 'G0 X0 Y0\nM3\nG1 X5 F1000\nM5\n';
  const r = findParams(t, interpret(t));
  assert.deepEqual(r.unrecognized, [0]);
  assert.equal(applyParams(t, interpret(t), { cutFeedPercent: 200 }).text, t);
});
test('sabitler', () => {
  assert.deepEqual(PARAM_KINDS, ['safeZ', 'probeFeed', 'headOffset', 'pierceZ', 'pierceDelay', 'cutZ', 'cutFeed']);
  assert.equal(PARAM_LABELS.pierceDelay, 'Delme süresi (s)');
  assert.equal(PARAM_LABELS.safeZ, 'Güvenli yükseklik');
});
test('ref aralığı yalnız sayıyı gösterir', () => {
  const t = read('delik-testi.gcode'); const p = interpret(t);
  const g = findParams(t, p).groups;
  for (const x of g.pierceDelay) for (const r of x.refs) {
    assert.equal(p.lines[r.line].raw.slice(r.start, r.end), '1.5');
  }
});
test('yeni sayı biçimi, değişmeyen düzenleme ve olmayan değer', () => {
  const t = 'G0 X0 Y0\nG38.2 Z-50 F300\nG10 L20 Z-2\nG0 Z3.8\nM3\nG4 P1\nG1 X5 F2500\nM5\n';
  const p = interpret(t);
  let r = applyParams(t, p, { cutFeed: { '2500': 2500 }, pierceDelay: { '1': 1.00004 } });
  assert.equal(r.text, t); assert.equal(r.changes.length, 0);
  r = applyParams(t, p, { cutFeed: { '999': 1 } });
  assert.equal(r.text, t);
  r = applyParams(t, p, { headOffset: { '-2': -2.30000 }, pierceZ: { '3.8': 4.10 } });
  assert.match(r.text, /G10 L20 Z-2\.3\n/); assert.match(r.text, /G0 Z4\.1\n/);
  r = applyParams(t, p, { pierceDelay: { '1': 0.00001 } });
  assert.match(r.text, /G4 P0\n/);
  assert.deepEqual(r.changes[0], { line: 5, before: 'G4 P1', after: 'G4 P0' });
});
test('küçük harf, boşluksuz, CRLF: dokunulmayan baytlar korunur', () => {
  const t = 'g0x0y0\r\ng38.2z-50f300\r\ng10l20z-2\r\ng0z3.8\r\nm3s1000\r\ng4p1\r\ng1x10y5f2500\r\nm5\r\ng0z10\r\n';
  const p = interpret(t);
  const g = findParams(t, p).groups;
  assert.deepEqual(g.cutFeed.map((x) => x.value), [2500]);
  const { text } = applyParams(t, p, { cutFeed: { '2500': 1800 }, pierceDelay: { '1': 2.5 } });
  assert.equal(text, t.replace('f2500', 'f1800').replace('g4p1', 'g4p2.5'));
});
test('yalnız Z dalış satırı: Z kesim yüksekliği, F dokunulmaz', () => {
  const t = 'G0 X0 Y0\nG38.2 Z-50 F300\nG10 L20 Z-2\nG0 Z3.8\nM3\nG4 P1\nG1 Z1.5 F500\nG1 X5 F2000\nM5\n';
  const r = applyParams(t, interpret(t), { cutFeedPercent: 50, cutZ: { '1.5': 1 } });
  assert.equal(r.text, t.replace('Z1.5', 'Z1').replace('F2000', 'F1000'));
});
test('Plasma Kontrol rampa satırı: F kesim hızı, Z1.5 kesim yüksekliği', () => {
  const t = read('delik-testi.gcode'); const p = interpret(t);
  const r = applyParams(t, p, { cutZ: { '1.5': 1.2 } });
  assert.equal(r.changes.length, 9);
  assert.ok(r.text.includes('G1 F1500 X-15.0000 Y12.0000 Z1.2 S1000'));
});
const HEAD = 'G0 X0 Y0\nG38.2 Z-50 F300\nG10 L20 Z-2\nG0 Z3.8\nM3\nG4 P1\n';
test('torcu aynı satırda kapatan son kesim hareketi kesim sayılır', () => {
  const t = HEAD + 'G1 X5 Z1.5 F1000\nG1 X9 Z1.5 F900 M5\nG0 Z10\n';
  const p = interpret(t);
  const g = findParams(t, p).groups;
  assert.deepEqual(g.cutFeed.map((x) => [x.value, x.count]), [[900, 1], [1000, 1]]);
  const r = applyParams(t, p, { cutFeedPercent: 50, cutZ: { '1.5': 1.2 } });
  assert.equal(r.text, HEAD + 'G1 X5 Z1.2 F500\nG1 X9 Z1.2 F450 M5\nG0 Z10\n');
});
test('torcu aynı satırda açan ilk kesim hareketi de kesim sayılır', () => {
  const t = 'G0 X0 Y0\nG38.2 Z-50 F300\nG10 L20 Z-2\nG0 Z3.8\nG4 P1\nM3 G1 X5 F1000\nG1 X9 F1000\nM5\n';
  assert.deepEqual(findParams(t, interpret(t)).groups.cutFeed.map((x) => [x.value, x.count]), [[1000, 2]]);
});
test('açık düzenleme cutFeedPercent üstüne geçer', () => {
  const t = HEAD + 'G1 X5 F1000\nG1 X9 F2000\nM5\n';
  const r = applyParams(t, interpret(t), { cutFeedPercent: 50, cutFeed: { '1000': 777 } });
  assert.equal(r.text, HEAD + 'G1 X5 F777\nG1 X9 F1000\nM5\n');
});
test('kuyruk satırları (contour:null) cutZ/cutFeed içine girmez', () => {
  const t = read('delik-testi.gcode'); const p = interpret(t);
  const tail = p.lines.filter((l) => l.contour === null && l.motion);
  assert.ok(tail.length > 0);
  const g = findParams(t, p).groups;
  const cutLines = new Set([...g.cutZ, ...g.cutFeed].flatMap((x) => x.refs.map((r) => r.line)));
  for (const l of tail) assert.equal(cutLines.has(l.index), false);
  const r = applyParams(t, p, { cutFeedPercent: 50 });
  assert.ok(r.text.includes('\nG3 X-12.0843 Y14.2940 I0.0000 J3.0000\n'));
});
