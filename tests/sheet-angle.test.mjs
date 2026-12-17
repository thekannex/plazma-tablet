import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureAngle, angleState, MIN_EDGE_MM, WARN_DEG } from '../www/js/job/sheet-angle.js';

const DEG = Math.atan2(10, 1000) * 180 / Math.PI; // ~0.573

test('sabitler', () => {
  assert.equal(MIN_EDGE_MM, 300);
  assert.equal(WARN_DEG, 5);
});

test('fl: +X kenarı saat yönünün tersine eğik -> pozitif', () => {
  const r = measureAngle({ corner: 'fl', p1: [100, 50], p2: [1100, 60] });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.deg - DEG) < 1e-9);
  assert.ok(Math.abs(r.deg - 0.573) < 0.001);
});

test('fr: -X yönü, p2 = p1 + (-1000, 10) -> negatif', () => {
  const r = measureAngle({ corner: 'fr', p1: [1700, 50], p2: [700, 60] });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.deg + DEG) < 1e-9);
});

test('rl: +X yönü, p2 = p1 + (1000, -10) -> negatif', () => {
  const r = measureAngle({ corner: 'rl', p1: [100, 3000], p2: [1100, 2990] });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.deg + DEG) < 1e-9);
});

test('rr: -X yönü, p2 = p1 + (-1000, -10) -> pozitif', () => {
  const r = measureAngle({ corner: 'rr', p1: [1700, 3000], p2: [700, 2990] });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.deg - DEG) < 1e-9);
});

test('tam hizalı kenar 0 derece', () => {
  assert.equal(measureAngle({ corner: 'fl', p1: [0, 0], p2: [500, 0] }).deg, 0);
  assert.equal(measureAngle({ corner: 'fr', p1: [0, 0], p2: [-500, 0] }).deg, 0);
});

test('uzaklık 300 altı reddedilir; tam 300 kabul', () => {
  const r = measureAngle({ corner: 'fl', p1: [0, 0], p2: [200, 0] });
  assert.deepEqual(r, { ok: false, reason: 'Kenar noktası köşeye en az 300 mm uzak olmalı' });
  assert.equal(measureAngle({ corner: 'fl', p1: [0, 0], p2: [300, 0] }).ok, true);
});

test('geçersiz girdi', () => {
  assert.equal(measureAngle({ corner: 'fl', p1: [NaN, 0], p2: [500, 0] }).ok, false);
  assert.equal(measureAngle({ corner: 'fl', p1: [0, 0], p2: [Infinity, 0] }).ok, false);
  assert.equal(measureAngle({ corner: 'fl', p1: [0, 0] }).ok, false);
  assert.equal(measureAngle({ corner: 'xx', p1: [0, 0], p2: [500, 0] }).ok, false);
  assert.equal(typeof measureAngle({ corner: 'fl', p1: [NaN, 0], p2: [1, 1] }).reason, 'string');
});

test('ters yön: aralık (-180, 180]', () => {
  const r = measureAngle({ corner: 'fl', p1: [1000, 0], p2: [0, 0] });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.deg - 180) < 1e-9);
});

test('angleState: none / ok / stale', () => {
  assert.deepEqual(angleState(null, [0, 0, 0]), { state: 'none', deg: 0 });
  assert.deepEqual(angleState(undefined, null), { state: 'none', deg: 0 });
  const saved = { p1: [100, 50], deg: 0.57 };
  assert.deepEqual(angleState(saved, [100, 50, 0]), { state: 'ok', deg: 0.57 });
  assert.deepEqual(angleState(saved, [100.05, 49.95, 7]), { state: 'ok', deg: 0.57 });
  assert.deepEqual(angleState(saved, [100.2, 50, 0]), { state: 'stale', deg: 0.57 });
  assert.deepEqual(angleState(saved, [100, 50.2, 0]), { state: 'stale', deg: 0.57 });
  assert.deepEqual(angleState(saved, null), { state: 'stale', deg: 0.57 });
  assert.deepEqual(angleState(saved, undefined), { state: 'stale', deg: 0.57 });
});

// ---- Görev 6: uçtan uca — ölçülen açı, rotateJob ile kenar yönüne oturur ----
import { rotateJob } from '../www/js/gcode/rotate.js';
import { interpret } from '../www/js/gcode/interp.js';
import { CORNERS } from '../www/js/gcode/nest.js';

