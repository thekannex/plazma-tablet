import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALARMS, alarmInfo, alarmLine, pressedPins } from '../www/js/fluidnc/alarms.js';
import { Session } from '../www/js/session.js';
import { stateLabel } from '../www/js/ui/common.js';
import { FakeSerial } from '../www/js/dev/fake-serial.js';
import { UsbConnection } from '../www/js/fluidnc/usb-connection.js';

const wait = async (f, ms = 3000) => { const e = Date.now() + ms; while (!f()) { if (Date.now() > e) throw new Error('süre doldu'); await new Promise((r) => setTimeout(r, 10)); } };

test('1–18 arası her kodun başlığı, nedeni ve çözümü var', () => {
  for (let c = 1; c <= 18; c++) for (const k of ['title', 'why', 'fix']) assert.ok(ALARMS[c][k].length > 5, `${c} ${k}`);
});
test('yalnız 1, 2 ve 13 önce sıfırlama ister ve metinleri bunu söyler', () => {
  const r = Object.keys(ALARMS).filter((c) => ALARMS[c].reset).map(Number);
  assert.deepEqual(r, [1, 2, 13]);
  for (const c of r) assert.match(ALARMS[c].fix, /Sıfırla/);
});
test('alarmLine: bilinen, bilinmeyen ve okunamayan kod', () => {
  assert.equal(alarmLine(12), 'ALARM 12: Home başlarken limit anahtarı basılı');
  assert.equal(alarmLine(99), 'ALARM 99: Bilinmeyen alarm');
  assert.equal(alarmLine(null), 'ALARM: Makine kilitli');
  assert.equal(alarmInfo(null).code, null);
});
test('pressedPins', () => {
  assert.equal(pressedPins('PXYZ'), 'X, Y, Z, prob');
  assert.equal(pressedPins('Y'), 'Y');
  assert.equal(pressedPins(''), '');
  assert.equal(pressedPins(undefined), '');
});
test('oturum: kod durum çubuğunda görünür; 12 kilit açınca silinir, 1 ancak sıfırlamayla çözülür', async () => {
  const fake = new FakeSerial();
  const s = new Session({ id: 'm', name: 'P' }, { connectionFactory: () => new UsbConnection({ transport: fake }) });
  try {
    await s.open();
    await wait(() => s.live);
    fake.pins = 'PXYZ';
    fake.alarm(12);
    await wait(() => s.status.state === 'Alarm' && s.alarmCode === 12);
    assert.equal(stateLabel(s), 'ALARM 12');
    await wait(() => pressedPins(s.status.pins) === 'X, Y, Z, prob');
    s.sendLine('$X');
    await wait(() => s.status.state === 'Idle');
    assert.equal(s.alarmCode, null);
    fake.alarm(1);
    await wait(() => s.status.state === 'Alarm' && s.alarmCode === 1);
    s.sendLine('$X');
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(s.status.state, 'Alarm');
    s.softReset();
    await wait(() => s.alarmCode === 14);
    s.sendLine('$X');
    await wait(() => s.alarmCode === null && s.status.state === 'Idle');
  } finally { s.close(); }
});
