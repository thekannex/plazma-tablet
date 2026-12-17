import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret, splitLines, words } from '../www/js/gcode/interp.js';

const read = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');

test('delik testi: 3 kontür, roller bulunur', () => {
  const p = interpret(read('delik-testi.gcode'));
  assert.equal(p.contours.length, 3);
  const c = p.contours[0];
  assert.match(p.lines[c.probeLine].raw, /G38\.2/);
  assert.match(p.lines[c.offsetLine].raw, /G10 L20 P1 Z-2\.3/);
  assert.match(p.lines[c.pierceZLine].raw, /G0 Z3\.8/);
  assert.match(p.lines[c.delayLine].raw, /G4 P1\.5/);
  assert.equal(p.lines[c.firstCutLine].torch, true);
  assert.deepEqual(c.startXY, [-15, 15]);
});

test('delik testi: prepStart, prelude, kontür atamaları', () => {
  const p = interpret(read('delik-testi.gcode'));
  const c0 = p.contours[0];
  assert.match(p.lines[c0.prepStart].raw, /^G0 Z10/);
  assert.ok(p.prelude.length > 0);
  assert.ok(p.prelude.every((i) => i < c0.prepStart));
  assert.equal(p.prelude.includes(c0.prepStart), false);
  assert.ok(p.contours[1].prepStart > c0.torchOffLine);
  assert.equal(p.lines[c0.torchOnLine].contour, 0);
  assert.equal(p.lines[c0.torchOffLine].contour, 0);
  assert.equal(p.lines[c0.prepStart].contour, 0);
  assert.equal(p.lines[0].contour, null);
  assert.equal(c0.relativeCut, false);
  assert.equal(p.lines[c0.torchOffLine].torch, false);
});

test('Z bilinmezliği: G38.2 sonrası null, G10 L20 ile değer', () => {
  const p = interpret(read('delik-testi.gcode'));
  const c = p.contours[0];
  assert.equal(p.lines[c.probeLine].to[2], null);
  assert.equal(p.lines[c.offsetLine].to[2], -2.3);
  assert.equal(p.lines[c.pierceZLine].to[2], 3.8);
});

test('el yazısı dosya: (yorum), G10 L20 P olmadan, ayrı Z dalışı', () => {
  const p = interpret(read('uc-sekil.nc'));
  assert.equal(p.contours.length, 3);
  assert.match(p.lines[p.contours[0].offsetLine].raw, /G10 L20 Z-1\.3/);
  assert.match(p.lines[p.contours[0].firstCutLine].raw, /G1 Z1\.5 F500/);
  assert.deepEqual(p.contours[1].startXY, [65, 15]);
});

test('yay sınırı uç noktaları içerir', () => {
  const p = interpret('G90\nG0 X10 Y0\nM3\nG2 X-10 Y0 I-10 J0\nM5\n');
  assert.deepEqual(p.bounds, { min: [-10, -10], max: [10, 0] });
});

test('küçük harf, CRLF, boşluksuz', () => {
  const t = 'g90\r\ng0x5y5\r\nm3s1000\r\ng1x10y5f2500\r\nm5\r\n';
  const p = interpret(t);
  assert.equal(p.contours.length, 1);
  assert.equal(p.lines[3].feed, 2500);
  const { lines, eol } = splitLines(t);
  assert.equal(lines.map((l, i) => l + eol[i]).join(''), t);
});

test('splitLines karışık satır sonları ve sonsuz satır', () => {
  const t = 'a\nb\r\nc';
  const { lines, eol } = splitLines(t);
  assert.deepEqual(lines, ['a', 'b', 'c']);
  assert.deepEqual(eol, ['\n', '\r\n', '']);
});

test('words: yorumlar atlanır, konumlar doğru', () => {
  const w = words('g1x10.5 Y-3 (x99) f2500 ; z5');
  assert.deepEqual(w.map((x) => [x.letter, x.value]), [['G', 1], ['X', 10.5], ['Y', -3], ['F', 2500]]);
  assert.equal('g1x10.5 Y-3 (x99) f2500 ; z5'.slice(w[1].start, w[1].end), '10.5');
});

test('G20 reddedilir', () => assert.throws(() => interpret('G20\nG0 X1'), /İnç/));

test('kontür içinde G91 relativeCut işaretler', () => {
  const p = interpret('G90\nG0 X0 Y0\nM3\nG91\nG1 X5 F1000\nG90\nM5\n');
  assert.equal(p.contours[0].relativeCut, true);
});

test('R biçimli yay anlaşılır hata verir', () => {
  assert.throws(() => interpret('G90\nG0 X0 Y0\nM3\nG2 X5 Y5 R5\nM5\n'), /R/);
});

