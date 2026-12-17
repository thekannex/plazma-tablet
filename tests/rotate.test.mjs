import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret } from '../www/js/gcode/interp.js';
import { rotateJob } from '../www/js/gcode/rotate.js';

const read = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');
const near = (a, b, e = 1e-3) => Math.abs(a - b) < e;
const rot = (t, d) => rotateJob(t, interpret(t), d);

test('deg 0: metin aynen (aynı dizge)', () => {
  const t = 'G90\r\nG0 X10 Y0\r\n';
  assert.equal(rot(t, 0), t);
});

test('90 derece: G0 X10 Y0 -> X0 Y10, açıklama ve EOL korunur', () => {
  const t = 'G90\r\nG0 X10 Y0 ( not )\r\nM30';
  assert.equal(rot(t, 90), 'G90\r\nG0 X0 Y10 ( not )\r\nM30');
});

test('yalnız X yazan satır: iki eksen de yazılır', () => {
  const t = 'G90\nG0 X0 Y5\nG1 X20 F500\n';
  const out = rot(t, 30);
  const p = interpret(out);
  const l = p.lines[2];
  assert.ok(l.words.some((w) => w.letter === 'X') && l.words.some((w) => w.letter === 'Y'));
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
  assert.ok(near(l.to[0], 20 * c - 5 * s));
  assert.ok(near(l.to[1], 20 * s + 5 * c));
  assert.ok(out.includes('F500'));
});

test('yay: I/J döner, merkez = döndürülmüş merkez, yarıçap korunur', () => {
  const t = 'G90\nG0 X10 Y0\nG3 X0 Y10 I-10 J0\n';
  const deg = 37;
  const out = rot(t, deg);
  const p = interpret(out);
  const a = p.lines[2].arc;
  assert.ok(near(a.cx, 0) && near(a.cy, 0));
  const t2 = 'G90\nG0 X30 Y10\nG2 X40 Y20 I0 J10\n';
  const p2 = interpret(rot(t2, deg));
  const r = deg * Math.PI / 180;
  const cx = 30 * Math.cos(r) - 20 * Math.sin(r);
  const cy = 30 * Math.sin(r) + 20 * Math.cos(r);
  assert.ok(near(p2.lines[2].arc.cx, cx) && near(p2.lines[2].arc.cy, cy));
  assert.ok(p2.lines[2].arc.cw);
  const l = p2.lines[2];
  assert.ok(near(Math.hypot(l.to[0] - cx, l.to[1] - cy), 10));
});

test('0,8 derece: uc-sekil.nc döner; interpret geçer; mesafeler korunur', () => {
  const t = read('uc-sekil.nc');
  const p = interpret(t);
  const out = rotateJob(t, p, 0.8);
  const q = interpret(out);
  assert.equal(q.contours.length, p.contours.length);
  assert.equal(q.lines.length, p.lines.length);
  p.lines.forEach((l, i) => {
    const m = q.lines[i];
    if (l.motion && l.to[0] !== null) {
      assert.ok(near(Math.hypot(l.to[0], l.to[1]), Math.hypot(m.to[0], m.to[1])), 'satır ' + (i + 1));
    }
    if (l.arc) assert.ok(near(Math.hypot(l.arc.cx - l.to[0], l.arc.cy - l.to[1]),
      Math.hypot(m.arc.cx - m.to[0], m.arc.cy - m.to[1])));
  });
});

test('konumu bilinmeyen hareket hata verir', () => {
  assert.throws(() => rot('G91 G0 X5\n', 10), /Satır 1: konumu bilinmeyen hareket döndürülemez/);
});

test('G10 L20 satırı döndürülmez; Z-only ve G38 Z-only satırlar aynen', () => {
  const t = 'G90\nG0 X10 Y0\nG10 L20 P1 X0 Y0\nG38.2 Z-15 F250\nG0 Z5\n';
  const out = rot(t, 90).split('\n');
  assert.equal(out[1], 'G0 X0 Y10');
  assert.equal(out[2], 'G10 L20 P1 X0 Y0');
  assert.equal(out[3], 'G38.2 Z-15 F250');
  assert.equal(out[4], 'G0 Z5');
});

test('XY içeren prob satırı döner', () => {
  const t = 'G90\nG0 X0 Y0\nG38.2 X10 Y0 F100\n';
  assert.equal(rot(t, 90).split('\n')[2], 'G38.2 X0 Y10 F100');
});

test('göreli (G91) satır: konum biliniyorsa fark vektörü döner', () => {
  const t = 'G90\nG0 X0 Y0\nG91\nG1 X10\n';
  assert.equal(rot(t, 90).split('\n')[3], 'G1 X0 Y10');
});

test('geçersiz açı (NaN / Infinity / sayı değil) hata verir; 0 metni aynen döndürür', () => {
  const t = 'G90\nG0 X10 Y0\n';
  const p = interpret(t);
  for (const bad of [NaN, Infinity, -Infinity, 'x', undefined]) {
    assert.throws(() => rotateJob(t, p, bad), /Geçersiz sac açısı/);
  }
  assert.equal(rotateJob(t, p, 0), t);
});
