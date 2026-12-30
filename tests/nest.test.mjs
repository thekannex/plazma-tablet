import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret } from '../www/js/gcode/interp.js';
import {
  CORNERS, partBounds, nestBlockReason, planGrid, bestOrientation, buildNest, rewriteXY, transformLine, skipOrder,
} from '../www/js/gcode/nest.js';

const read = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');
// dosya sonundaki "başa dön" (G0 X0 Y0) kopyalanmadığı için sınır ölçümünden çıkarılır
const bnd = (t) => interpret(t.replace(/\( =+ BITIS[\s\S]*$/, '')).bounds;
const near = (a, b) => Math.abs(a - b) < 1e-3;
const base = { count: 3, gap: 10, margin: 10, sheetW: 1000, sheetH: 1000, corner: 'fl', orient: 0, safeZ: 10 };

test('CORNERS yönleri', () => {
  assert.deepEqual(CORNERS, {
    fl: { sx: 1, sy: 1 }, fr: { sx: -1, sy: 1 }, rl: { sx: 1, sy: -1 }, rr: { sx: -1, sy: -1 },
  });
});

test('planGrid ızgara ve sığma', () => {
  assert.deepEqual(
    planGrid({ partW: 100, partH: 50, sheetW: 1000, sheetH: 500, gap: 10, margin: 10, count: 20 }),
    { cols: 9, rows: 8, max: 72, fits: true });
  assert.equal(planGrid({ partW: 600, partH: 50, sheetW: 1000, sheetH: 500, gap: 10, margin: 10, count: 9 }).fits, false); // sütun 1 x satır 8 = 8
});

test('bestOrientation daha çok sığdıran yönü önerir', () => {
  const bounds = { min: [0, 0], max: [400, 100] };
  const r = bestOrientation({ bounds, sheetW: 450, sheetH: 1000, gap: 10, margin: 10 });
  assert.equal(r.max0, 9); assert.equal(r.max90, 8);
  assert.equal(r.suggest, 0);
  const r2 = bestOrientation({ bounds, sheetW: 1000, sheetH: 150, gap: 10, margin: 10 });
  assert.ok(r2.max0 > 0 && r2.max90 === 0); assert.equal(r2.suggest, 0);
  const r3 = bestOrientation({ bounds: { min: [0, 0], max: [100, 400] }, sheetW: 1000, sheetH: 150, gap: 10, margin: 10 });
  assert.equal(r3.suggest, 90);
});

test('transformLine: yalnız X yazan satır, 90 derece', () => {
  const p = interpret('G90\nG0 X0 Y5\nG1 X10 ; not\n');
  const line = p.lines[2];
  assert.deepEqual(line.to.slice(0, 2), [10, 5]);
  assert.equal(transformLine(line, { rot90: true, dx: 0, dy: 0 }), 'G1 X-5 Y10 ; not');
  assert.equal(transformLine(line, { rot90: false, dx: 1, dy: 2 }), 'G1 X11 Y7 ; not');
  // XY yoksa değişmez
  const z = interpret('G0 Z5 ; yukari\n').lines[0];
  assert.equal(transformLine(z, { rot90: true, dx: 9, dy: 9 }), 'G0 Z5 ; yukari');
});

test('rewriteXY: sıra, açıklama ve I/J korunur', () => {
  const raw = 'G3 Y5 F100 X10 I1 J2 (not) ; son';
  assert.equal(
    rewriteXY(raw, interpret('G90\nG0 X0 Y0\n' + raw + '\n').lines[2].words, { x: 1.23456, y: -0 }),
    'G3 X1.2346 Y0 F100 I1 J2 (not) ; son');
  const raw2 = 'G2 X1 Y2 I3 J4 F9';
  assert.equal(
    rewriteXY(raw2, interpret('G90\nG0 X0 Y0\n' + raw2 + '\n').lines[2].words, { x: 5, y: 6, i: -4, j: 3 }),
    'G2 X5 Y6 I-4 J3 F9');
});

test('uc-sekil 3 adet köşe fl', () => {
  const text = read('uc-sekil.nc'); const p = interpret(text);
  const out = buildNest(text, p, base);
  const q = interpret(out.text);
  assert.equal(q.contours.length, 3 * p.contours.length);
  const qb = bnd(out.text);
  assert.ok(near(qb.min[0], 10) && near(qb.min[1], 10));
  assert.equal(out.cells.length, 3);
  // başta/sonda kopyalanmayan satırlar bir kez
  assert.equal((out.text.match(/^G21/gm) || []).length, 1);
  assert.equal((out.text.match(/^G94/gm) || []).length, 1);
  assert.equal(out.text.match(/G90 G0 Z10/g).length, 2);
  assert.doesNotThrow(() => interpret(out.text));
});

test('dört köşe: ilk kopya kenar payı içinde, yönler doğru', () => {
  const text = read('uc-sekil.nc'); const p = interpret(text);
  const w = p.bounds.max[0] - p.bounds.min[0]; // 130
  const h = p.bounds.max[1] - p.bounds.min[1]; // 30
  const one = (corner) => bnd(buildNest(text, p, { ...base, count: 2, corner }).text);
  let b = one('fl'); assert.ok(near(b.min[0], 10) && near(b.min[1], 10) && near(b.max[0], 10 + 2 * w + 10));
  b = one('fr'); assert.ok(near(b.max[0], -10) && near(b.min[1], 10) && near(b.min[0], -(10 + 2 * w + 10)));
  b = one('rl'); assert.ok(near(b.min[0], 10) && near(b.max[1], -10) && near(b.max[0], 10 + 2 * w + 10));
  b = one('rr'); assert.ok(near(b.max[0], -10) && near(b.max[1], -10));
  assert.ok(near(b.max[1] - b.min[1], h));
});

test('zikzak: 2. sıranın ilk kopyası 1. sıranın son kopyasının üstünde', () => {
  const text = read('uc-sekil.nc'); const p = interpret(text);
  const out = buildNest(text, p, { ...base, count: 4, sheetW: 300 }); // 2 sütun
  const c = out.cells;
  assert.ok(near(c[0].dy, c[1].dy) && c[1].dx > c[0].dx);
  assert.ok(near(c[2].dx, c[1].dx) && c[2].dy > c[1].dy);
  assert.ok(near(c[3].dx, c[0].dx) && near(c[3].dy, c[2].dy));
});

test('90 derece: en/boy yer değiştirir, yarıçaplar korunur', () => {
  const text = read('uc-sekil.nc'); const p = interpret(text);
  const out = buildNest(text, p, { ...base, count: 2, orient: 90 });
  const q = interpret(out.text);
  const qb = bnd(out.text);
  assert.ok(near(qb.min[0], 10) && near(qb.min[1], 10));
  const w = p.bounds.max[0] - p.bounds.min[0]; const h = p.bounds.max[1] - p.bounds.min[1];
  // 2 kopya X yönünde yan yana: en = 2*h + boşluk, boy = w
  assert.ok(near(qb.max[0] - qb.min[0], 2 * h + 10));
  assert.ok(near(qb.max[1] - qb.min[1], w));
  const arcs = q.lines.filter((l) => l.arc);
  assert.ok(arcs.length > 0);
  for (const l of arcs) {
    assert.ok(near(Math.hypot(l.from[0] - l.arc.cx, l.from[1] - l.arc.cy), Math.hypot(l.to[0] - l.arc.cx, l.to[1] - l.arc.cy)));
  }
  // yay yönleri (G2/G3) hepsinde korunur
  const src = p.lines.filter((l) => l.arc).map((l) => l.motion);
  assert.deepEqual(arcs.map((l) => l.motion), [...src, ...src]); // 2 kopya
});

test('delik-testi.gcode: kontür sayısı ve yorum', () => {
  const text = read('delik-testi.gcode'); const p = interpret(text);
  const out = buildNest(text, p, { ...base, count: 4, orient: 90, corner: 'rr' });
  const q = interpret(out.text);
  assert.equal(q.contours.length, 4 * p.contours.length);
  // son kısım (kontürden sonraki hareketler) kopyalanmaz, ölçüme girmez
  const qb = interpret(out.text.replace(/M3 S0 ; torc kapali[\s\S]*$/, 'M3 S0\n')).bounds;
  assert.ok(near(qb.max[0], -10) && near(qb.max[1], -10));
});

test('sonda M30 bir kez; satır sonu biçimi korunur', () => {
  const text = read('uc-sekil.nc').replace(/\r?\n/g, '\r\n');
  const p = interpret(text);
  const out = buildNest(text, p, { ...base, count: 2 });
  assert.equal((out.text.match(/M30/g) || []).length, 1);
  assert.ok(!/[^\r]\n/.test(out.text));
});

test('sığmayan adet hata verir', () => {
  const text = read('uc-sekil.nc'); const p = interpret(text);
  assert.throws(() => buildNest(text, p, { ...base, count: 500, sheetW: 300, sheetH: 100 }), /Saca en çok \d+ adet sığar/);
});

test('nestBlockReason', () => {
  const ok = read('uc-sekil.nc');
  assert.equal(nestBlockReason(ok, interpret(ok)), null);
  const rel = 'G90\nG0 X0 Y0\nG91\nG1 X5 Y5\nM3 S1000\nG1 X5\nM5\n';
  const t1 = 'G90\nG0 X0 Y0\nM3 S1000\nG91\nG1 X5 Y5\nG90\nM5\n';
  assert.equal(typeof nestBlockReason(rel, interpret(rel)), 'string');
  assert.equal(typeof nestBlockReason(t1, interpret(t1)), 'string');
  const g10 = 'G90\nG0 X0 Y0\nG10 L20 P1 X0 Y0\nM3 S1000\nG1 X5\nM5\n';
  assert.equal(typeof nestBlockReason(g10, interpret(g10)), 'string');
  const g10z = 'G90\nG0 X0 Y0\nG10 L20 P1 Z0\nM3 S1000\nG1 X5\nM5\n';
  assert.equal(nestBlockReason(g10z, interpret(g10z)), null);
  const none = 'G90\nG0 X0 Y0\n';
  assert.equal(typeof nestBlockReason(none, interpret(none)), 'string');
});

test('2 MB sınırı', () => {
  const text = read('uc-sekil.nc'); const p = interpret(text);
  assert.throws(() => buildNest(text, p, {
    ...base, count: 5000, sheetW: 100000, sheetH: 100000,
  }), /2 MB/);
});

test('delik-testi: son torç kapanışından sonraki çıkış yayı kopyalanır, tüm yaylar tutarlı', () => {
  const text = read('delik-testi.gcode'); const p = interpret(text);
  const out = buildNest(text, p, { ...base, count: 3, orient: 90 });
  const q = interpret(out.text);
  const arcs = q.lines.filter((l) => l.arc);
  assert.ok(arcs.length > 0);
  for (const l of arcs) {
    const r0 = Math.hypot(l.from[0] - l.arc.cx, l.from[1] - l.arc.cy);
    const r1 = Math.hypot(l.to[0] - l.arc.cx, l.to[1] - l.arc.cy);
    assert.ok(near(r0, r1), 'yarıçap ' + r0 + ' != ' + r1);
  }
});

test('partBounds kuyruk hareketini saymaz', () => {
  const t = 'G90\nG0 X50 Y10\nM3 S1000\nG1 X150 Y10\nG1 X150 Y40\nM5\nG0 Z10\nG0 X0 Y0\nM30\n';
  const p = interpret(t);
  assert.equal(p.bounds.min[0], 0);
  assert.deepEqual(partBounds(p), { min: [50, 10], max: [150, 40] });
  assert.equal(partBounds(interpret('G90\nG0 X1 Y1\n')), null);
});

test('nestBlockReason: torç kapatma yok, G92/G53/G28', () => {
  const open = 'G90\nG0 X0 Y0\nM3 S1000\nG1 X5\n';
  assert.match(nestBlockReason(open, interpret(open)), /torç kapatma yok/);
  const ok = 'G90\nG0 X0 Y0\nM3 S1000\nG1 X5\nM5\n';
  const p = interpret(ok);
  // yorumlayıcı bu komutları zaten reddeder; elle eklenmiş satırla da engellenmeli
  for (const g of ['G92', 'G53', 'G28']) {
    const q = { ...p, lines: [...p.lines, { index: p.lines.length, raw: g + ' X0', words: [{ letter: 'G', value: Number(g.slice(1)) }, { letter: 'X', value: 0 }], relative: false }] };
    assert.match(nestBlockReason(ok, q), /G92\/G53\/G28/);
  }
});

test('sectionEnd: Z kaldırmadan sonraki G1 park kuyrukta kalır, partBounds şişmez', () => {
  const t = 'G90\nG0 X50 Y10\nM3 S1000\nG1 X150 Y10\nG1 X150 Y40\nM5\nG0 Z10\nG1 X0 Y0\nM30\n';
  const p = interpret(t);
  assert.deepEqual(partBounds(p), { min: [50, 10], max: [150, 40] });
});

test('sectionEnd: torç kapanışından hemen sonraki G1 çıkış hareketi bölümdedir; yalnız Z satırı durdurur', () => {
  const t = 'G90\nG0 X50 Y10\nM3 S1000\nG1 X150 Y10\nM5\nG1 X160 Y20\nG1 Z5\nG1 X0 Y0\nM30\n';
  assert.deepEqual(partBounds(interpret(t)), { min: [50, 10], max: [160, 20] });
});

test('buildNest: kopyalar arası başlıktaki ilerleme hızı yeniden yazılır; park kuyrukta kalır', () => {
  const t = 'G90\nF1500\nG0 X10 Y10\nM3 S1000\nG1 X30 Y10\nG1 X30 Y30\nM5\nG0 Z10\nG1 X0 Y0\nM30\n';
  const p = interpret(t);
  const out = buildNest(t, p, { ...base, count: 3 }).text.split('\n');
  const zs = out.map((l, i) => (l.startsWith('G90 G0 Z') ? i : -1)).filter((i) => i >= 0);
  assert.equal(zs.length, 2);
  for (const i of zs) assert.equal(out[i + 1], 'F1500');
  // park yalnız bir kez ve en sonda
  assert.equal(out.filter((l) => l === 'G1 X0 Y0').length, 1);
  assert.equal(out.at(-3), 'G1 X0 Y0');
  // üç kopyanın sınırı park noktasını içermez ama bütün kopyaları kapsar
  const b = partBounds(interpret(out.join('\n')));
  assert.ok(b.min[0] >= 10 - 1e-9 && b.max[0] > 30);
});

test('buildNest: başlıkta F yoksa F satırı eklenmez', () => {
  const t = 'G90\nG0 X10 Y10\nM3 S1000\nG1 X30 Y10 F800\nM5\nM30\n';
  const out = buildNest(t, interpret(t), { ...base, count: 2 }).text.split('\n');
  const i = out.findIndex((l) => l.startsWith('G90 G0 Z'));
  assert.ok(!out[i + 1].startsWith('F'));
});

// ---- soğutmalı kesim: satranç tahtası sırası ve bekleme ----

// zikzak sırasında hücreler (buildNest ile aynı): k → { r, c }
const zigzag = (rows, cols, count) => Array.from({ length: count }, (_, k) => {
  const r = Math.floor(k / cols);
  const pos = k % cols;
  return { r, c: r % 2 === 0 ? pos : cols - 1 - pos, k };
});
const touching = (a, b) => Math.abs(a.r - b.r) + Math.abs(a.c - b.c) === 1;

test('skipOrder: aynı hücreler, arka arkaya iki kopya yan yana değil', () => {
  for (const [rows, cols, count] of [[3, 3, 9], [4, 5, 20], [5, 1, 5], [1, 5, 5], [3, 4, 10], [6, 3, 17], [7, 3, 21]]) {
    const cells = zigzag(rows, cols, count);
    const out = skipOrder(cells);
    assert.deepEqual(out.map((x) => x.k).sort((a, b) => a - b), cells.map((x) => x.k), `${rows}x${cols}: hücreler aynı`);
    for (let i = 1; i < out.length; i++) {
      assert.ok(!touching(out[i - 1], out[i]), `${rows}x${cols}x${count}: ${i}. ile önceki yan yana`);
    }
  }
});

test('skipOrder: önce bir atlayarak tur (satranç tahtası), sonra kalanlar', () => {
  const out = skipOrder(zigzag(1, 5, 5)).map((x) => x.c);
  assert.deepEqual(out, [0, 2, 4, 1, 3]);
  assert.deepEqual(skipOrder([]), []);
  assert.deepEqual(skipOrder(zigzag(1, 1, 1)).map((x) => x.k), [0]);
});

test('buildNest: atlayarak sıra ve kopyalar arası bekleme', () => {
  const text = read('uc-sekil.nc'); const p = interpret(text);
  const opts = { ...base, count: 5, sheetW: 1000, sheetH: 60 }; // tek sıra, 5 sütun
  const plain = buildNest(text, p, opts);
  const skip = buildNest(text, p, { ...opts, order: 'skip', waitSec: 12 });
  // kesim sırası: sütun 0, 2, 4, 1, 3
  const xs = (cells) => cells.map((c) => c.dx);
  const px = xs(plain.cells);
  assert.deepEqual(xs(skip.cells), [px[0], px[2], px[4], px[1], px[3]]);
  // ilk delme noktaları da aynı sırada
  const q = interpret(skip.text);
  const per = p.contours.length;
  const firstX = (prog, n) => prog.contours[n * per].startXY[0];
  const qp = interpret(plain.text);
  assert.ok(near(firstX(q, 1), firstX(qp, 2)) && near(firstX(q, 3), firstX(qp, 1)));
  // bekleme: her kopyadan sonra (sonuncu hariç) güvenli yükseklikte, torç kapalı
  assert.equal((skip.text.match(/^G4 P12\b/gm) || []).length, 4);
  assert.match(skip.text, /G90 G0 Z10\r?\nG4 P12/);
  assert.equal((plain.text.match(/^G4 P12\b/gm) || []).length, 0);
  assert.equal(q.contours.length, 5 * per);
});

test('buildNest: bekleme 0 ya da geçersizse satır eklenmez', () => {
  const text = read('uc-sekil.nc'); const p = interpret(text);
  for (const waitSec of [0, -5, NaN, undefined]) {
    const t = buildNest(text, p, { ...base, count: 3, waitSec }).text;
    assert.equal(buildNest(text, p, { ...base, count: 3 }).text, t);
  }
});

test('MAX_COUNT dışa aktarılır', async () => {
  const { MAX_COUNT } = await import('../www/js/gcode/nest.js');
  assert.equal(MAX_COUNT, 999);
});
