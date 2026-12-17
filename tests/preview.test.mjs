import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fitTransform, pathData, overflowEdges } from '../www/js/ui/preview.js';
import { interpret } from '../www/js/gcode/interp.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('fitTransform: alan sığar, en-boy korunur, sol alt köşe', () => {
  const t = fitTransform({ min: [-100, 0], max: [0, 50] }, 400, 200);
  // 352×152 kullanılabilir alan → ölçek yüksekliğe göre: 152/50
  assert.ok(near(t.scale, 3.04));
  const [lx, by] = t.toScreen([-100, 0]);
  const [rx, ty] = t.toScreen([0, 50]);
  // sol alt köşe: solda ve altta (Y yukarı → ekranda büyük y)
  assert.ok(near(by, 200 - 24), 'alt kenar dolgu kadar içeride');
  assert.ok(near(ty, 24), 'üst kenar dolgu kadar içeride');
  assert.ok(lx < rx && by > ty);
  assert.ok(near(lx, 48) && near(rx, 352), 'yatayda ortalanır');
  // eşit ölçek: ekrandaki oran 100:50
  assert.ok(near((rx - lx) / (by - ty), 2));
  // ox/oy tanımı: sx = ox + x·scale, sy = oy − y·scale
  assert.ok(near(t.ox + -100 * t.scale, lx));
  assert.ok(near(t.oy - 0 * t.scale, by));
});

test('fitTransform: tek nokta ve boş sınırda sonlu ölçek, nokta ortada', () => {
  const t = fitTransform({ min: [5, 5], max: [5, 5] }, 300, 100);
  assert.ok(Number.isFinite(t.scale) && t.scale > 0);
  const [x, y] = t.toScreen([5, 5]);
  assert.ok(near(x, 150) && near(y, 50));
  const n = fitTransform(null, 300, 100);
  assert.ok(Number.isFinite(n.scale) && n.scale > 0);
});

test('fitTransform: dolgu alandan büyükse çökmez', () => {
  const t = fitTransform({ min: [0, 0], max: [10, 10] }, 20, 20, 24);
  assert.ok(Number.isFinite(t.scale) && t.scale > 0);
});

test('pathData: delik testi — 3 delme noktası, kesim ve boşta hareket ayrı', () => {
  const text = readFileSync(new URL('./fixtures/delik-testi.gcode', import.meta.url), 'utf8');
  const program = interpret(text);
  const d = pathData(program);
  assert.equal(d.pierces.length, 3);
  assert.deepEqual(d.pierces.map((p) => p[0]).sort((a, b) => a - b), [-75, -45, -15]);
  assert.ok(d.cut.length > 0 && d.cut.length % 4 === 0, 'kesim: x1,y1,x2,y2 dörtlüleri');
  assert.ok(d.rapid.length > 0 && d.rapid.length % 4 === 0);
  // tam tur yaylar parçalara bölünür: kesim noktaları delik çemberi üzerinde (r = 3)
  const b = program.bounds;
  for (let i = 0; i < d.cut.length; i += 2) {
    assert.ok(d.cut[i] >= b.min[0] - 1e-6 && d.cut[i] <= b.max[0] + 1e-6);
    assert.ok(d.cut[i + 1] >= b.min[1] - 1e-6 && d.cut[i + 1] <= b.max[1] + 1e-6);
  }
  // aynı program için önbellekten aynı nesne
  assert.equal(pathData(program), d);
});

test('pathData: konumu bilinmeyen (null) uçlu satırlar atlanır', () => {
  const program = interpret('G91\nG0 X10 Y10\nG90\nG0 X0 Y0\nM3 S1000\nG1 X5 Y0 F900\nM5\n');
  const d = pathData(program);
  assert.ok(d.cut.every(Number.isFinite));
  assert.ok(d.rapid.every(Number.isFinite));
  assert.equal(d.cut.length, 4);
});

test('overflowEdges: taşan kenarlar sınır kutusunun hangi kenarı', () => {
  const bounds = { min: [-100, 0], max: [0, 50] };
  assert.deepEqual(overflowEdges(bounds, []), []);
  const e = overflowEdges(bounds, [{ axis: 'x', side: 'min', by: 3 }, { axis: 'y', side: 'max', by: 1 }]);
  assert.deepEqual(e, [[-100, 0, -100, 50], [-100, 50, 0, 50]]);
});
