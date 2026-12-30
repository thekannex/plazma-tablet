import { test } from 'node:test';
import assert from 'node:assert/strict';
import { thumbGeom, scrollForThumb } from '../www/js/ui/scrollbar.js';

test('sayfa sığıyorsa tutamak yok', () => {
  assert.equal(thumbGeom({ viewH: 300, contentH: 300, scrollTop: 0, trackH: 300 }), null);
});

test('tutamak boyu görünen orana göre, konumu kaydırmaya göre', () => {
  const g = { viewH: 200, contentH: 800, trackH: 200 };
  assert.deepEqual(thumbGeom({ ...g, scrollTop: 0 }), { height: 60, top: 0 }); // en az 60 px: parmakla tutulabilsin
  assert.deepEqual(thumbGeom({ ...g, scrollTop: 300 }), { height: 60, top: 70 });
  assert.deepEqual(thumbGeom({ ...g, scrollTop: 600 }), { height: 60, top: 140 });
});

test('tutamak konumundan kaydırma konumu, sınırların dışına taşmadan', () => {
  const g = { viewH: 200, contentH: 800, trackH: 200 };
  assert.equal(scrollForThumb({ ...g, top: 70 }), 300);
  assert.equal(scrollForThumb({ ...g, top: -50 }), 0);
  assert.equal(scrollForThumb({ ...g, top: 999 }), 600);
});
