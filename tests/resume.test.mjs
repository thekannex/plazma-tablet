import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret } from '../www/js/gcode/interp.js';
import { locateStop, backoffMm, buildResume, canResumeAtPoint } from '../www/js/gcode/resume.js';

const read = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');
const holes = read('delik-testi.gcode'); // 3 aynı delik, X -15/-45/-75

// 50 ms aralıklı örnekler: dipten (-90°) başlayıp saat yönü tersine tam tur
function circle(cx, cy, r, t0, t1) {
  const out = [];
  for (let t = t0; t <= t1; t += 50) {
    const a = -Math.PI / 2 + (2 * Math.PI * (t - t0)) / (t1 - t0);
    out.push([t, 'Run', cx + r * Math.cos(a), cy + r * Math.sin(a), 1.5, null]);
  }
  return out;
}
const lineOf = (p, prefix) => p.lines.findIndex((l) => l.raw.startsWith(prefix));
const num = (line, L) => { const m = new RegExp(L + '(-?[\\d.]+)').exec(line); return m ? parseFloat(m[1]) : undefined; };

// ---- planın testleri ----
test('aynı şekil tekrarında sıra korunur', () => {
  const p = interpret(holes);
  // 1. ve 2. deliği gezen örnekler, son örnek 2. deliğin üzerinde
  const s = [...circle(-15, 15, 3, 0, 1000), ...circle(-45, 15, 3, 1100, 1500)];
  const st = locateStop(p, s, { stopAt: s.at(-1)[0] + 100 });
  assert.equal(st.kind, 'cut'); assert.equal(st.contour, 1); assert.equal(st.gapOk, true);
});
test('büyük boşlukta gapOk false', () => {
  const p = interpret(holes); const s = circle(-15, 15, 3, 0, 500);
  assert.equal(locateStop(p, s, { stopAt: s.at(-1)[0] + 800 }).gapOk, false);
});
test('kontür başından devam: hazırlıktan itibaren', () => {
  const p = interpret(holes);
  const r = buildResume(holes, p, { kind: 'cut', contour: 1 }, 'contour', { fileName: 'delik.gcode' });
  assert.match(r.text, /^; DEVAM: delik\.gcode kontür 2/);
  assert.ok(r.text.includes('G0 X-45.0000 Y15.0000'));
  assert.ok(!r.text.includes('X-15.0000 Y15.0000'));
});
test('noktadan devam: prob bloğu, yeni yay merkezi', () => {
  const p = interpret(holes);
  const st = { kind: 'cut', contour: 0, line: lineOf(p, 'G3 F1500 X-15.0000 Y18.0000'), point: [-12, 15], fraction: 0.5, gapOk: true };
  const r = buildResume(holes, p, st, 'point', { backoff: 0, fileName: 'd' });
  const after = r.text.split('\n');
  assert.ok(after.some((l) => /G38\.2/.test(l)));
  assert.ok(after.some((l) => /^G3 .*X-15(\.0+)? Y18(\.0+)? I-3(\.0+)? J0/.test(l)));
});
test('göreli kesimli kontürde noktadan devam kapalı', () => {
  const p = interpret('G90\nG0 X0 Y0\nM3\nG91\nG1 X5 F1000\nG90\nM5\n');
  assert.equal(canResumeAtPoint(p, { kind: 'cut', contour: 0, gapOk: true }), false);
});
test('backoff', () => { assert.equal(backoffMm(2500, 100), 4.2); assert.equal(backoffMm(600, 100), 2); });

