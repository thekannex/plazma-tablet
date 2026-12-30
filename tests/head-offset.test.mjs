import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret } from '../www/js/gcode/interp.js';
import { withMachineHeadOffset, applyParams } from '../www/js/gcode/params.js';

const text = readFileSync(new URL('./fixtures/isofix.gcode', import.meta.url), 'utf8');
const program = interpret(text);
const offsets = (t) => [...t.matchAll(/G10\s*L20[^\n;]*Z(-?[\d.]+)/g)].map((m) => Number(m[1]));

test('withMachineHeadOffset: dosyadaki kafa ofseti makinenin değerine çevrilir', () => {
  const file = [...new Set(offsets(text))];
  assert.ok(file.length >= 1 && !file.includes(-2.5));
  const edits = withMachineHeadOffset(text, program, {}, -2.5);
  assert.deepEqual(Object.keys(edits.headOffset), file.map(String));
  const out = applyParams(text, program, edits).text;
  assert.ok(offsets(out).length === offsets(text).length && offsets(out).every((v) => v === -2.5));
});

test('withMachineHeadOffset: değer aynıysa ya da geçersizse düzenleme eklenmez; elle girilen korunur', () => {
  const same = offsets(text)[0];
  assert.deepEqual(withMachineHeadOffset(text, program, {}, same), {});
  assert.deepEqual(withMachineHeadOffset(text, program, {}, NaN), {});
  const manual = { headOffset: { [String(same)]: -1.5 } };
  assert.equal(withMachineHeadOffset(text, program, manual, -2.5).headOffset[String(same)], -1.5);
});
