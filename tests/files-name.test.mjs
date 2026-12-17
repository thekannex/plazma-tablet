import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isGcodeName } from '../www/js/ui/files.js';

test('G-code uzantıları kabul edilir (büyük/küçük harf fark etmez)', () => {
  for (const n of ['isofix.gcode', 'parca.NC', 'a.ngc', 'b.tap', 'c.txt', 'isofix braket.GCode']) {
    assert.equal(isGcodeName(n), true, n);
  }
});

test('başka dosyalar reddedilir', () => {
  for (const n of ['isofix.pdf', 'isofixv3.dxf', 'uygulama.apk', 'gcode', '', null, 'nc.', 'x.gcode.zip']) {
    assert.equal(isGcodeName(n), false, String(n));
  }
});
