import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cardText } from '../www/js/gcode/card-text.js';
import { interpret } from '../www/js/gcode/interp.js';
import { findParams } from '../www/js/gcode/params.js';
import { dryRunText } from '../www/js/gcode/dryrun.js';
import { needsConfirm } from '../www/js/macros/macros.js';

test('cardText: yorumlar atılır, satır sayısı ve komutlar aynı kalır', () => {
  const src = ['G21 ; mm', '; Plazma rampali giris, dik inis yerine: G1 F300 Z1.5000', 'G1 X1 (not) Y2 ; son', '', '(yalniz yorum)', 'M3S1000; Tool On'].join('\n');
  assert.deepEqual(cardText(src).split('\n'), ['G21', '', 'G1 X1 Y2', '', '', 'M3S1000']);
  assert.equal(cardText(null), null);
  assert.equal(cardText('G0 X1\r\nG0 X2 ; a\r\n'), 'G0 X1\nG0 X2\n');
});

for (const f of ['isofix.gcode', 'delik-testi.gcode', 'uc-sekil.nc']) {
  test(`cardText ${f}: hiç yorum kalmaz; yol, ayar grupları ve kuru kesim aynı çalışır`, () => {
    const text = readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8');
    const out = cardText(text);
    assert.doesNotMatch(out, /[;()]/);
    assert.equal(out.split('\n').length, text.split(/\r?\n/).length);
    const a = interpret(text); const b = interpret(out);
    const mv = (p) => p.lines.filter((l) => l.motion).map((l) => [l.index, l.motion, l.to, l.feed]);
    assert.deepEqual(mv(b), mv(a));
    assert.equal(b.contours.length, a.contours.length);
    const g = (t, p) => Object.fromEntries(Object.entries(findParams(t, p).groups).map(([k, v]) => [k, v.map((x) => x.value)]));
    assert.deepEqual(g(out, b), g(text, a));
    assert.equal(needsConfirm(dryRunText(out)), false);
  });
}
