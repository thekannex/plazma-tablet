import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpret } from '../www/js/gcode/interp.js';
import { buildNest, layoutCells } from '../www/js/gcode/nest.js';
import { partShape, cutSegments, shapeDistance, solveLayout } from '../www/js/gcode/packing.js';
import { buildJob } from '../www/js/job/pipeline.js';

const file = (body) => `G21 G90\nG0 Z10\n${body}\nM5\nG0 Z10\nM30\n`;
// dik üçgen: dik kenarlar 100 (X) ve 80 (Y)
const TRI = file('G0 X0 Y0\nM3 S1000\nG1 X100 Y0 F2000\nG1 X0 Y80\nG1 X0 Y0');
// daire: çap 100, merkez (50, 50); içinde 20 mm delik
const CIRCLE = file('G0 X50 Y40\nM3 S1000\nG2 X50 Y40 I0 J10 F1500\nM5\nG0 Z10\nG0 X50 Y0\nM3 S1000\nG2 X50 Y0 I0 J50 F1500');
const SHEET = { gap: 10, margin: 10, sheetW: 1000, sheetH: 1000, orient: 0 };

// Dizilmiş işte farklı kopyaların kesim yolları arası en kısa uzaklık
function minCopyDistance(text, perCopy) {
  const p = interpret(text);
  const byC = cutSegments(p);
  const copies = [];
  for (const [ci, segs] of byC) {
    const k = Math.floor(ci / perCopy);
    (copies[k] ??= []).push(...segs);
  }
  const shapes = copies.map((segs) => ({ segs, loops: [], box: null }));
  let min = Infinity;
  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) min = Math.min(min, shapeDistance(shapes[i], shapes[j], 0, 0, 50));
  }
  return min;
}

const cap = (text, layout, extra = {}) => layoutCells(interpret(text), { ...SHEET, corner: 'fl', layout, ...extra }).length;

test('partShape: deliği dış şekle katmaz', () => {
  const s = partShape(interpret(CIRCLE));
  assert.equal(s.loops.length, 1);
  assert.ok(Math.abs(s.box.minX - 0) < 0.01 && Math.abs(s.box.maxX - 100) < 0.01);
});

test('ters çevirmeli: üçgende ızgaradan çok daha fazla parça sığar', () => {
  const grid = cap(TRI, 'grid');
  const flip = cap(TRI, 'flip');
  assert.ok(flip >= grid * 1.5, `ızgara ${grid}, ters çevirmeli ${flip}`);
  // parça başına düşen alan: ızgarada (100+10)×(80+10); ters çevirmelide eğik kenarlar birbirine oturur
  const L = solveLayout(partShape(interpret(TRI)), 'flip', 10);
  assert.ok(L.perPart <= (110 * 90) / 1.7, 'parça başına ' + L.perPart);
});

test('kaydırmalı: dairede sıra aralığı petek düzenine iner ve daha çok sığar', () => {
  const s = partShape(interpret(CIRCLE));
  const L = solveLayout(s, 'stagger', 10);
  assert.ok(Math.abs(L.P - 110) < 0.5, 'sütun aralığı ' + L.P);
  assert.ok(Math.abs(L.Q - Math.sqrt(110 * 110 - 55 * 55)) < 0.6, 'sıra aralığı ' + L.Q);
  assert.ok(cap(CIRCLE, 'stagger') > cap(CIRCLE, 'grid'));
});

for (const corner of ['fl', 'fr', 'rl', 'rr']) {
  for (const [name, text, layout, per] of [['üçgen', TRI, 'flip', 1], ['daire', CIRCLE, 'stagger', 2]]) {
    test(`${name} ${layout} ${corner}: kopyalar arası en az boşluk kadar, hepsi sacın içinde`, () => {
      const p = interpret(text);
      const all = layoutCells(p, { ...SHEET, sheetW: 500, sheetH: 400, corner, layout });
      const n = Math.min(all.length, 12);
      const out = buildNest(text, p, { ...SHEET, sheetW: 500, sheetH: 400, corner, layout, count: n, safeZ: 10 });
      const d = minCopyDistance(out.text, per);
      assert.ok(d >= 10 - 0.01, 'en kısa uzaklık ' + d);
      const b = interpret(out.text).bounds;
      const sx = corner[1] === 'l' ? 1 : -1;
      const sy = corner[0] === 'f' ? 1 : -1;
      const [x0, x1] = sx === 1 ? [10, 490] : [-490, -10];
      const [y0, y1] = sy === 1 ? [10, 390] : [-390, -10];
      assert.ok(b.min[0] >= x0 - 0.01 && b.max[0] <= x1 + 0.01, `X ${b.min[0]}..${b.max[0]}`);
      assert.ok(b.min[1] >= y0 - 0.01 && b.max[1] <= y1 + 0.01, `Y ${b.min[1]}..${b.max[1]}`);
    });
  }
}

test('ters çevirmeli: ilk parça köşede düz, ikincisi 180° çevrik; yay yönü korunur', () => {
  const p = interpret(CIRCLE);
  const cells = layoutCells(p, { ...SHEET, corner: 'fl', layout: 'flip' });
  assert.equal(cells[0].rot, 0);
  assert.equal(cells[1].rot, 180);
  const out = buildNest(CIRCLE, p, { ...SHEET, corner: 'fl', layout: 'flip', count: 2, safeZ: 10 }).text;
  assert.equal((out.match(/G2 /g) || []).length, 4); // çevirmek G2'yi G3 yapmaz
  assert.match(out, /I0 J-50/); // çevrik kopyada merkez ters yönde
});

test('yön 90° ile ters çevirmeli: 90 ve 270 derece kopyalar', () => {
  const cells = layoutCells(interpret(TRI), { ...SHEET, corner: 'fl', layout: 'flip', orient: 90 });
  assert.deepEqual([...new Set(cells.map((c) => c.rot))].sort(), [270, 90]);
});

test('iş hattı: düzen seçimi sığma sınırına yansır', () => {
  const nest = { ...SHEET, sheetW: 400, sheetH: 200, corner: 'fl', count: 2 };
  const g = buildJob({ text: TRI, nest: { ...nest, layout: 'grid' } });
  const f = buildJob({ text: TRI, nest: { ...nest, layout: 'flip' } });
  assert.equal(g.error, null);
  assert.ok(f.max > g.max, `ızgara ${g.max}, ters ${f.max}`);
  const over = buildJob({ text: TRI, nest: { ...nest, layout: 'grid', count: f.max } });
  assert.match(over.error, /en çok/);
  const ok = buildJob({ text: TRI, nest: { ...nest, layout: 'flip', count: f.max } });
  assert.equal(ok.error, null);
  assert.equal(ok.program.contours.length, f.max);
});