test('M3 S0 torcu kapatır, sonraki satırlar kontürsüz değil hazırlık', () => {
  const p = interpret('G90\nG0 X0 Y0\nM3 S800\nG1 X5 F900\nM3 S0\nG0 X9\n');
  assert.equal(p.contours.length, 1);
  assert.equal(p.contours[0].torchOffLine, 4);
  assert.equal(p.lines[5].contour, null);
});

test('delik testi: torç kapalı kuyruk sonraki kontürün hazırlığına girmez', () => {
  const p = interpret(read('delik-testi.gcode'));
  const c0 = p.contours[0], c1 = p.contours[1];
  assert.ok(p.lines[c1.prepStart].raw.startsWith('G0 Z10'));
  assert.ok(c1.prepStart > c0.torchOffLine + 1);
  const tail = p.lines.find((l, i) => i > c0.torchOffLine && l.raw.startsWith('G3 X-12.0843'));
  assert.equal(tail.contour, null);
  assert.equal(p.lines[c1.prepStart].contour, 1);
});

// ---- Son düzeltme dalgası ----

test('makine koordinatı / sıfır değiştiren komutlar reddedilir (G53, G92, G28, G30, G10 L≠20)', () => {
  const pre = 'G21\nG90\n';
  for (const l of ['G53 G0 Z-5', 'G92 X0 Y0', 'G92.1', 'G92.2', 'G92.3', 'G28', 'G28.1', 'G30', 'G30.1',
    'G10 L2 P1 X0 Y0', 'G10 P1 X0', 'G10 L1 P1 Z0']) {
    assert.throws(() => interpret(pre + l + '\nG0 X1 Y1\n'), /Satır 3: .*desteklenmiyor/, l);
  }
  for (const l of ['G10 L20 P1 Z-1.3', 'G10 L20 X0 Y0']) {
    assert.doesNotThrow(() => interpret(pre + l + '\nG0 X1 Y1\n'), l);
  }
});

test('yalnız I/J ile yazılmış tam daire (X/Y yok) reddedilir', () => {
  const t = 'G21\nG90\nG0 X10 Y0\nM3 S1000\nG2 I-10 J0 F3000\nM5\n';
  assert.throws(() => interpret(t), /Satır 5: .*tam daire/);
  const t2 = 'G21\nG90\nG0 X10 Y0\nM3 S1000\nG2 X10 Y0 I-10 J0 F3000\nM5\n';
  assert.doesNotThrow(() => interpret(t2));
});

test('xyUnknown: konumu bilinmeyen XY hareketi işaretlenir', () => {
  assert.equal(interpret('G21\nG91\nG0 X10 Y10\nG1 X5 F1000\n').xyUnknown, true);
  assert.equal(interpret('G21\nG90\nG0 Z10\nG0 X1 Y1\nG91\nG1 X5 F1000\n').xyUnknown, false);
  assert.equal(interpret('G21\nG90\nG0 Z10\n').xyUnknown, false, 'yalnız Z hareketi');
});

test('kontür: hazırlıktan bitişe göreli XY hareketi ya da başta göreli kip → relativeXY', () => {
  const rel = 'G21\nG91\nG0 X10 Y10\nG38.2 Z-15 F250\nG10 L20 P1 Z-1.3\nG0 Z3.8\nM3 S1000\nG4 P0.5\nG1 X20 F2000\nM5\nG0 Z5\nG0 X50\nG38.2 Z-15 F250\nG10 L20 P1 Z-1.3\nG0 Z3.8\nM3 S1000\nG4 P0.5\nG1 X20 F2000\nM5\n';
  assert.deepEqual(interpret(rel).contours.map((c) => c.relativeXY), [true, true]);
  const rapid = 'G21\nG90\nG0 Z10\nG0 X0 Y0\nG91\nG38.2 Z-15 F250\nG90\nG10 L20 P1 Z-1.3\nG0 Z3.8\nM3 S1000\nG4 P0.5\nG1 X10 Y0 F2000\nM5\nG0 Z10\nG91 G0 X50\nG90\nG91\nG38.2 Z-15 F250\nG90\nG10 L20 P1 Z-1.3\nG0 Z3.8\nM3 S1000\nG4 P0.5\nG1 X70 Y0 F2000\nM5\n';
  assert.deepEqual(interpret(rapid).contours.map((c) => c.relativeXY), [false, true]);
  const holes = interpret(read('delik-testi.gcode'));
  assert.ok(holes.contours.every((c) => c.relativeXY === false), 'göreli prob (yalnız Z) engellemez');
  // kontür başında göreli kip açık, ilk hareket yalnız Z: devamda mutlak olur → engellenir
  const zrel = 'G21\nG90\nG0 X0 Y0\nM3\nG1 X5 F1000\nM5\nG91\nG0 Z-5\nG90\nG0 X10 Y0\nM3\nG1 X20 F1000\nM5\n';
  assert.deepEqual(interpret(zrel).contours.map((c) => c.relativeXY), [false, true]);
});
