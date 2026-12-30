// Şekle göre dizilim: parçanın kesim yolundan dış çizgisi çıkarılır, kopyalar dikdörtgen kutularına göre
// değil şekillerine göre yaklaştırılır. İki düzen var:
//   flip:    her ikinci parça 180° çevrilir ve öncekinin boşluğuna oturur (üçgen, L, yamuk parçalar)
//   stagger: her ikinci sıra yarım parça kaydırılır (yuvarlak parçalar; petek düzeni)
// Boşluk (gap) iki parçanın KESİM YOLLARI arasındaki en kısa uzaklıktır (ızgaradaki gibi; kerf CAM'de
// yola işlenmiştir). Parça başka parçanın içine (deliğine) konmaz. DOM'suz saf modül.
import { isCutMove } from './interp.js';

const TAU = Math.PI * 2;
const ARC_STEP = Math.PI / 36; // yaylar en çok 5°'lik parçalara bölünür
const SAG = 0.05;              // ve kirişin yaydan sapması en çok 0,05 mm
const SAFE = 0.06;             // yay kirişlerinin payı: boşluk bu kadar fazla tutulur
const EPS = 1e-6;

// ---- şekil ----

function arcPoints(l) {
  const { cx, cy, cw } = l.arc;
  const r = Math.hypot(l.from[0] - cx, l.from[1] - cy);
  const a0 = Math.atan2(l.from[1] - cy, l.from[0] - cx);
  const a1 = Math.atan2(l.to[1] - cy, l.to[0] - cx);
  let sweep = cw ? a0 - a1 : a1 - a0;
  sweep = ((sweep % TAU) + TAU) % TAU;
  if (sweep < 1e-9) sweep = TAU; // başlangıç = bitiş: tam daire
  const byErr = r > SAG ? 2 * Math.acos(1 - SAG / r) : ARC_STEP;
  const n = Math.min(720, Math.max(2, Math.ceil(sweep / Math.min(ARC_STEP, byErr))));
  const pts = [];
  for (let k = 1; k <= n; k++) {
    const a = a0 + (cw ? -1 : 1) * (sweep * k) / n;
    pts.push(k === n ? [l.to[0], l.to[1]] : [cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

const boxOf = (segs) => {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [x1, y1, x2, y2] of segs) {
    b.minX = Math.min(b.minX, x1, x2); b.maxX = Math.max(b.maxX, x1, x2);
    b.minY = Math.min(b.minY, y1, y2); b.maxY = Math.max(b.maxY, y1, y2);
  }
  return b;
};
const inside = (a, b) => a.minX >= b.minX - EPS && a.maxX <= b.maxX + EPS && a.minY >= b.minY - EPS && a.maxY <= b.maxY + EPS;

// Kontür başına kesim doğruları: Map<kontür, [[x1,y1,x2,y2], ...]>. lastLine: bu satırdan sonrası alınmaz.
export function cutSegments(program, lastLine = program.lines.length - 1) {
  const out = new Map();
  const lines = program.lines;
  for (let i = 0; i <= lastLine; i++) {
    const l = lines[i];
    if (l.contour === null || l.contour === undefined || !isCutMove(lines, i)) continue;
    if ([l.from[0], l.from[1], l.to[0], l.to[1]].some((v) => v === null)) continue;
    const pts = l.arc ? arcPoints(l) : [[l.to[0], l.to[1]]];
    let prev = [l.from[0], l.from[1]];
    for (const p of pts) {
      if (p[0] !== prev[0] || p[1] !== prev[1]) {
        if (!out.has(l.contour)) out.set(l.contour, []);
        out.get(l.contour).push([prev[0], prev[1], p[0], p[1]]);
      }
      prev = p;
    }
  }
  return out;
}

// Parçanın dış şekli: başka bir kontürün kutusu içinde kalmayan (delik olmayan) kontürler.
// → { segs, loops: [segs...] (içeride mi testi için), box } ya da null
export function partShape(program, lastLine) {
  const byC = [...cutSegments(program, lastLine).values()].map((segs) => ({ segs, box: boxOf(segs) }));
  if (!byC.length) return null;
  // aynı kutulu iki kontürden ilki kalır
  const top = byC.filter((c, i) => !byC.some((d, j) => j !== i && inside(c.box, d.box) && (!inside(d.box, c.box) || j < i)));
  const segs = top.flatMap((c) => c.segs);
  return { segs, loops: top.map((c) => c.segs), box: boxOf(segs) };
}

// Şekli k*90° döndürür (k = 0..3)
export function rotateShape(s, deg) {
  const k = (((Math.round(deg / 90) % 4) + 4) % 4);
  if (!k) return s;
  const f = k === 1 ? (x, y) => [-y, x] : k === 2 ? (x, y) => [-x, -y] : (x, y) => [y, -x];
  const r = (sg) => { const [a, b] = f(sg[0], sg[1]); const [c, d] = f(sg[2], sg[3]); return [a, b, c, d]; };
  const loops = s.loops.map((l) => l.map(r));
  const segs = loops.flat();
  return { segs, loops, box: boxOf(segs) };
}

// ---- uzaklık ----

function ptSeg(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1; const vy = y2 - y1;
  const L = vx * vx + vy * vy;
  let t = L > 0 ? ((px - x1) * vx + (py - y1) * vy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));
}
const cross = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
function segSeg(a, b) {
  const [x1, y1, x2, y2] = a; const [x3, y3, x4, y4] = b;
  const d1 = cross(x3, y3, x4, y4, x1, y1); const d2 = cross(x3, y3, x4, y4, x2, y2);
  const d3 = cross(x1, y1, x2, y2, x3, y3); const d4 = cross(x1, y1, x2, y2, x4, y4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(ptSeg(x1, y1, x3, y3, x4, y4), ptSeg(x2, y2, x3, y3, x4, y4),
    ptSeg(x3, y3, x1, y1, x2, y2), ptSeg(x4, y4, x1, y1, x2, y2));
}
// Nokta kapalı döngünün içinde mi (ışın sayma)
function inLoop(px, py, loop) {
  let c = false;
  for (const [x1, y1, x2, y2] of loop) {
    if ((y1 > py) !== (y2 > py) && px < x1 + ((py - y1) * (x2 - x1)) / (y2 - y1)) c = !c;
  }
  return c;
}

// Çizgi dizini: A'nın çizgileri kare hücrelere dağıtılır; sorguda yalnız yakın hücrelere bakılır.
// Şekil başına bir kez kurulur (şekil nesnesinde saklanır).
function indexOf(A) {
  if (A._idx) return A._idx;
  const b = A.box || boxOf(A.segs);
  const span = Math.max(b.maxX - b.minX, b.maxY - b.minY, 1);
  const size = Math.max(span / 24, 0.5);
  const cells = new Map();
  A.segs.forEach((g, n) => {
    const x0 = Math.floor(Math.min(g[0], g[2]) / size); const x1 = Math.floor(Math.max(g[0], g[2]) / size);
    const y0 = Math.floor(Math.min(g[1], g[3]) / size); const y1 = Math.floor(Math.max(g[1], g[3]) / size);
    for (let i = x0; i <= x1; i++) {
      for (let j = y0; j <= y1; j++) {
        const k = i * 100003 + j;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(n);
      }
    }
  });
  A._idx = { size, cells, seen: new Uint32Array(A.segs.length), stamp: 0 };
  return A._idx;
}

// İki şeklin kesim yolları arası en kısa uzaklık (B, (dx,dy) kadar kaydırılmış); biri öbürünün içindeyse 0
export function shapeDistance(A, B, dx, dy, limit = Infinity) {
  let best = Infinity;
  const finite = Number.isFinite(limit);
  const idx = finite ? indexOf(A) : null;
  for (const b of B.segs) {
    const s = [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy];
    const bx0 = Math.min(s[0], s[2]) - limit; const bx1 = Math.max(s[0], s[2]) + limit;
    const by0 = Math.min(s[1], s[3]) - limit; const by1 = Math.max(s[1], s[3]) + limit;
    const test = (a) => {
      if (Math.max(a[0], a[2]) < bx0 || Math.min(a[0], a[2]) > bx1 || Math.max(a[1], a[3]) < by0 || Math.min(a[1], a[3]) > by1) return false;
      const d = segSeg(a, s);
      if (d < best) best = d;
      return best === 0;
    };
    if (!idx) { for (const a of A.segs) if (test(a)) return 0; continue; }
    const st = ++idx.stamp;
    const i0 = Math.floor(bx0 / idx.size); const i1 = Math.floor(bx1 / idx.size);
    const j0 = Math.floor(by0 / idx.size); const j1 = Math.floor(by1 / idx.size);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const list = idx.cells.get(i * 100003 + j);
        if (!list) continue;
        for (const n of list) {
          if (idx.seen[n] === st) continue;
          idx.seen[n] = st;
          if (test(A.segs[n])) return 0;
        }
      }
    }
  }
  const [bx, by] = [B.segs[0][0] + dx, B.segs[0][1] + dy];
  if (A.loops.some((l) => inLoop(bx, by, l))) return 0;
  const [ax, ay] = [A.segs[0][0] - dx, A.segs[0][1] - dy];
  if (B.loops.some((l) => inLoop(ax, ay, l))) return 0;
  return best;
}

// B, (dx,dy) kadar kaydırılınca A ile arasında en az gap kalıyor mu
export function clear(A, B, dx, dy, gap0) {
  const gap = gap0 + SAFE;
  const a = A.box; const b = B.box;
  if (b.minX + dx >= a.maxX + gap - EPS || b.maxX + dx <= a.minX - gap + EPS
    || b.minY + dy >= a.maxY + gap - EPS || b.maxY + dy <= a.minY - gap + EPS) return true;
  return shapeDistance(A, B, dx, dy, gap) >= gap - EPS;
}

// Uzaktan yaklaştırma: ok(t) en uzak noktada (far) doğrudur; t azaldıkça ilk bozulduğu yere kadar iner.
function slide(ok, far, near, steps = 30) {
  const step = (far - near) / steps;
  let good = far;
  let bad = null;
  for (let k = 1; k <= steps; k++) {
    const t = far - k * step;
    if (ok(t)) good = t; else { bad = t; break; }
  }
  if (bad === null) return near;
  for (let k = 0; k < 14; k++) { const m = (good + bad) / 2; if (ok(m)) good = m; else bad = m; }
  return good;
}

// B'nin A'nın sağına (dy yüksekliğinde) en çok ne kadar yaklaşabileceği: B'nin kayması dx
export function minShiftX(A, B, dy, gap) {
  const far = A.box.maxX - B.box.minX + gap;
  const near = A.box.minX - B.box.minX;
  return slide((x) => clear(A, B, x, dy, gap), far, near);
}

// ---- düzenler ----
// Kafes: birim hücredeki parçalar [{ rot, ox, oy }] ; hücre (c, r) konumu c*u + r*v, u = (P, 0), v = (vx, Q).

function rowPitch(unit, shapes, P, vx, gap, far) {
  const ok = (Q) => {
    for (const e1 of unit) {
      for (const e2 of unit) {
        for (const rr of [1, 2]) {
          for (const k of [-2, -1, 0, 1, 2]) {
            const dx = e2.ox - e1.ox + k * P + rr * vx;
            const dy = e2.oy - e1.oy + rr * Q;
            if (!clear(shapes[e1.rot], shapes[e2.rot], dx, dy, gap)) return false;
          }
        }
      }
    }
    return true;
  };
  return slide(ok, far, gap / 4);
}

// shape: parçanın (yönü uygulanmış) şekli. → { unit, P, vx, Q, perPart } ya da null
export function solveLayout(shape, mode, gap) {
  const S = shape;
  const R = rotateShape(S, 180);
  const shapes = { 0: S, 180: R };
  const w = S.box.maxX - S.box.minX;
  const h = S.box.maxY - S.box.minY;
  const self = minShiftX(S, S, 0, gap); // aynı yöndeki komşu
  if (mode === 'stagger') {
    const P = self;
    const unit = [{ rot: 0, ox: 0, oy: 0 }];
    const Q = rowPitch(unit, shapes, P, P / 2, gap, h + gap);
    return { mode, unit, P, vx: P / 2, Q, perPart: P * Q };
  }
  if (mode === 'flip') {
    let best = null;
    const N = 8;
    const dy0 = S.box.minY - R.box.minY; // iki kutu aynı hizada
    for (let k = -N; k <= N; k++) {
      const dy = dy0 + (k / N) * h;
      const a = minShiftX(S, R, dy, gap);
      const b = minShiftX(R, S, -dy, gap);
      const P = Math.max(a + b, self);
      const H = Math.max(S.box.maxY, R.box.maxY + dy) - Math.min(S.box.minY, R.box.minY + dy);
      const est = (P * (H + gap)) / 2;
      if (!best || est < best.est - EPS) best = { est, dy, a, P, H };
    }
    const unit = [{ rot: 0, ox: 0, oy: 0 }, { rot: 180, ox: best.a, oy: best.dy }];
    const Q = rowPitch(unit, shapes, best.P, 0, gap, best.H + gap);
    return { mode, unit, P: best.P, vx: 0, Q, perPart: (best.P * Q) / 2 };
  }
  return null;
}

// Kafesi sacın köşesine yaslar ve saca tam sığan parçaları kesim sırasıyla verir.
// box0: parçanın (yönü uygulanmış) yol kutusu {minX,maxX,minY,maxY}; boxes[rot] döndürülmüş kutular.
// corner: { sx, sy }. → [{ rot, tx, ty, r, c }] (tx,ty: döndürülmüş parçaya eklenecek kayma)
export function latticeCells(L, boxes, { sheetW, sheetH, margin, corner }) {
  const { sx, sy } = corner;
  const bx = (e, k) => boxes[e.rot][k];
  // köşeye en yakın kenarı kenar payına yasla
  const tx = sx === 1
    ? margin - Math.min(...L.unit.map((e) => bx(e, 'minX') + e.ox))
    : -margin - Math.max(...L.unit.map((e) => bx(e, 'maxX') + e.ox));
  const ty = sy === 1
    ? margin - Math.min(...L.unit.map((e) => bx(e, 'minY') + e.oy))
    : -margin - Math.max(...L.unit.map((e) => bx(e, 'maxY') + e.oy));
  const x0 = sx === 1 ? margin : -(sheetW - margin); const x1 = sx === 1 ? sheetW - margin : -margin;
  const y0 = sy === 1 ? margin : -(sheetH - margin); const y1 = sy === 1 ? sheetH - margin : -margin;
  const rows = Math.ceil(sheetH / L.Q) + 2;
  const cols = Math.ceil(sheetW / L.P) + Math.ceil(rows * Math.abs(L.vx) / L.P) + 2;
  const tol = 1e-6;
  const byRow = new Map();
  for (let r = -2; r <= rows; r++) {
    const rr = sy * r;
    for (let c = -cols; c <= cols; c++) {
      for (const e of L.unit) {
        const px = c * L.P + rr * L.vx + e.ox + tx;
        const py = rr * L.Q + e.oy + ty;
        const b = boxes[e.rot];
        if (b.minX + px < x0 - tol || b.maxX + px > x1 + tol || b.minY + py < y0 - tol || b.maxY + py > y1 + tol) continue;
        if (!byRow.has(r)) byRow.set(r, []);
        byRow.get(r).push({ rot: e.rot, tx: px, ty: py, key: sx * (b.minX + px) });
      }
    }
  }
  const out = [];
  [...byRow.keys()].sort((a, b) => a - b).forEach((r, ri) => {
    const row = byRow.get(r).sort((a, b) => a.key - b.key);
    row.forEach((p, ci) => { p.r = ri; p.c = ci; });
    if (ri % 2) row.reverse(); // zikzak
    for (const p of row) { delete p.key; out.push(p); }
  });
  return out;
}
