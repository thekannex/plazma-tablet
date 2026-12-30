import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calText, calPoints, zSwing, swingText, parseCalLength, parseVolts, CAL_MARGIN } from '../www/js/gcode/thc-cal.js';
import { interpret } from '../www/js/gcode/interp.js';
import { findParams } from '../www/js/gcode/params.js';
import { zeroCorner } from '../www/js/job/precheck.js';
import { dryRunText } from '../www/js/gcode/dryrun.js';
import { needsConfirm } from '../www/js/macros/macros.js';

const R = { name: '4 mm', amps: 58, pierceZ: 2, pierceDelay: 0.5, cutZ: 1, cutFeed: 2500 };

test('calText düz çizgi: reçete değerleri tanınır, prob F60 / ofset 2, yol X− yönünde, sıfır köşesi fr', () => {
  const text = calText({ recipe: R, shape: 'line', length: 200 });
  const p = interpret(text);
  const g = findParams(text, p).groups;
  const one = (k) => g[k].map((x) => x.value);
  assert.deepEqual(one('cutFeed'), [2500]);
  assert.deepEqual(one('cutZ'), [1]);
  assert.deepEqual(one('pierceZ'), [2]);
  assert.deepEqual(one('pierceDelay'), [0.5]);
  assert.deepEqual(one('probeFeed'), [60]);
  assert.deepEqual(one('safeZ'), [10]);
  assert.equal(g.headOffset.length, 1);
  assert.match(text, /G10 L20 P1 Z-2;/);
  assert.deepEqual([p.bounds.min[0], p.bounds.max[0]], [-205, -5]);
  assert.deepEqual([p.bounds.min[1], p.bounds.max[1]], [5, 5]);
  assert.equal(zeroCorner(text, p.bounds).code, 'fr');
  assert.ok(text.indexOf('M3 S0') > text.indexOf('M3S1000'));
  assert.match(text.trimEnd(), /G0 Z10$/);
  assert.doesNotMatch(text, /M5/);
});

test('calText kare: dört kenar, başladığı noktada biter, alan kenardan 5 mm içeride', () => {
  const text = calText({ recipe: R, shape: 'square', length: 50 });
  const p = interpret(text);
  assert.deepEqual(p.bounds.min.slice(0, 2), [-55, 5]);
  assert.deepEqual(p.bounds.max.slice(0, 2), [-5, 55]);
  const pts = calPoints('square', 50);
  assert.equal(pts.length, 5);
  assert.deepEqual(pts[0], pts[4]);
  assert.deepEqual(pts[0], [-CAL_MARGIN, CAL_MARGIN]);
  assert.equal((text.match(/^G1 /gm) ?? []).length, 4);
  assert.throws(() => calText({ recipe: R, shape: 'daire', length: 50 }));
});

test('calText kuru kesime çevrilebilir: yalnız torç kalkar', () => {
  const text = calText({ recipe: R, shape: 'line', length: 100 });
  const dry = dryRunText(text);
  assert.equal(needsConfirm(dry), false);
  assert.match(dry, /^G38\.2 Z-50 F60/m); // prob kalır
});

test('parseCalLength / parseVolts: aralık ve biçim', () => {
  assert.equal(parseCalLength('line', '200'), 200);
  assert.equal(parseCalLength('line', '49'), null);
  assert.equal(parseCalLength('line', '1001'), null);
  assert.equal(parseCalLength('square', '50,5'), 50.5);
  assert.equal(parseCalLength('square', '301'), null);
  assert.equal(parseCalLength('square', 'abc'), null);
  assert.equal(parseVolts(''), undefined);
  assert.equal(parseVolts(' 44 '), 44);
  assert.equal(parseVolts('49,5'), 49.5);
  for (const bad of ['29', '171', '-44', '4e1', 'x']) assert.equal(parseVolts(bad), null, bad);
});

// örnek üretici: prob + iniş (XY sabit), çizgi boyunca kesim, sonda geri çekilme
function cut(zOf) {
  const s = [[0, 'Run', -5, 5, 10, 0], [1, 'Run', -5, 5, 4, 0], [2, 'Run', -5, 5, 2, 0]];
  for (let i = 1; i <= 20; i++) s.push([2 + i, 'Run', -5 - i * 10, 5, zOf(i), 50]);
  s.push([30, 'Run', -205, 5, 6, 99], [31, 'Idle', -205, 5, 10, null]);
  return s;
}

test('zSwing: yalnız XY ilerleyen, delmeden uzak Run örnekleri; prob, iniş ve geri çekilme sayılmaz', () => {
  const flat = zSwing(cut(() => 1), { start: [-5, 5] });
  assert.deepEqual(flat, { n: 20, min: 1, max: 1, range: 0, mean: 1 });
  const wavy = zSwing(cut((i) => (i % 2 ? 1.4 : 1.8)), { start: [-5, 5] });
  assert.equal(wavy.min, 1.4);
  assert.equal(wavy.max, 1.8);
  assert.equal(wavy.range, 0.4);
  assert.equal(wavy.mean, 1.6);
  // delmeye yakın ilk örnek (lead) atılır
  assert.equal(zSwing(cut((i) => (i === 1 ? 9 : 1)), { start: [-5, 5], lead: 15 }).max, 1);
  assert.equal(zSwing([], { start: [0, 0] }), null);
  assert.equal(zSwing(cut(() => 1).slice(0, 5), { start: [-5, 5] }), null);
  assert.equal(zSwing([[0, 'Run', null, null, null, 0], 'x', null], { start: [0, 0] }), null);
});

test('swingText: sabit Z, uygun hedef, yüksek / düşük hedef, kayıt yok', () => {
  assert.match(swingText(null, 1), /hesaplanamadı/);
  assert.match(swingText({ n: 20, min: 1, max: 1, range: 0, mean: 1 }, 1), /Z sabit kaldı/);
  assert.match(swingText({ n: 20, min: 0.9, max: 1.3, range: 0.4, mean: 1.1 }, 1), /uygun görünüyor/);
  assert.match(swingText({ n: 20, min: 1.5, max: 2.1, range: 0.6, mean: 1.8 }, 1), /0,8 mm yukarı çekti: hedef voltaj yüksek/);
  assert.match(swingText({ n: 20, min: 0.2, max: 0.8, range: 0.6, mean: 0.5 }, 1), /aşağı indirdi: hedef voltaj düşük/);
});