// ---- ek testler ----
test('noktadan devam: dosyanın tam biçimi (delik 1, yay ortası)', () => {
  const p = interpret(holes);
  const st = { kind: 'cut', contour: 0, line: 21, point: [-12, 15], fraction: 0.5, gapOk: true };
  const r = buildResume(holes, p, st, 'point', { backoff: 0, fileName: 'd.gcode' });
  const out = r.text.split('\n');
  const src = holes.split('\n');
  assert.equal(out[0], '; DEVAM: d.gcode kontür 1, satır 22');
  assert.deepEqual(out.slice(1, 12), src.slice(0, 11)); // prelude aynen
  assert.deepEqual(out.slice(12, 15), ['G90', 'G0 Z10', 'G0 X-12 Y15']);
  assert.deepEqual(out.slice(15, 22), src.slice(13, 20)); // G91..G4 aynen
  assert.equal(out[22], 'G1 Z1.5 F1500');
  assert.equal(out[23], 'G3 X-15 Y18 I-3 J0 Z1.5 F1500 S1000');
  assert.deepEqual(out.slice(24), src.slice(22)); // kalanı aynen
  assert.deepEqual(r.startXY, [-12, 15]);
  assert.ok(!r.text.includes('G0 X-15.0000 Y15.0000')); // merkezde delme yok
});
test('geri alma iki satırın sınırını aşar', () => {
  const p = interpret(holes);
  // 2. yayın (tepeden sola, dibe) çeyreğinde: yaydan 3π/2 ≈ 4.712 mm kesilmiş
  const st = { kind: 'cut', contour: 0, line: 22, point: [-18, 15], fraction: 0.5, gapOk: true };
  const r = buildResume(holes, p, st, 'point', { backoff: 6, fileName: 'd' });
  const out = r.text.split('\n');
  const i = out.indexOf('G1 Z1.5 F1500');
  assert.ok(i > 0);
  const split = out[i + 1];
  assert.match(split, /^G3 X-15 Y18 I/);
  // yeni başlangıç 1. yayda, tepeden 6 − 4.712 = 1.288 mm geride
  const a = Math.PI / 2 - (6 - (3 * Math.PI) / 2) / 3;
  const x = -15 + 3 * Math.cos(a), y = 15 + 3 * Math.sin(a);
  assert.ok(Math.abs(r.startXY[0] - x) < 1e-4 && Math.abs(r.startXY[1] - y) < 1e-4);
  assert.ok(Math.abs(num(split, 'I') - (-15 - x)) < 2e-4);
  assert.ok(Math.abs(num(split, 'J') - (15 - y)) < 2e-4);
  assert.equal(out[i + 2], 'G3 F1500 X-15.0000 Y12.0000 I0.0000 J-3.0000 Z1.5000 S1000');
  const g0 = out.find((l) => /^G0 X/.test(l));
  assert.ok(Math.abs(num(g0, 'X') - x) < 1e-4 && Math.abs(num(g0, 'Y') - y) < 1e-4);
});
test('geri alma kontür başını aşarsa kontür başından devam', () => {
  const p = interpret(holes);
  const st = { kind: 'cut', contour: 0, line: 20, point: [-15, 13.5], fraction: 0.5, gapOk: true };
  const point = buildResume(holes, p, st, 'point', { backoff: 2, fileName: 'd' });
  const contour = buildResume(holes, p, st, 'contour', { fileName: 'd' });
  assert.equal(point.text, contour.text);
  assert.deepEqual(point.startXY, [-15, 15]);
});
test('geri alma tam kontür başına düşerse noktadan devam sürer', () => {
  const p = interpret(holes);
  const st = { kind: 'cut', contour: 0, line: 20, point: [-15, 13.5], fraction: 0.5, gapOk: true };
  const r = buildResume(holes, p, st, 'point', { backoff: 1.5, fileName: 'd' });
  assert.deepEqual(r.startXY, [-15, 15]);
  assert.ok(r.text.includes('G1 X-15 Y12 Z1.5 F1500 S1000'));
});
test('yay sonunda durulduysa sıfır uzunluklu yay yazılmaz (tam daire olurdu)', () => {
  const p = interpret(holes);
  const st = { kind: 'cut', contour: 0, line: 21, point: [-15, 18], fraction: 1, gapOk: true };
  const r = buildResume(holes, p, st, 'point', { backoff: 0, fileName: 'd' });
  const out = r.text.split('\n');
  const i = out.indexOf('G1 Z1.5 F1500');
  assert.equal(out[i + 1], 'G3 F1500 X-15.0000 Y12.0000 I0.0000 J-3.0000 Z1.5000 S1000');
});
test('bölünen satırdaki M5 korunur', () => {
  const t = 'G90\nG0 Z10\nG0 X0 Y0\nG91\nG38.2 Z-50 F300\nG90\nG10 L20 P1 Z-2\nG0 Z3.8\nM3 S1000\nG4 P1\nG1 X10 Z1.5 F2000\nG1 X20 F2000 M5\nG0 Z10\n';
  const p = interpret(t);
  const st = { kind: 'cut', contour: 0, line: 11, point: [15, 0], fraction: 0.5, gapOk: true };
  const r = buildResume(t, p, st, 'point', { backoff: 0, fileName: 'x' });
  assert.ok(r.text.includes('G1 X20 Y0 Z1.5 F2000 M5'));
});
test("ara kind: son örnek delikler arası boşta yolda → sonraki kontür", () => {
  const p = interpret(holes);
  const s = circle(-15, 15, 3, 0, 1000);
  for (let k = 0; k < 6; k++) s.push([1050 + k * 50, 'Run', -25 - 2 * k, 15, 10, null]);
  const st = locateStop(p, s, { stopAt: s.at(-1)[0] + 50 });
  assert.equal(st.kind, 'between');
  assert.equal(st.contour, 1);
  const r = buildResume(holes, p, st, 'point', { fileName: 'd' });
  assert.match(r.text, /^; DEVAM: d kontür 2, satır 27/);
  assert.deepEqual(r.startXY, [-45, 15]);
});
test('güvenli yükseklikte boşta geçiş, kesilmemiş deliğin çizgisi üzerinde durursa kesim sayılmaz', () => {
  const p = interpret(holes);
  const s = circle(-15, 15, 3, 0, 1000);
  // Z10'da 2. deliğin sağ kenarına (-42,15) kadar boşta gidiş
  for (let k = 0; k <= 6; k++) s.push([1050 + k * 50, 'Run', -24 - 3 * k, 15, 10, null]);
  const st = locateStop(p, s, { stopAt: s.at(-1)[0] + 50 });
  assert.equal(st.kind, 'between');
  assert.equal(st.contour, 1);
});
// ---- inceleme turu 1 ----
const arcS = (cx, cy, r, t0, n, frac, z = 1.5) => {
  const o = [];
  for (let k = 0; k <= n; k++) {
    const a = -Math.PI / 2 + (2 * Math.PI * frac * k) / n;
    o.push([t0 + 50 * k, 'Run', cx + r * Math.cos(a), cy + r * Math.sin(a), z, null]);
  }
  return o;
};
function longFile() {
  const g = ['G21', 'G90'];
  for (let c = 0; c < 4; c++) {
    const x0 = c * 100;
    g.push('G0 Z10', 'G0 X' + x0 + ' Y0', 'G91', 'G38.2 Z-50 F300', 'G90', 'G10 L20 P1 Z-2', 'G0 Z3.8', 'M3 S1000', 'G4 P1', 'G1 Z1.5 F2000');
    for (let k = 1; k <= 200; k++) g.push('G1 X' + (x0 + k * 0.25) + ' Y0');
    g.push('M5', 'G0 Z10');
  }
  return g.join('\n');
}
test('uzun kopukluktan (30 s) sonra izleme yeniden kurulur: doğru kontür', () => {
  const p = interpret(longFile());
  const s = []; let t = 0;
  for (let k = 0; k <= 50; k += 2) { s.push([t, 'Run', k * 0.25, 0, 1.5, null]); t += 50; }
  t += 30000; // kontür 0..2 bu arada kesildi
  for (let k = 0; k <= 100; k += 2) { s.push([t, 'Run', 300 + k * 0.25, 0, 1.5, null]); t += 50; }
  const st = locateStop(p, s, { stopAt: t });
  assert.equal(st.kind, 'cut'); assert.equal(st.contour, 3);
  assert.ok(Math.abs(st.point[0] - 325) < 1e-6);
});
test('kopukluktan sonra izleme kurulamazsa unknown, gapOk false', () => {
  const p = interpret(longFile());
  const s = []; let t = 0;
  for (let k = 0; k <= 50; k += 2) { s.push([t, 'Run', k * 0.25, 0, 1.5, null]); t += 50; }
  t += 30000;
  s.push([t, 'Run', 350, 40, 10, null], [t + 50, 'Run', 350, 40, 10, null]); // yolun dışında
  const st = locateStop(p, s, { stopAt: t + 100 });
  assert.equal(st.kind, 'unknown'); assert.equal(st.contour, 0); assert.equal(st.gapOk, false);
});
test('kopukluktan sonra tek örnek yetmez (iki ardışık örnek gerekir)', () => {
  const p = interpret(longFile());
  const s = []; let t = 0;
  for (let k = 0; k <= 50; k += 2) { s.push([t, 'Run', k * 0.25, 0, 1.5, null]); t += 50; }
  t += 30000;
  s.push([t, 'Run', 310, 0, 1.5, null]);
  assert.equal(locateStop(p, s, { stopAt: t + 50 }).kind, 'unknown');
});
test('aynı XY tekrarında kopukluktan sonra: sd yoksa unknown, sd varsa doğru kopya', () => {
  const one = ['G0 Z10', 'G0 X0 Y0', 'G91', 'G38.2 Z-50 F300', 'G90', 'G10 L20 P1 Z-2', 'G0 Z3.8', 'M3 S1000', 'G4 P1', 'G1 Z1.5 F2000'];
  for (let k = 1; k <= 40; k++) one.push('G1 X' + k + ' Y0');
  one.push('M5');
  const pad = Array.from({ length: 300 }, () => '; ' + 'x'.repeat(58)); // ~18 KB ara
  const p = interpret(['G21', 'G90', ...one, ...pad, ...one, 'G0 Z10'].join('\n'));
  const mk = (sd) => {
    const s = [[0, 'Run', 0, 0, 1.5, sd === null ? null : 1], [50, 'Run', 1, 0, 1.5, sd === null ? null : 2]];
    let t = 30050;
    for (let x = 20; x <= 24; x++) { s.push([t, 'Run', x, 0, 1.5, sd]); t += 50; }
    return locateStop(p, s, { stopAt: t });
  };
  assert.equal(mk(null).kind, 'unknown');      // iki kopya ayırt edilemez
  let st = mk(99);
  assert.equal(st.kind, 'cut'); assert.equal(st.contour, 1);
  st = mk(5);
  assert.equal(st.kind, 'cut'); assert.equal(st.contour, 0);
});
test('düşük güvenli Z (5), sıra 1-3-2: 3. deliğin üstünden geçiş izlemeyi bozmaz', () => {
  const src = holes.split('\n');
  const txt = [...src.slice(0, 28), ...src.slice(45), ...src.slice(28, 45)].join('\n').replace(/G0 Z10/g, 'G0 Z5');
  const p = interpret(txt);
  const s = arcS(-15, 15, 3, 0, 20, 1);
  let t = s.at(-1)[0];
  for (let k = 0; k <= 21; k++) s.push([t + 50 * (k + 1), 'Run', -12 - 3 * k, 15, 5, null]); // 2. deliğin üstünden
  t = s.at(-1)[0];
  s.push(...arcS(-75, 15, 3, t + 50, 20, 0.5));
  const st = locateStop(p, s, { stopAt: s.at(-1)[0] + 50 });
  assert.equal(st.kind, 'cut'); assert.equal(st.contour, 1); // dosyada 2. sıradaki delik X-75
  assert.equal(p.lines[st.line].contour, 1);
});
test('güvenli Z kesim yüksekliğine yakınsa: sıra dışı kontüre giriş için ileri doğru iki örnek gerekir', () => {
  const src = holes.split('\n');
  const txt = [...src.slice(0, 28), ...src.slice(45), ...src.slice(28, 45)].join('\n').replace(/G0 Z10/g, 'G0 Z1.5');
  const p = interpret(txt);
  const s = arcS(-15, 15, 3, 0, 20, 1);
  let t = s.at(-1)[0];
  for (let k = 0; k <= 21; k++) s.push([t + 50 * (k + 1), 'Run', -12 - 3 * k, 15, 1.5, null]);
  t = s.at(-1)[0];
  s.push(...arcS(-75, 15, 3, t + 50, 20, 0.5));
  const st = locateStop(p, s, { stopAt: s.at(-1)[0] + 50 });
  assert.equal(st.kind, 'cut'); assert.equal(st.contour, 1);
});
test('yarım kontür, son örnek kaldırılmış torç: aynı kontür (atlanmaz)', () => {
  const p = interpret(holes);
  let s = arcS(-15, 15, 3, 0, 10, 0.5); const t = s.at(-1)[0];
  s.push([t + 50, 'Hold', -15, 18, 8, null]);
  let st = locateStop(p, s, { stopAt: t + 100 });
  assert.equal(st.kind, 'between'); assert.equal(st.contour, 0);
  s = arcS(-15, 15, 3, 0, 10, 0.5);
  s.push([t + 50, 'Run', -15, 20.5, 1.5, null]); // yoldan 2.5 mm dışarıda
  st = locateStop(p, s, { stopAt: t + 100 });
  assert.equal(st.kind, 'between'); assert.equal(st.contour, 0);
});
test('baştaki G10 L20 devam dosyasında çalıştırılmaz', () => {
  const t = 'G21\nG90\nG10 L20 P1 X0 Y0\nG0 Z10\nG0 X0 Y0\nG91\nG38.2 Z-50 F300\nG90\nG10 L20 P1 Z-2\nG0 Z3.8\nM3 S1000\nG4 P1\nG1 X10 Z1.5 F2000\nG1 X20\nM5\nG0 Z10\n';
  const p = interpret(t);
  for (const mode of ['contour', 'point']) {
    const r = buildResume(t, p, { kind: 'cut', contour: 0, line: 13, point: [15, 0], fraction: 0.5, gapOk: true }, mode, { fileName: 'x' });
    const out = r.text.split('\n');
    const head = out.slice(0, out.indexOf('G0 Z10'));
    assert.deepEqual(head.slice(1), ['G21', 'G90', '; DEVAM: atlandı: G10 L20 P1 X0 Y0', 'G90']);
    assert.ok(r.text.includes('G10 L20 P1 Z-2')); // kontürün kendi prob ofseti kalır
  }
});
test('örnek yoksa unknown', () => {
  const p = interpret(holes);
  const st = locateStop(p, [], { stopAt: 1000 });
  assert.equal(st.kind, 'unknown'); assert.equal(st.contour, null); assert.equal(st.gapOk, false);
});
test('Run/Hold dışındaki örnekler sayılmaz; tek örnekle gapOk false', () => {
  const p = interpret(holes);
  const s = [[0, 'Idle', -15, 12, 1.5, null], [50, 'Run', -12, 15, 1.5, null]];
  const st = locateStop(p, s, { stopAt: 100 });
  assert.equal(st.kind, 'cut'); assert.equal(st.contour, 0); assert.equal(st.line, 21);
  assert.equal(st.gapOk, false);
});
test('kesim noktası, satır ilerlemesi ve exact', () => {
  const p = interpret(holes);
  const s = [[0, 'Run', -15, 12, 1.5, null], [50, 'Run', -12.1, 15, 1.5, null], [100, 'Hold', -12.1, 15, 1.5, null]];
  const st = locateStop(p, s, { stopAt: 150, exact: true });
  assert.equal(st.kind, 'cut'); assert.equal(st.line, 21);
  assert.ok(Math.abs(st.fraction - 0.5) < 1e-9);
  assert.ok(Math.abs(st.point[0] - -12) < 1e-9 && Math.abs(st.point[1] - 15) < 1e-9);
  assert.equal(st.exact, true); assert.equal(st.gapOk, true);
});
test('tanınmayan kontürde noktadan devam kapalı ve kontür başına düşer', () => {
  const t = 'G90\nG0 Z10\nG0 X0 Y0\nM3 S1000\nG1 X10 F1000\nG1 X20\nM5\nG0 Z10\n';
  const p = interpret(t);
  const st = { kind: 'cut', contour: 0, line: 5, point: [15, 0], fraction: 0.5, gapOk: true };
  assert.equal(canResumeAtPoint(p, st), false);
  const r = buildResume(t, p, st, 'point', { fileName: 'x' });
  assert.equal(r.text, buildResume(t, p, st, 'contour', { fileName: 'x' }).text);
});
test('noktadan devam koşulları', () => {
  const p = interpret(holes);
  assert.equal(canResumeAtPoint(p, { kind: 'cut', contour: 0, gapOk: true }), true);
  assert.equal(canResumeAtPoint(p, { kind: 'cut', contour: 0, gapOk: false }), false);
  assert.equal(canResumeAtPoint(p, { kind: 'between', contour: 1, gapOk: true }), false);
});

