import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret } from '../www/js/gcode/interp.js';
import { buildJob } from '../www/js/job/pipeline.js';
import { pathData, sheetPolygon } from '../www/js/ui/preview.js';
import { sheetFrame, copyLabels, angleText, fitInfo } from '../www/js/ui/tab-nest.js';

const text = readFileSync(new URL('./fixtures/uc-sekil.nc', import.meta.url), 'utf8');
const nestOf = (o = {}) => ({ count: 1, gap: 10, margin: 10, sheetW: 1500, sheetH: 3000, corner: 'fl', orient: 0, ...o });
const near = (a, b) => Math.abs(a - b) < 1e-6;

test('sheetFrame: dört köşede dikdörtgen sıfırdan köşenin yönüne uzanır', () => {
  const n = nestOf();
  assert.deepEqual(sheetFrame(n, 0), { min: [0, 0], max: [1500, 3000], deg: 0 });
  assert.deepEqual(sheetFrame({ ...n, corner: 'fr' }, 0.8), { min: [-1500, 0], max: [0, 3000], deg: 0.8 });
  assert.deepEqual(sheetFrame({ ...n, corner: 'rl' }), { min: [0, -3000], max: [1500, 0], deg: 0 });
  assert.deepEqual(sheetFrame({ ...n, corner: 'rr' }), { min: [-1500, -3000], max: [0, 0], deg: 0 });
});

test('sheetPolygon: 0° aynen, 90° saat yönünün tersi (0,0) etrafında', () => {
  const r = { min: [0, 0], max: [100, 50], deg: 0 };
  assert.deepEqual(sheetPolygon(r), [[0, 0], [100, 0], [100, 50], [0, 50]]);
  const q = sheetPolygon({ ...r, deg: 90 });
  const want = [[0, 0], [0, 100], [-50, 100], [-50, 0]];
  q.forEach((p, i) => { assert.ok(near(p[0], want[i][0]) && near(p[1], want[i][1]), 'köşe ' + i); });
  // (0,0) köşesi hareket etmez
  const s = sheetPolygon({ min: [0, 0], max: [10, 10], deg: 0.8 });
  assert.ok(near(s[0][0], 0) && near(s[0][1], 0));
});

test('angleText: ölçülmedi / uygulanıyor / yeniden ölçülmeli, Türkçe ondalık virgül', () => {
  assert.equal(angleText({ state: 'none', deg: 0 }), 'Sac açısı: ölçülmedi');
  assert.equal(angleText(null), 'Sac açısı: ölçülmedi');
  assert.equal(angleText({ state: 'unknown', deg: 0.8 }), 'İş sıfırı okunuyor…');
  assert.equal(angleText({ state: 'ok', deg: 0.8 }), 'Sac açısı: 0,80° uygulanıyor');
  assert.equal(angleText({ state: 'ok', deg: -1.234 }), 'Sac açısı: -1,23° uygulanıyor');
  assert.equal(angleText({ state: 'stale', deg: 0.8 }), 'Sac açısı: yeniden ölçülmeli (eski değer 0,80°)');
});

test('copyLabels: adet 1 boş; adet N için her kopyanın ilk delme noktası', () => {
  assert.deepEqual(copyLabels(null), []);
  assert.deepEqual(copyLabels(buildJob({ text, nest: nestOf() })), []);
  const job = buildJob({ text, nest: nestOf({ count: 4 }) });
  const labels = copyLabels(job);
  assert.equal(labels.length, 4);
  assert.deepEqual(labels.map((l) => l.text), ['1', '2', '3', '4']);
  const per = job.program.contours.length / 4;
  const pierces = pathData(job.program).pierces;
  labels.forEach((l, k) => assert.deepEqual(l.xy, pierces[k * per]));
  // kopyalar birbirinden farklı yerde
  assert.equal(new Set(labels.map((l) => l.xy.join(','))).size, 4);
});

test('copyLabels: sığmayan iş için boş', () => {
  const job = buildJob({ text, nest: nestOf({ count: 5000 }) });
  assert.deepEqual(copyLabels(job), []);
});

test('copyLabels: sac açısı uygulanınca delme noktaları döndürülmüş işten gelir', () => {
  const a = copyLabels(buildJob({ text, nest: nestOf({ count: 2 }), deg: 0 }));
  const b = copyLabels(buildJob({ text, nest: nestOf({ count: 2 }), deg: 90 }));
  assert.ok(near(b[1].xy[0], -a[1].xy[1]) && near(b[1].xy[1], a[1].xy[0]));
});

test('fitInfo: en çok sığan adet ve öbür yön önerisi', () => {
  const program = interpret(text);
  const f1 = fitInfo(program, nestOf(), null);
  assert.ok(f1.max >= 1);
  // dar uzun sac: yön çevrilince daha çok sığmalı
  const wide = fitInfo(program, nestOf({ sheetW: 3000, sheetH: 200 }), null);
  const tall = fitInfo(program, nestOf({ sheetW: 3000, sheetH: 200, orient: 90 }), null);
  assert.ok(wide.other === null || wide.other.orient === 90);
  assert.ok(tall.other === null || tall.other.orient === 0);
  // adet >= 2'de iş sonucundaki max kullanılır
  const job = buildJob({ text, nest: nestOf({ count: 3 }) });
  assert.equal(fitInfo(program, nestOf({ count: 3 }), job).max, job.max);
  // öneri mevcut yönden gerçekten fazlasını sığdırır
  for (const s of [[400, 1000], [1000, 400], [250, 2000]]) {
    const r = fitInfo(program, nestOf({ sheetW: s[0], sheetH: s[1] }), null);
    if (r.other) assert.ok(r.other.max > r.max);
  }
});

