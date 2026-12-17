import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FULL, MAX_ZOOM, zoomAt, panBy, applyView, isZoomed, doubleTap, relayer } from '../www/js/ui/viewport.js';

const W = 800, H = 500;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test('tüm parça görünümü yakınlaştırılmamıştır', () => {
  assert.equal(isZoomed(FULL), false);
  assert.deepEqual(FULL, { k: 1, tx: 0, ty: 0 });
});

test('zoomAt: parmak altındaki nokta yerinde kalır', () => {
  const v = zoomAt(FULL, 4, 200, 100, W, H);
  close(v.k, 4);
  // ekran noktası 200,100 → yeni görünümde de 200,100
  close(200 * v.k + v.tx, 200);
  close(100 * v.k + v.ty, 100);
  assert.equal(isZoomed(v), true);
});

test('zoomAt: tüm parça görünümünden daha fazla küçülmez', () => {
  const v = zoomAt(zoomAt(FULL, 2, 400, 250, W, H), 0.1, 10, 10, W, H);
  assert.deepEqual(v, FULL);
});

test('zoomAt: en fazla MAX_ZOOM kat büyür', () => {
  assert.equal(MAX_ZOOM, 50);
  const v = zoomAt(FULL, 1000, 400, 250, W, H);
  close(v.k, 50);
});

test('panBy: kenardaki ayrıntı ortaya gelir ama çizim yarım ekrandan fazla kaçmaz', () => {
  const v = zoomAt(FULL, 2, 0, 0, W, H); // sol üst köşe sabit, tx=ty=0
  const r = panBy(v, 5000, 5000, W, H); // sağa/aşağı: en fazla yarım ekran
  close(r.tx, W / 2); close(r.ty, H / 2);
  const l = panBy(v, -5000, -5000, W, H); // sola/yukarı: çizimin sağ alt köşesi ekran ortasına kadar
  close(l.tx, W - 2 * W - W / 2); close(l.ty, H - 2 * H - H / 2);
  const m = panBy(v, -30, -40, W, H);
  close(m.tx, -30); close(m.ty, -40);
});

test('panBy: tüm parça görünümünde kaydırma olmaz', () => {
  assert.deepEqual(panBy(FULL, 50, 50, W, H), FULL);
});

test('applyView: temel dönüşümü büyütür ve kaydırır', () => {
  const T = { scale: 2, ox: 10, oy: 300 };
  const v = { k: 3, tx: -50, ty: -20 };
  const R = applyView(T, v);
  close(R.scale, 6);
  close(R.ox, 10 * 3 - 50);
  close(R.oy, 300 * 3 - 20);
  // iş noktası (5, 7): önce temel, sonra görünüm
  const [bx, by] = [T.ox + 5 * T.scale, T.oy - 7 * T.scale];
  const [x, y] = R.toScreen([5, 7]);
  close(x, bx * 3 - 50); close(y, by * 3 - 20);
});

test('doubleTap: tüm görünümde 3 kat yakınlaştırır, yakınken tüm görünüme döner', () => {
  const v = doubleTap(FULL, 300, 200, W, H);
  close(v.k, 3);
  close(300 * v.k + v.tx, 300);
  assert.deepEqual(doubleTap(v, 10, 10, W, H), FULL);
});

test('relayer: eski resmi yeni görünüme taşıyan dönüşüm', () => {
  const v0 = { k: 2, tx: -100, ty: -50 };
  const v1 = { k: 6, tx: -900, ty: -400 };
  const r = relayer(v0, v1);
  // eski görünümdeki ekran noktası p0 = k0·b + t0; yenisi p1 = k1·b + t1 = r.s·p0 + r.x
  const b = [123, 45];
  const p0 = [v0.k * b[0] + v0.tx, v0.k * b[1] + v0.ty];
  close(r.s * p0[0] + r.x, v1.k * b[0] + v1.tx);
  close(r.s * p0[1] + r.y, v1.k * b[1] + v1.ty);
});
