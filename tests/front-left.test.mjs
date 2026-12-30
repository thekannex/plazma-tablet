// "Tablanın köşesi" iş sıfırı: makine alanının seçili sac köşesi (torç gitmeden, G10 L2)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cornerZeroLine, axesFromSettings } from '../www/js/fluidnc/axes.js';
import { createUsbSession } from '../www/js/fluidnc/usb-connection.js';
import { FakeSerial } from '../www/js/dev/fake-serial.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('zaman aşımı');
    await sleep(5);
  }
};

// Kullanıcının makinesi: Home sağ önde; alan −X ve +Y yönünde
const REAL = axesFromSettings({
  '$/axes/x/max_travel_mm': '1750', '$/axes/x/homing/mpos_mm': '0', '$/axes/x/homing/positive_direction': 'true',
  '$/axes/y/max_travel_mm': '3150', '$/axes/y/homing/mpos_mm': '0', '$/axes/y/homing/positive_direction': 'false',
  '$/axes/z/max_travel_mm': '100', '$/axes/z/homing/mpos_mm': '0', '$/axes/z/homing/positive_direction': 'true',
});

test('sağ ön köşe: Home köşesi (X en büyük, Y en küçük), Z dokunulmaz', () => {
  assert.equal(cornerZeroLine(REAL, 'fr'), 'G10 L2 P1 X0 Y0');
});

test('diğer köşeler', () => {
  assert.equal(cornerZeroLine(REAL, 'fl'), 'G10 L2 P1 X-1750 Y0');
  assert.equal(cornerZeroLine(REAL, 'rl'), 'G10 L2 P1 X-1750 Y3150');
  assert.equal(cornerZeroLine(REAL, 'rr'), 'G10 L2 P1 X0 Y3150');
});

test('kesirli değerler kısa yazılır', () => {
  assert.equal(cornerZeroLine({ x: { min: -1540.5, max: 0 }, y: { min: 12.25, max: 2000 } }, 'fl'), 'G10 L2 P1 X-1540.5 Y12.25');
});

test('makine alanı ya da köşe bilinmiyorsa komut yok', () => {
  assert.equal(cornerZeroLine(null, 'fr'), null);
  assert.equal(cornerZeroLine({ x: { min: 0, max: 1 }, y: null }, 'fr'), null);
  assert.equal(cornerZeroLine(REAL, 'xx'), null);
});

test('sanal kart elle verilen G0 hareketini uygular (XY sıfıra git, göreli Z)', async () => {
  const fake = new FakeSerial();
  fake.mpos = [-500, 700, -20];
  fake.wco = [-100, 100, -40];
  const s = createUsbSession(() => fake);
  await s.open();
  try {
    await until(() => s.live);
    assert.ok(s.sendLine('G90 G0 X0 Y0'));
    await until(() => fake.mpos[0] === -100);
    assert.deepEqual(fake.mpos, [-100, 100, -20]);
    assert.ok(s.sendLine('G91 G0 Z10'));
    await until(() => fake.mpos[2] === -10);
    assert.ok(s.sendLine('G90'));
    assert.ok(s.sendLine('G0 Z0'));
    await until(() => fake.mpos[2] === -40);
  } finally { s.close(); }
});

test('sanal kart G10 L2 ile WCO yu doğrudan ayarlar', async () => {
  const fake = new FakeSerial();
  fake.mpos = [-500, 700, -20];
  fake.wco = [-100, 100, -5];
  const s = createUsbSession(() => fake);
  await s.open();
  try {
    await until(() => s.live);
    assert.ok(s.sendLine('G10 L2 P1 X-1750 Y0'));
    await until(() => fake.wco[0] === -1750);
    assert.deepEqual(fake.wco, [-1750, 0, -5]);
  } finally { s.close(); }
});

test('sanal kart $HZ ile yalnız Z eksenini Home yapar, X ve Y yerinde kalır', async () => {
  const fake = new FakeSerial();
  fake.mpos = [-500, 700, -20];
  const s = createUsbSession(() => fake);
  await s.open();
  try {
    await until(() => s.live);
    assert.ok(s.sendLine('$HZ'));
    await until(() => fake.mpos[2] === 0, 5000);
    assert.deepEqual(fake.mpos, [-500, 700, 0]);
  } finally { s.close(); }
});
