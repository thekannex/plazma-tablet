// Kartın SD'sindeki dosyaları listeleme ve USB'den okuma (ağdan yüklenen G-code'u tablette açmak)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createUsbSession } from '../www/js/fluidnc/usb-connection.js';
import { FakeSerial } from '../www/js/dev/fake-serial.js';
import { listSdFiles, readSdFile, filterJobFiles, sizeMatches, SHOW_CMD } from '../www/js/fluidnc/sdread.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = (s) => new TextEncoder().encode(s);
const until = async (cond, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('zaman aşımı');
    await sleep(5);
  }
};
async function liveSession(fake) {
  const s = createUsbSession(() => fake);
  await s.open();
  await until(() => s.live);
  return s;
}

test('liste: tabletin kendi dosyaları ve G-code olmayanlar çıkar, ada göre sıralı', () => {
  const out = filterJobFiles([
    { name: 'tablet-is.nc', size: 1 }, { name: 'tablet-devam.nc', size: 1 },
    { name: 'zemin.gcode', size: 5 }, { name: 'config.yaml', size: 9 }, { name: 'Ayak.NC', size: 3 },
  ]);
  assert.deepEqual(out.map((f) => f.name), ['Ayak.NC', 'zemin.gcode']);
});

test('boyut denetimi: \\r\\n dosya ve boş satır payı kabul, bütün satır kaybı ret', () => {
  const lines = ['G21', 'G90', 'G0 X10 Y10', 'M3', 'G1 X20 F2500', 'M5'];
  const lf = lines.join('\n') + '\n';
  const crlf = lines.join('\r\n') + '\r\n';
  assert.ok(sizeMatches(lines, enc(lf).length));
  assert.ok(sizeMatches(lines, enc(crlf).length));
  assert.ok(sizeMatches(lines.slice(0, -1).concat('M5'), enc(lf).length + 2), 'iki boş satır');
  // uzun dosyada 200 baytlık bir blok eksik
  const big = Array.from({ length: 50 }, (_, i) => `G1 X${i}.1234 Y${i}.5678 F2500 ; satir ${i}`);
  const full = enc(big.join('\n') + '\n').length;
  assert.ok(sizeMatches(big, full));
  assert.ok(!sizeMatches(big.slice(0, 45), full), 'beş satır kayıp');
});

test('karttaki dosyayı listeler ve olduğu gibi okur (ilerleme bildirir)', async () => {
  const fake = new FakeSerial();
  const text = readFileSync(new URL('./fixtures/uc-sekil.nc', import.meta.url), 'utf8');
  fake.files.set('uc-sekil.nc', enc(text));
  fake.files.set('tablet-is.nc', enc('G0 X0\n'));
  fake.files.set('notlar.yaml', enc('a: 1\n'));
  const s = await liveSession(fake);
  try {
    const files = await listSdFiles(s);
    assert.deepEqual(files, [{ name: 'uc-sekil.nc', size: enc(text).length }]);
    const prog = [];
    const got = await readSdFile(s, 'uc-sekil.nc', files[0].size, (a, b) => prog.push([a, b]));
    const norm = (t) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join('\n');
    assert.equal(norm(got), norm(text));
    assert.deepEqual(prog.at(-1), [files[0].size, files[0].size]);
    assert.ok(fake.lines.includes(SHOW_CMD + '/sd/uc-sekil.nc'));
    assert.equal(s.live, true, 'okuma sırasında bağlantı canlı kaldı');
  } finally { s.close(); }
});

test('bir satır yutulursa "eksik geldi" hatası', async () => {
  const fake = new FakeSerial();
  const body = Array.from({ length: 30 }, (_, i) => `G1 X${i}.500 Y${i}.250 F2500`).join('\n') + '\n';
  fake.files.set('a.nc', enc(body));
  fake.showDropLine = 10;
  const s = await liveSession(fake);
  try {
    await assert.rejects(readSdFile(s, 'a.nc', enc(body).length), /eksik geldi/);
  } finally { s.close(); }
});

test('kart komutu tanımıyorsa açık hata (komut adı yazılı)', async () => {
  const fake = new FakeSerial();
  fake.files.set('a.nc', enc('G0 X1\n'));
  fake.answerSdShow = false;
  const s = await liveSession(fake);
  try {
    await assert.rejects(readSdFile(s, 'a.nc', 6), (e) => e.message.includes(SHOW_CMD) && e.message.includes('error:3'));
  } finally { s.close(); }
});

test('kart cevap vermezse zaman aşımı', async () => {
  const fake = new FakeSerial();
  fake.answerSdList = false;
  const s = await liveSession(fake);
  try {
    await assert.rejects(listSdFiles(s, { idleMs: 300 }), /cevap vermedi/);
  } finally { s.close(); }
});
