// Ekranı açık tutma kuralı: makineye bağlıyken ya da kesim sürerken açık
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wantAwake, attachKeepAwake } from '../www/js/keep-awake.js';

test('bağlıyken açık, bağlı değil ve kesim yokken kapalı', () => {
  assert.equal(wantAwake({ connected: true, runnerState: 'idle' }), true);
  assert.equal(wantAwake({ connected: false, runnerState: 'idle' }), false);
  assert.equal(wantAwake({ connected: false, runnerState: 'done' }), false);
  assert.equal(wantAwake({ connected: false, runnerState: 'interrupted' }), false);
});

test('kesim sürerken kablo kopsa da açık kalır', () => {
  for (const st of ['uploading', 'starting', 'running', 'pausing']) {
    assert.equal(wantAwake({ connected: false, runnerState: st }), true, st);
  }
});

test('olaylarda yalnız değer değişince yazar', () => {
  const ev = () => { const t = new EventTarget(); return t; };
  const session = Object.assign(ev(), { connected: false });
  const runner = Object.assign(ev(), { state: 'idle' });
  const calls = [];
  const off = attachKeepAwake({ session, runner }, (on) => calls.push(on));
  assert.deepEqual(calls, [false]);
  session.connected = true; session.dispatchEvent(new Event('change'));
  session.dispatchEvent(new Event('change'));
  runner.state = 'running'; runner.dispatchEvent(new Event('change'));
  assert.deepEqual(calls, [false, true]);
  session.connected = false; session.dispatchEvent(new Event('change'));
  assert.deepEqual(calls, [false, true], 'kesim sürüyor: açık kalır');
  runner.state = 'interrupted'; runner.dispatchEvent(new Event('change'));
  assert.deepEqual(calls, [false, true, false]);
  off();
  session.connected = true; session.dispatchEvent(new Event('change'));
  assert.deepEqual(calls, [false, true, false], 'ayrıldıktan sonra dinlemez');
});
