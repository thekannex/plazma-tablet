// Ayarlar sekmesi resimleri: her ayarın kendi resmi var, geçerli SVG, yazı yok
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PARAM_KINDS } from '../www/js/gcode/params.js';
import { PARAM_ICONS } from '../www/js/ui/param-icons.js';

test('her ayarın ayrı bir resmi var', () => {
  for (const k of PARAM_KINDS) assert.ok(PARAM_ICONS[k], k + ' resmi yok');
  assert.deepEqual(Object.keys(PARAM_ICONS).sort(), [...PARAM_KINDS].sort());
  assert.equal(new Set(Object.values(PARAM_ICONS)).size, PARAM_KINDS.length, 'iki ayar aynı resmi kullanıyor');
});

test('resimler geçerli, yazısız SVG; sayılar bozuk değil', () => {
  for (const [k, s] of Object.entries(PARAM_ICONS)) {
    assert.match(s, /^<svg viewBox="0 0 64 48"[^>]*>[\s\S]*<\/svg>$/, k);
    assert.doesNotMatch(s, /<text|NaN|undefined/, k);
  }
});
