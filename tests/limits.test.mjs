import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AXIS_QUERIES, parseSettingLine, axesFromSettings, readAxes } from '../www/js/fluidnc/axes.js';
import { checkBounds } from '../www/js/gcode/limits.js';

const AX = { x: { min: 0, max: 1540 }, y: { min: 0, max: 2000 }, z: { min: 0, max: 200 } };

test('pozitif yönde homing aralığı', () => {
  const a = axesFromSettings({ '$/axes/x/max_travel_mm': '1540', '$/axes/x/homing/mpos_mm': '1540', '$/axes/x/homing/positive_direction': 'true',
    '$/axes/y/max_travel_mm': '2000', '$/axes/y/homing/mpos_mm': '0', '$/axes/y/homing/positive_direction': 'false',
    '$/axes/z/max_travel_mm': '200', '$/axes/z/homing/mpos_mm': '200', '$/axes/z/homing/positive_direction': 'true' });
  assert.deepEqual(a.x, { min: 0, max: 1540 });
  assert.deepEqual(a.y, { min: 0, max: 2000 });
});
test('1/0 mantıksal değerleri ve eksik ayar', () => {
  const a = axesFromSettings({ '$/axes/x/max_travel_mm': '100', '$/axes/x/homing/mpos_mm': '100', '$/axes/x/homing/positive_direction': '1',
    '$/axes/y/max_travel_mm': '50', '$/axes/y/homing/mpos_mm': '0', '$/axes/y/homing/positive_direction': '0',
    '$/axes/z/max_travel_mm': '20', '$/axes/z/homing/mpos_mm': '0' });
  assert.deepEqual(a.x, { min: 0, max: 100 });
  assert.deepEqual(a.y, { min: 0, max: 50 });
  assert.equal(a.z, null);
});
test('ayar satırı ayrıştırma', () => {
  assert.deepEqual(parseSettingLine('$/axes/x/max_travel_mm=1540.000'), { key: '$/axes/x/max_travel_mm', value: '1540.000' });
  assert.equal(parseSettingLine('ok'), null);
});
test('taşan kenar bildirilir', () => {
  const r = checkBounds({ min: [-100, 0], max: [0, 50] }, [50, 10, 0], AX);
  assert.equal(r.ok, false);
  assert.deepEqual(r.over, [{ axis: 'x', side: 'min', by: 50 }]);
  assert.equal(checkBounds({ min: [-40, 0], max: [0, 50] }, [50, 10, 0], AX).ok, true);
});
test('her taşan kenar sırayla, 1 ondalık', () => {
  const r = checkBounds({ min: [-60.04, -20], max: [1500, 1995.25] }, [10, 20, 0], AX);
  assert.deepEqual(r.over, [
    { axis: 'x', side: 'min', by: 50 },
    { axis: 'y', side: 'max', by: 15.3 },
  ]);
});
test('tam kenara değen iş sığar', () => {
  assert.equal(checkBounds({ min: [0, 0], max: [1540, 2000] }, [0, 0, 0], AX).ok, true);
});
test('x-max ve y-min taşması', () => {
  const r = checkBounds({ min: [0, -5], max: [1600, 10] }, [0, 0, 0], AX);
  assert.deepEqual(r.over, [{ axis: 'x', side: 'max', by: 60 }, { axis: 'y', side: 'min', by: 5 }]);
});

// Sahte oturum: sendLine asenkron yanıt verir
function fakeSession(values, { silent = false } = {}) {
  const conn = new EventTarget();
  const emit = (d) => conn.dispatchEvent(new CustomEvent('line', { detail: d }));
  return {
    conn,
    sendLine(line) {
      if (silent) return true;
      setTimeout(() => {
        const v = values[line];
        if (v !== undefined) emit({ type: 'other', text: `${line}=${v}` });
        emit({ type: 'ok' });
      }, 1);
      return true;
    },
  };
}
test('readAxes: karttan okur', async () => {
  const vals = {};
  for (const [ax, t, m, p] of [['x', 1540, 1540, 'true'], ['y', 2000, 0, 'false'], ['z', 200, 200, 'true']]) {
    vals[`$/axes/${ax}/max_travel_mm`] = t.toFixed(3);
    vals[`$/axes/${ax}/homing/mpos_mm`] = m.toFixed(3);
    vals[`$/axes/${ax}/homing/positive_direction`] = p;
  }
  assert.equal(AXIS_QUERIES.length, 9);
  const a = await readAxes(fakeSession(vals));
  assert.deepEqual(a.x, { min: 0, max: 1540 });
  assert.deepEqual(a.y, { min: 0, max: 2000 });
  assert.deepEqual(a.z, { min: 0, max: 200 });
});
test('readAxes: yanıt yoksa zaman aşımı → null', async () => {
  assert.equal(await readAxes(fakeSession({}, { silent: true }), { timeoutMs: 30 }), null);
});
