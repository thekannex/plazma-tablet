import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedActions, attachSafetyStops, stopCommands } from '../www/js/safety.js';

const T = true, F = false;
const row = (jog, macro, home, unlock, zero) => ({ jog, macro, home, unlock, zero, resume: false, pause: false });

test('allowedActions table', () => {
  assert.deepEqual(allowedActions('Idle', true), row(T, T, T, T, T));
  assert.deepEqual(allowedActions('Jog', true), { ...row(T, F, F, F, F), pause: true });
  assert.deepEqual(allowedActions('Alarm', true), row(F, F, T, T, F));
  assert.deepEqual(allowedActions('Hold', true), { ...row(F, F, F, F, F), resume: true });
  assert.deepEqual(allowedActions('Run', true), { ...row(F, F, F, F, F), pause: true });
  for (const s of ['Home', 'Door', 'Check', null]) {
    assert.deepEqual(allowedActions(s, true), row(F, F, F, F, F), s);
  }
  for (const s of ['Idle', 'Jog', 'Alarm']) {
    assert.deepEqual(allowedActions(s, false), row(F, F, F, F, F), s);
  }
});

test('attachSafetyStops triggers on hide, pagehide, blur and detaches', () => {
  const doc = new EventTarget();
  const win = new EventTarget();
  doc.visibilityState = 'visible';
  let n = 0;
  const detach = attachSafetyStops(doc, win, () => n++);
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(n, 0, 'görünür olunca durdurmaz');
  doc.visibilityState = 'hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(n, 1);
  win.dispatchEvent(new Event('pagehide'));
  win.dispatchEvent(new Event('blur'));
  assert.equal(n, 3);
  detach();
  win.dispatchEvent(new Event('blur'));
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(n, 3);
});

test('resume allowed only in Hold', () => {
  assert.equal(allowedActions('Hold', true).resume, true);
  assert.equal(allowedActions('Idle', true).resume, false);
  assert.equal(allowedActions('Hold', false).resume, false);
});

test('stopCommands: feed hold only while a program runs', () => {
  assert.deepEqual(stopCommands('Run'), [0x21, 0x85]);
  assert.deepEqual(stopCommands('Jog'), [0x85]);
  assert.deepEqual(stopCommands('Idle'), [0x85]);
  assert.deepEqual(stopCommands('Hold'), [0x85]);
  assert.deepEqual(stopCommands(null), [0x85]);
});

test('pause (feed hold) only while running or jogging', () => {
  assert.equal(allowedActions('Run', true).pause, true);
  assert.equal(allowedActions('Jog', true).pause, true);
  assert.equal(allowedActions('Idle', true).pause, false);
  assert.equal(allowedActions('Run', false).pause, false);
});

test('torç kapatma satırı M3 S0; DUR iş yokken yalnız boşta / jogda gönderir', async () => {
  const { TORCH_OFF_LINE, torchOffOnStop } = await import('../www/js/safety.js');
  const { needsConfirm } = await import('../www/js/macros/macros.js');
  assert.equal(TORCH_OFF_LINE, 'M3 S0');
  assert.equal(needsConfirm(TORCH_OFF_LINE), false);
  for (const on of ['M3 S1000', 'M3', 'M3S1', 'M4 S0.5', 'M3 S0 S1000', 'M3 S0\nM3 S1000']) assert.equal(needsConfirm(on), true, on);
  for (const off of ['M3 S0', 'M3S0', 'm3 s0.0', 'M5']) assert.equal(needsConfirm(off), false, off);
  assert.equal(torchOffOnStop('Idle'), true);
  assert.equal(torchOffOnStop('Jog'), true);
  for (const st of ['Run', 'Hold', 'Alarm', 'Home', null]) assert.equal(torchOffOnStop(st), false, String(st));
});

test('kart ayarsız açıldı mı: makine adı satırı ve Default (Test Drive)', async () => {
  const { boardNameOf, isNoConfig } = await import('../www/js/safety.js');
  assert.equal(boardNameOf('Machine: Default (Test Drive)'), 'Default (Test Drive)');
  assert.equal(boardNameOf('Machine: CNC Plazma - Halim (PCB ULN2003 + THC Nano)'), 'CNC Plazma - Halim (PCB ULN2003 + THC Nano)');
  assert.equal(boardNameOf('ERR: Setting disabled'), null);
  assert.equal(boardNameOf(null), null);
  assert.equal(isNoConfig('Default (Test Drive)'), true);
  assert.equal(isNoConfig('CNC Plazma - Halim (PCB ULN2003 + THC Nano)'), false);
  assert.equal(isNoConfig(null), false);
});
