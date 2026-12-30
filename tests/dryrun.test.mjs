import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret } from '../www/js/gcode/interp.js';
import { dryRunText } from '../www/js/gcode/dryrun.js';
import { buildNest } from '../www/js/gcode/nest.js';
import { needsConfirm } from '../www/js/macros/macros.js';

const dry = (t) => dryRunText(t);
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

const same = (a, b) => assert.deepEqual(
  motionLines(a).map((l) => [l.motion, l.to, l.feed]),
  motionLines(b).map((l) => [l.motion, l.to, l.feed]));

test('yalnız torç açma ve S çıkar; prob, Z sıfırı, bekleme, yükseklikler ve giriş yolu aynen kalır', () => {
  const out = dry(SAMPLE);
  const lines = out.trimEnd().split('\n');
  assert.match(lines[0], /^M3 S0 /);
  assert.equal(needsConfirm(out), false);
  assert.doesNotMatch(out.replace(/;.*$/gm, '').split('\n').slice(1).join('\n'), /S\s*\d/); // baştaki 'M3 S0' dışında S yok
  for (const keep of ['G38.2 Z-50 F60', 'G10 L20 P1 Z-2.0', 'G0 Z3.8', 'G4 P1', 'G91', 'G1 Y20', 'M5']) assert.ok(lines.includes(keep), keep);
  assert.ok(lines.includes('G3 F2500 X13 Y7 I3 J0 Z1.5'));
  assert.ok(lines.includes('G1 X30 Y7 Z1.5'));
  // satır sayısı korunur: başa eklenen M5 dışında her satır yerinde
  assert.equal(lines.length, SAMPLE.split('\n').length + 1);
  same(interpret(SAMPLE), interpret(out));
});

test('yazım çeşitleri: M03, m4, "M 3", yorumlu satır; yorumdaki M3 / S dokunulmaz', () => {
  const out = dry(['G0 X1 Y1 ; S1000 ve M3 yorumda', 'M03 S1000 ; Tool On', 'm4', 'M 3', 'G1 X5 F100 M3 S500', '(M3) G1 X6', 'M30'].join('\n'));
  const lines = out.trimEnd().split('\n');
  assert.equal(lines[1], 'G0 X1 Y1 ; S1000 ve M3 yorumda');
  assert.match(lines[2], /^; \(kuru kesim: torc komutu cikarildi\) Tool On$/);
  assert.match(lines[3], /^;/);
  assert.match(lines[4], /^;/);
  assert.equal(lines[5], 'G1 X5 F100');
  assert.equal(lines[7], 'M30'); // M30 torç değil
  assert.equal(needsConfirm(out), false);
});

test('isofix dosyası (4 kopya): yol, Z ve hızlar aynı; torç yok; prob sayısı aynı', () => {
  const text = readFileSync(new URL('./fixtures/isofix.gcode', import.meta.url), 'utf8');
  const out = dry(text);
  assert.equal(needsConfirm(out), false);
  assert.equal(needsConfirm(text), true);
  same(interpret(text), interpret(out));
  const probes = (t) => (t.match(/^\s*G38\.2/gm) ?? []).length;
  assert.ok(probes(text) > 0);
  assert.equal(probes(out), probes(text));
});
