import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret } from '../www/js/gcode/interp.js';
import { rotateJob } from '../www/js/gcode/rotate.js';
import { buildJob } from '../www/js/job/pipeline.js';

const read = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');
const nest = { count: 1, gap: 10, margin: 10, sheetW: 1000, sheetH: 1000, corner: 'fl', orient: 0 };

test('adet 1 ve açı 0: metin aynen', () => {
  const t = read('uc-sekil.nc');
  const j = buildJob({ text: t, nest, deg: 0 });
  assert.equal(j.text, t);
  assert.equal(j.error, null);
  assert.equal(j.blocked, null);
  assert.equal(j.count, 1);
  assert.equal(j.program.contours.length, interpret(t).contours.length);
});

test('soğutmalı kesim: sıra ve bekleme işe geçer; adet 1 de yok sayılır', () => {
  const t = read('uc-sekil.nc');
  const j = buildJob({ text: t, nest: { ...nest, count: 3, order: 'skip', waitSec: 8 }, deg: 0 });
  assert.equal(j.error, null);
  assert.equal((j.text.match(/^G4 P8 /gm) || []).length, 2);
  const one = buildJob({ text: t, nest: { ...nest, count: 1, order: 'skip', waitSec: 8 }, deg: 0 });
  assert.equal(one.text, t);
});

test('adet 3: kontür sayısı üç katı', () => {
  const t = read('uc-sekil.nc');
  const n = interpret(t).contours.length;
  const j = buildJob({ text: t, nest: { ...nest, count: 3 }, deg: 0 });
  assert.equal(j.error, null);
  assert.equal(j.count, 3);
  assert.equal(j.program.contours.length, 3 * n);
  assert.equal(j.fits, true);
  assert.ok(j.max >= 3);
});

test('adet 3 + G91 dosya: blocked dolu, metin girdi', () => {
  const t = 'G21\nG90\nG0 X10 Y10\nM3 S1000\nG91\nG1 X10\nG1 Y10\nG90\nM5\nM30\n';
  const j = buildJob({ text: t, nest: { ...nest, count: 3 }, deg: 0 });
  assert.ok(j.blocked && typeof j.blocked === 'string');
  assert.equal(j.text, t);
  assert.equal(j.count, 3);
});

test('açı 1 derece: rotateJob uygulanmış', () => {
  const t = read('uc-sekil.nc');
  const j = buildJob({ text: t, nest, deg: 1 });
  assert.equal(j.error, null);
  assert.equal(j.text, rotateJob(t, interpret(t), 1));
  assert.notEqual(j.text, t);
});

test('açı + adet: önce dizilim sonra döndürme', () => {
  const t = read('uc-sekil.nc');
  const n2 = buildJob({ text: t, nest: { ...nest, count: 2 }, deg: 0 });
  const j = buildJob({ text: t, nest: { ...nest, count: 2 }, deg: 2 });
  assert.equal(j.text, rotateJob(n2.text, interpret(n2.text), 2));
});

test('sığmayan adet: fits false, error dolu, metin girdi', () => {
  const t = read('uc-sekil.nc');
  const j = buildJob({ text: t, nest: { ...nest, count: 5000 }, deg: 0 });
  assert.equal(j.fits, false);
  assert.match(j.error, /en çok \d+ adet sığar/);
  assert.equal(j.text, t);
  assert.ok(j.max > 0 && j.max < 5000);
});

test('2 MB aşımı: error dolu, throw yok', () => {
  const t = read('uc-sekil.nc');
  const j = buildJob({ text: t, nest: { ...nest, count: 40000, sheetW: 100000, sheetH: 100000, gap: 0, margin: 0 }, deg: 0 });
  assert.ok(j.error);
  assert.equal(j.text, t);
});

test('güvenli yükseklik: dosyadaki en büyük değer kopyalar arasına yazılır', () => {
  const t = read('uc-sekil.nc');
  const j = buildJob({ text: t, nest: { ...nest, count: 2 }, deg: 0 });
  assert.match(j.text, /G90 G0 Z10\b/);
});

test('bozuk metin: throw etmez', () => {
  const j = buildJob({ text: 'G20\nG0 X1', nest: { ...nest, count: 2 }, deg: 3 });
  assert.ok(j.error);
});

test('jobProblem: error, blocked, sığmama, yoksa null', async () => {
  const { jobProblem } = await import('../www/js/job/pipeline.js');
  assert.equal(jobProblem(null), null);
  assert.equal(jobProblem({ error: 'a', blocked: 'b', fits: false, max: 2 }), 'a');
  assert.equal(jobProblem({ error: null, blocked: 'b', fits: false, max: 2 }), 'b');
  assert.equal(jobProblem({ error: null, blocked: null, fits: false, max: 2 }), 'Saca en çok 2 adet sığar');
  assert.equal(jobProblem({ error: null, blocked: null, fits: true, max: 9 }), null);
});

test('konturu olmayan dosya, adet 2: blocked (throw yok)', () => {
  const j = buildJob({ text: 'G21\nG90\nG0 Z5\n', nest: { ...nest, count: 2 }, deg: 0 });
  assert.ok(j.blocked);
  assert.equal(j.error, null);
});

test('güvenli yükseklik: birkaç değerin en büyüğü', () => {
  const t = read('uc-sekil.nc').replace('G0 Z10', 'G0 Z25');
  const j = buildJob({ text: t, nest: { ...nest, count: 2 }, deg: 0 });
  assert.equal(j.error, null);
  assert.match(j.text, /G90 G0 Z25\b/);
});

test('güvenli yükseklik yoksa 10', () => {
  const t = read('uc-sekil.nc').replace(/^G0 Z10.*\n/gm, '');
  const j = buildJob({ text: t, nest: { ...nest, count: 2 }, deg: 0 });
  assert.equal(j.error, null);
  assert.match(j.text, /G90 G0 Z10\b/);
});

test('döndürme hatası yakalanır: error dolu, metin girdi', () => {
  const t = 'G21\nG90\nG1 X10 F500\n';
  const j = buildJob({ text: t, nest, deg: 5 });
  assert.ok(j.error);
  assert.equal(j.text, t);
});
