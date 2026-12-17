import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc16, xmodemSend } from '../www/js/fluidnc/xmodem.js';
import { FakeSerial } from '../www/js/dev/fake-serial.js';

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);
const FAST = { startTimeoutMs: 300, ackTimeoutMs: 300 };

// FakeSerial çıktısını bayt kuyruğuna alan, xmodemSend'in beklediği io.
function ioFor(fake) {
  const queue = [];
  let waiter = null;
  fake.onData((bytes) => {
    queue.push(...bytes);
    if (waiter) { const w = waiter; waiter = null; w(); }
  });
  return {
    write: (b) => fake.write(b),
    readByte(timeoutMs) {
      return new Promise((resolve) => {
        const take = () => resolve(queue.length ? queue.shift() : null);
        if (queue.length) return take();
        const t = setTimeout(() => { waiter = null; take(); }, timeoutMs);
        waiter = () => { clearTimeout(t); take(); };
      });
    },
  };
}

test('crc16 bilinen değer', () => assert.equal(crc16(enc('123456789')), 0x31c3));

test('300 baytlık dosya 3 blokta gider, alıcıda aynı içerik + 0x0A dolgu', async () => {
  const fake = new FakeSerial(); const text = 'G1 X1\n'.repeat(50);
  fake.startReceive('tablet-is.nc');
  const prog = [];
  await xmodemSend(enc(text), ioFor(fake), { ...FAST, onProgress: (a, b) => prog.push([a, b]) });
  const got = fake.files.get('tablet-is.nc');
  assert.equal(got.length, 384);
  assert.equal(dec(got).replace(/\n+$/, '\n'), text);
  assert.deepEqual(prog.at(-1), [300, 300]);
});

test('bozuk blokta yeniden gönderir', async () => {
  const fake = new FakeSerial(); const text = 'G1 X1\n'.repeat(50);
  fake.startReceive('a.nc'); fake.corruptBlock(2);
  await xmodemSend(enc(text), ioFor(fake), FAST);
  assert.equal(dec(fake.files.get('a.nc')).replace(/\n+$/, '\n'), text);
});

test('alıcı CAN gönderirse hata', async () => {
  const fake = new FakeSerial();
  fake.startReceive('a.nc'); fake.cancelAfter(1);
  await assert.rejects(xmodemSend(enc('G1 X1\n'.repeat(50)), ioFor(fake), FAST));
  assert.equal(fake.files.has('a.nc'), false);
});

test('alıcı yoksa C beklerken zaman aşımı', async () => {
  const fake = new FakeSerial();
  await assert.rejects(xmodemSend(enc('x'), ioFor(fake), { startTimeoutMs: 30, ackTimeoutMs: 30 }));
});