// ---- Son düzeltme dalgası ----
import { resumeBlockReason } from '../www/js/gcode/resume.js';

test('göreli başlangıçlı dosya: iki kipte de devam reddedilir', () => {
  const rel = 'G21\nG91\nG0 X10 Y10\nG38.2 Z-15 F250\nG10 L20 P1 Z-1.3\nG0 Z3.8\nM3 S1000\nG4 P0.5\nG1 X20 F2000\nG1 Y20\nM5\nG0 Z5\nG0 X50\nG38.2 Z-15 F250\nG10 L20 P1 Z-1.3\nG0 Z3.8\nM3 S1000\nG4 P0.5\nG1 X20 F2000\nM5\n';
  const p = interpret(rel);
  for (const c of [0, 1]) {
    assert.match(resumeBlockReason(p, c), /göreli/);
    for (const mode of ['contour', 'point']) {
      assert.throws(() => buildResume(rel, p, { kind: 'between', contour: c, line: null }, mode), /göreli/);
    }
    assert.equal(canResumeAtPoint(p, { kind: 'cut', contour: c, line: 8, point: [0, 0], gapOk: true }), false);
  }
});

test('kontür başına göreli boşta geçiş (G91 G0 X50): o kontürden devam reddedilir', () => {
  const t = 'G21\nG90\nG0 Z10\nG0 X0 Y0\nG91\nG38.2 Z-15 F250\nG90\nG10 L20 P1 Z-1.3\nG0 Z3.8\nM3 S1000\nG4 P0.5\nG1 X10 Y0 F2000\nM5\nG0 Z10\nG91 G0 X50\nG90\nG91\nG38.2 Z-15 F250\nG90\nG10 L20 P1 Z-1.3\nG0 Z3.8\nM3 S1000\nG4 P0.5\nG1 X70 Y0 F2000\nM5\n';
  const p = interpret(t);
  assert.equal(resumeBlockReason(p, 0), null);
  assert.doesNotThrow(() => buildResume(t, p, { kind: 'between', contour: 0 }, 'contour'));
  assert.throws(() => buildResume(t, p, { kind: 'between', contour: 1 }, 'contour'), /göreli/);
  assert.match(resumeBlockReason(p, 1), /G91/);
});

test('noktadan devam: delme ile devam satırı arasındaki M/S/F satırları korunur', () => {
  const t = 'G21\nG90\nG0 Z10\nG0 X0 Y0\nG91\nG38.2 Z-50 F300\nG90\nG10 L20 P1 Z-2\nG0 Z3.8\nM3 S1000\nG4 P1\nG1 X10 Z1.5 F2000\nM64 P1\nS900\nG1 X20\nG1 X30\nM5\nG0 Z10\n';
  const p = interpret(t);
  const L = lineOf(p, 'G1 X30');
  const r = buildResume(t, p, { kind: 'cut', contour: 0, line: L, point: [25, 0], fraction: 0.5, gapOk: true }, 'point', { fileName: 'x' });
  const out = r.text.split('\n');
  const d = out.indexOf('G4 P1');
  const g = out.findIndex((l) => l.startsWith('G1 Z1.5'));
  assert.ok(d > 0 && g > d);
  assert.deepEqual(out.slice(d + 1, g), ['M64 P1', 'S900']);
  assert.match(out[g + 1], /^G1 X30 Y0 Z1\.5 F2000/);
});