for (const corner of ['fl', 'fr', 'rl', 'rr']) {
  test(`uçtan uca ${corner}: ölçülen açıyla döndürülen beklenen kenar, ölçülen kenar yönüne düşer`, () => {
    const c = CORNERS[corner];
    // sac gerçek kenarı: köşeden iç yöne, makine X'ine göre 0,9° eğik
    const tilt = 0.9 * Math.PI / 180;
    const p1 = [100, 200];
    const len = 1000;
    // beklenen kenar [sx,0] yönünün tilt kadar (saat yönü tersi) dönmüşü
    const dir = [c.sx * Math.cos(tilt), c.sx * Math.sin(tilt)];
    const p2 = [p1[0] + dir[0] * len, p1[1] + dir[1] * len];
    const r = measureAngle({ corner, p1, p2 });
    assert.equal(r.ok, true);
    assert.ok(Math.abs(r.deg - 0.9) < 1e-9, 'ölçülen ' + r.deg);
    // iş koordinatında parça kenarı (iş sıfırı köşede): sx yönünde 100 mm
    const text = `G21\nG90\nG0 X0 Y0\nG1 X${c.sx * 100} Y0 F1000\n`;
    const out = rotateJob(text, interpret(text), r.deg);
    const last = interpret(out).lines.filter((l) => l.motion).at(-1).to;
    const ang = Math.atan2(last[1], last[0]);
    const want = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]);
    assert.ok(Math.abs(ang - want) < 1e-6, `${ang} ≠ ${want}`);
    assert.ok(Math.abs(Math.hypot(last[0], last[1]) - 100) < 1e-3);
  });
}

// ---- Görev 6: machineXY ve measureEdge ----
import { machineXY, measureEdge } from '../www/js/job/sheet-angle.js';

test('machineXY: mpos öncelikli; yoksa wpos + wco; bilinmiyorsa null', () => {
  assert.deepEqual(machineXY({ mpos: [-850.5, -620, -30] }), [-850.5, -620]);
  assert.deepEqual(machineXY({ wpos: [10, 20, 0], wco: [-900, -650, 0], wcoKnown: true }), [-890, -630]);
  assert.equal(machineXY({ wpos: [10, 20, 0], wco: [-900, -650, 0], wcoKnown: false }), null);
  assert.equal(machineXY(null), null);
});

test('measureEdge: köşe işaretlenmediyse / iş sıfırı ayrıldıysa "Önce köşeyi işaretleyin"', () => {
  const bad = { ok: false, reason: 'Önce köşeyi işaretleyin' };
  assert.deepEqual(measureEdge({ corner: 'fl', p1: null, p2: [500, 0] }), bad);
  assert.deepEqual(measureEdge({ corner: 'fl', p1: [0, 0], p2: [500, 0], wco: [3, 0, 0] }), bad);
});

test('measureEdge: açı, uyarı eşiği ve ölçüm hatası', () => {
  const ok = measureEdge({ corner: 'fl', p1: [0, 0], p2: [1000, 10], wco: [0, 0, 0] });
  assert.equal(ok.ok, true);
  assert.equal(ok.warn, false);
  assert.ok(Math.abs(ok.deg - 0.573) < 0.001);
  assert.equal(measureEdge({ corner: 'fl', p1: [0, 0], p2: [1000, 200] }).warn, true);
  assert.equal(measureEdge({ corner: 'fl', p1: [0, 0], p2: [100, 0] }).reason, 'Kenar noktası köşeye en az 300 mm uzak olmalı');
  assert.equal(measureEdge({ corner: 'fl', p1: [0, 0], p2: null }).reason, 'Makine konumu okunamadı');
});

// ---- Görev 6 düzeltmeleri ----
import { MAX_DEG, cornerStillZero } from '../www/js/job/sheet-angle.js';

test('MAX_DEG 45: 5-45 arası onaylı, 45 üstü reddedilir', () => {
  assert.equal(MAX_DEG, 45);
  const mid = measureEdge({ corner: 'fl', p1: [0, 0], p2: [1000, 200] }); // ~11,3°
  assert.equal(mid.ok, true);
  assert.equal(mid.warn, true);
  const big = measureEdge({ corner: 'fl', p1: [0, 0], p2: [500, 600] }); // ~50,2°
  assert.equal(big.ok, false);
  assert.match(big.reason, /^Ölçülen açı çok büyük \(50,19°\): köşe seçimi ya da kenar yanlış olabilir\. Torcu köşeden X yönündeki kenar boyunca götürün\.$/);
});

test('cornerStillZero: WCO köşede mi', () => {
  assert.equal(cornerStillZero([10, 20], [10.03, 19.97, 5]), true);
  assert.equal(cornerStillZero([10, 20], [11, 20, 0]), false);
  assert.equal(cornerStillZero([10, 20], null), false);
  assert.equal(cornerStillZero(null, [0, 0, 0]), false);
});
