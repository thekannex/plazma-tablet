import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret } from '../www/js/gcode/interp.js';
import { dryRunText } from '../www/js/gcode/dryrun.js';
import { buildNest } from '../www/js/gcode/nest.js';

const dry = (t, z = 10) => dryRunText(t, interpret(t), z);
const motionLines = (prog) => prog.lines.filter((l) => l.motion);

const SAMPLE = [
  'G21', 'G54', 'G90',
  'G0 Z10',
  'G0 X10 Y10',
  'G91', 'G38.2 Z-50 F60', 'G90',
  'G10 L20 P1 Z-2.0',
  'G0 Z3.8',
  'M3S1000',
  'G4 P1',
  'G3 F2500 X13 Y7 I3 J0 Z1.5 S1000',
  'G1 X30 Y7 Z1.5 S1000',
  'G1 Y20',
  'M3 S0',
  'G0 Z10',
  'G0 X50 Y50',
  'M5',
].join('\n');

test('torç, prob, bekleme ve Z sıfırı satırları çıkar; Z hep güvenli yükseklik', () => {
  const out = dry(SAMPLE);
  assert.doesNotMatch(out, /M3|M4|M5|G38|G4\b|G10|S1000/);
  const p = interpret(out);
  assert.equal(p.lines.some((l) => l.torch), false, 'torç hiç açılmaz');
  const zs = new Set(p.lines.filter((l) => l.to[2] !== null).map((l) => l.to[2]));
  assert.deepEqual([...zs], [10]);
  assert.match(out.split('\n')[0], /^G21/);
});

test('XY yolu ve hızlar dosyadakiyle aynı (gerçek hız)', () => {
  const src = interpret(SAMPLE);
  const out = interpret(dry(SAMPLE));
  const xy = (prog) => motionLines(prog).filter((l) => l.words.some((w) => w.letter === 'X' || w.letter === 'Y'))
    .map((l) => [l.motion, l.to[0], l.to[1], l.motion === 'G0' ? null : l.feed]);
  assert.deepEqual(xy(out), xy(src));
  // yay merkezi korunur
  const arc = motionLines(out).find((l) => l.arc);
  assert.deepEqual([arc.arc.cx, arc.arc.cy, arc.arc.cw], [13, 10, false]);
});

test('prob satırındaki F modal hızı sonraki kesimi etkiliyorsa aynen yazılır', () => {
  const t = 'G90\nG0 X0 Y0\nG38.2 Z-50 F60\nM3\nG1 X10\nM5\n';
  const out = interpret(dry(t));
  assert.equal(motionLines(out).find((l) => l.motion === 'G1').feed, 60);
});

test('G91 göreli XY hareketleri mutlak konuma çevrilir', () => {
  const t = 'G90\nG0 X5 Y5\nG91\nG1 X10 F1000\nG1 Y-2\nG90\n';
  const out = interpret(dry(t));
  assert.deepEqual(motionLines(out).filter((l) => l.motion === 'G1').map((l) => l.to.slice(0, 2)), [[15, 5], [15, 3]]);
});

test('XY sıfırı değiştiren G10 L20 reddedilir', () => {
  assert.throws(() => dry('G90\nG10 L20 P1 X0 Y0\nG1 X5 F100\n'), /sıfır/);
});

test('konumu bilinmeyen hareket reddedilir', () => {
  assert.throws(() => dry('G91\nG1 X5 F100\n'), /konumu bilinmeyen/);
});

test('isofix dosyası (4 kopya) torçsuz, Z10 sabit ve aynı kontür yolu', () => {
  const text = readFileSync(new URL('./fixtures/isofix.gcode', import.meta.url), 'utf8');
  const prog = interpret(text);
  const nest = buildNest(text, prog, { count: 4, gap: 10, margin: 10, sheetW: 1500, sheetH: 3000, corner: 'fr', orient: 0, safeZ: 10 });
  const src = interpret(nest.text);
  const out = interpret(dry(nest.text));
  assert.equal(out.lines.some((l) => l.torch), false);
  const xyEnd = (p) => motionLines(p).filter((l) => l.motion !== 'G0' && l.words.some((w) => w.letter === 'X' || w.letter === 'Y')).map((l) => [l.to[0], l.to[1], l.feed]);
  assert.deepEqual(xyEnd(out), xyEnd(src));
  assert.ok(motionLines(out).every((l) => l.to[2] === 10));
});
