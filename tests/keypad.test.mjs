import { test } from 'node:test';
import assert from 'node:assert/strict';
import { padStart, padKey } from '../www/js/ui/keypad.js';

const D = { decimal: true, negative: false };
const N = { decimal: true, negative: true };
const I = { decimal: false, negative: false };
const run = (start, keys, o = D) => keys.reduce((s, k) => padKey(s, k, o), padStart(start)).text;

test('padStart: noktalı değer virgülle gösterilir, ilk tuş değeri değiştirir', () => {
  assert.deepEqual(padStart('3.8'), { text: '3,8', fresh: true });
  assert.equal(run('3.8', ['2']), '2');
  assert.equal(run('3.8', ['2', '5']), '25');
});

test('padKey: geri silme ilk tuşta mevcut değeri düzenler', () => {
  assert.equal(run('3.8', ['back']), '3,');
  assert.equal(run('3.8', ['back', 'back', 'back']), '');
});

test('padKey: virgül yalnız bir kez, boşken 0, eklenir; tam sayı alanında yok', () => {
  assert.equal(run('', ['1', ',', '5', ',', '2']), '1,52');
  assert.equal(run('7', [',', '5']), '0,5');
  assert.equal(run('', ['1', ','], I), '1');
});

test('padKey: baştaki sıfır silinir, temizle boşaltır', () => {
  assert.equal(run('', ['0', '0', '7']), '7');
  assert.equal(run('', ['0', ',', '0', '5']), '0,05');
  assert.equal(run('123', ['clear']), '');
});

test('padKey: eksi yalnız izin varsa, ilk tuşta mevcut değerin işaretini çevirir', () => {
  assert.equal(run('-2', ['sign'], N), '2');
  assert.equal(run('2.3', ['sign'], N), '-2,3');
  assert.equal(run('2.3', ['sign'], D), '2,3');
  assert.equal(run('', ['sign', '5'], N), '-5');
});

test('padKey: en çok 9 karakter', () => {
  assert.equal(run('', '1234567890123'.split('')), '123456789');
});