test('fitInfo: kesim konturu yoksa null', () => {
  assert.equal(fitInfo(interpret('G21\nG90\nG0 X0 Y0\n'), nestOf(), null), null);
});

import { viewBounds } from '../www/js/ui/preview.js';
test('viewBounds: sac yoksa program sınırı; sac varsa birleşim', () => {
  const b = { min: [-300, 10], max: [-10, 90] };
  assert.equal(viewBounds(b, null), b);
  const u = viewBounds(b, sheetFrame(nestOf({ corner: 'fr' }), 0));
  assert.deepEqual(u, { min: [-1500, 0], max: [0, 3000] });
  // döndürülmüş sac: köşe (0,0) sabit, birleşim programı da kapsar
  const r = viewBounds(b, sheetFrame(nestOf(), 90));
  assert.ok(near(r.min[0], -3000) && near(r.max[0], 0) && near(r.min[1], 0) && near(r.max[1], 1500));
  assert.ok(r.min[0] <= b.min[0] && r.max[0] >= b.max[0]);
});

import { pickLabels } from '../www/js/ui/preview.js';
test('pickLabels: seyrek hepsi, sık olanda ilk + son + aralıklılar', () => {
  assert.deepEqual(pickLabels([]), []);
  assert.deepEqual(pickLabels([[0, 0]]), [0]);
  assert.deepEqual(pickLabels(Array.from({ length: 6 }, (_, i) => [i * 100, 0])), [0, 1, 2, 3, 4, 5]);
  const dense = Array.from({ length: 30 }, (_, i) => [i * 10, 0]);
  const idx = pickLabels(dense);
  assert.ok(idx.includes(0) && idx.includes(29));
  assert.ok(idx.length < 12);
  for (let a = 0; a < idx.length; a++) for (let b = a + 1; b < idx.length; b++) {
    assert.ok(Math.abs(dense[idx[a]][0] - dense[idx[b]][0]) >= 32);
  }
});

import { coolText, WAIT_CHOICES } from '../www/js/ui/tab-nest.js';

test('coolText: soğutmalı kesim açıklaması', () => {
  assert.deepEqual(WAIT_CHOICES, [0, 5, 10, 20, 30]);
  assert.equal(coolText({ count: 5, order: 'plain', waitSec: 0 }), 'Kopyalar yan yana sırayla kesilir, arada beklenmez.');
  assert.equal(coolText({ count: 5, order: 'skip', waitSec: 0 }),
    'Kopyalar birer atlanarak kesilir (çizimdeki numaralar kesim sırası).');
  assert.equal(coolText({ count: 5, order: 'skip', waitSec: 10 }),
    'Kopyalar birer atlanarak kesilir (çizimdeki numaralar kesim sırası); her kopyadan sonra 10 s beklenir (toplam 40 s).');
  assert.equal(coolText({ count: 21, order: 'plain', waitSec: 20 }),
    'Kopyalar yan yana sırayla kesilir; her kopyadan sonra 20 s beklenir (toplam 6 dk 40 s).');
  assert.equal(coolText({ count: 4, order: 'plain', waitSec: 30 }),
    'Kopyalar yan yana sırayla kesilir; her kopyadan sonra 30 s beklenir (toplam 1 dk 30 s).');
});

test('copyLabels: atlayarak sırada numaralar kesim sırasını gösterir', () => {
  const t = readFileSync(new URL('./fixtures/uc-sekil.nc', import.meta.url), 'utf8');
  const nest = { count: 5, gap: 10, margin: 10, sheetW: 1000, sheetH: 60, corner: 'fl', orient: 0 };
  const plain = copyLabels(buildJob({ text: t, nest, deg: 0 }));
  const skip = copyLabels(buildJob({ text: t, nest: { ...nest, order: 'skip' }, deg: 0 }));
  assert.deepEqual(skip.map((l) => l.text), ['1', '2', '3', '4', '5']);
  // 2 numara, düz sıradaki 3. kopyanın yerinde
  assert.deepEqual(skip[1].xy, plain[2].xy);
  assert.deepEqual(skip[3].xy, plain[1].xy);
});

test('fitInfo: her düzende kaç parça sığdığını verir; seçili düzenin sayısı max olur', () => {
  const tri = 'G21 G90\nG0 Z10\nG0 X0 Y0\nM3 S1000\nG1 X100 Y0 F2000\nG1 X0 Y80\nG1 X0 Y0\nM5\nG0 Z10\nM30\n';
  const program = interpret(tri);
  const f = fitInfo(program, nestOf({ sheetW: 1000, sheetH: 1000 }), null);
  assert.ok(f.layouts.flip > f.layouts.grid, JSON.stringify(f.layouts));
  assert.equal(f.max, f.layouts.grid);
  const g = fitInfo(program, nestOf({ sheetW: 1000, sheetH: 1000, layout: 'flip' }), null);
  assert.equal(g.max, f.layouts.flip);
});
