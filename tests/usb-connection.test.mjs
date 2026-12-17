import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UsbConnection, createUsbSession } from '../www/js/fluidnc/usb-connection.js';
import { FakeSerial } from '../www/js/dev/fake-serial.js';
import { uploadFile } from '../www/js/fluidnc/sdfile.js';
import { bytesToBase64, base64ToBytes, nativeUsbTransport, pickSerialDevice } from '../www/js/native.js';
import { Session } from '../www/js/session.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = (s) => new TextEncoder().encode(s);

// Elle sürülen transport: yazılanları kaydeder, gelen veriyi testte biz üretiriz.
class StubTransport {
  constructor() { this.writes = []; this.closed = false; this.opened = false; }
  async open() { this.opened = true; }
  write(b) { this.writes.push(Uint8Array.from(b)); }
  close() { this.closed = true; }
  onData(cb) { this._data = cb; }
  onDetach(cb) { this._detach = cb; }
  feed(s) { this._data(typeof s === 'string' ? enc(s) : Uint8Array.from(s)); }
  detach() { this._detach(); }
}

// FakeSerial'a yazılan her şeyi, yazıldığı anda bağlantının ham kipte olup olmadığıyla kaydeder.
function spy(fake, getConn) {
  const log = [];
  const write = fake.write.bind(fake);
  fake.write = (b) => { log.push({ bytes: Uint8Array.from(b), raw: !!getConn()?._raw }); return write(b); };
  return log;
}

const until = async (cond, ms = 2000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('zaman aşımı');
    await sleep(5);
  }
};

test('bağlanınca 100 ms aralıkla ? gönderir, durum olayı gelir', async () => {
  const t = new StubTransport();
  const c = new UsbConnection({ transport: t });
  let opened = 0;
  c.addEventListener('open', () => opened++);
  await c.connect();
  try {
    assert.equal(t.opened, true);
    assert.equal(c.connected, true);
    assert.equal(opened, 1);
    await sleep(350);
    const q = t.writes.filter((w) => w.length === 1 && w[0] === 0x3f).length;
    assert.ok(q >= 3 && q <= 5, 'beklenen ~3-4 sorgu, gelen ' + q);
    const st = [];
    c.addEventListener('status', (e) => st.push(e.detail));
    t.feed('<Idle|MPos:1.000,2.000,3.000|FS:0,0|WCO:1,0,0>\r\n');
    assert.equal(st.length, 1);
    assert.deepEqual(c.status.wpos, [0, 2, 3]);
    assert.ok(c.statusAge() < 50);
  } finally { c.close(); }
});

test('satırlar parça parça gelse de doğru ayrılır; line olayı classifyLine çıktısı', async () => {
  const t = new StubTransport();
  const c = new UsbConnection({ transport: t, pollMs: 10000 });
  await c.connect();
  const lines = [];
  c.addEventListener('line', (e) => lines.push(e.detail));
  t.feed('o'); t.feed('k\r\n[MSG:mer'); t.feed('haba]\nerror:20\n');
  assert.deepEqual(lines, [{ type: 'ok' }, { type: 'msg', text: 'merhaba' }, { type: 'error', code: 20 }]);
  c.close();
});

test('statusAge: durum gelmeden Infinity', async () => {
  const c = new UsbConnection({ transport: new StubTransport(), pollMs: 10000 });
  assert.equal(c.statusAge(), Infinity);
});

test('sendRealtime(0x85) tek ham bayt yazar (UTF-8 değil)', async () => {
  const t = new StubTransport();
  const c = new UsbConnection({ transport: t, pollMs: 10000 });
  await c.connect();
  t.writes.length = 0;
  assert.equal(c.sendRealtime(0x85), true);
  assert.equal(c.sendRealtime(0x18), true);
  assert.deepEqual(t.writes.map((w) => [...w]), [[0x85], [0x18]]);
  assert.equal(c.sendLine('$H'), true);
  assert.deepEqual([...t.writes[2]], [...enc('$H\n')]);
  c.close();
  assert.equal(c.sendLine('$H'), false);
  assert.equal(c.sendRealtime(0x3f), false);
});

test('rawMode sırasında ? gitmez, baytlar handler\'a gelir; kalan baytlar satır ayrıştırıcıya döner', async () => {
  const t = new StubTransport();
  const c = new UsbConnection({ transport: t, pollMs: 20 });
  await c.connect();
  const got = [];
  const lines = [];
  c.addEventListener('line', (e) => lines.push(e.detail));
  c.rawMode((chunk) => got.push(...chunk));
  await sleep(30);
  t.writes.length = 0;
  await sleep(100);
  assert.equal(t.writes.length, 0, 'ham kipte sorgu yok');
  t.feed([0x43, 0x06]);
  assert.deepEqual(got, [0x43, 0x06]);
  assert.equal(lines.length, 0);
  c.writeRaw(Uint8Array.of(1, 2, 3));
  assert.deepEqual([...t.writes[0]], [1, 2, 3]);
  // handler'ın tüketmediği 'ok\n' geri verilir
  c.rawMode(null, enc('ok\n'));
  assert.deepEqual(lines, [{ type: 'ok' }]);
  await sleep(60);
  assert.ok(t.writes.some((w) => w.length === 1 && w[0] === 0x3f), 'sorgu yeniden başladı');
  c.close();
});

test('ham kipte DUR baytları (0x18, 0x85, !) yine hemen gider; diğerleri ve satır gitmez', async () => {
  const t = new StubTransport();
  const c = new UsbConnection({ transport: t, pollMs: 10000 });
  await c.connect();
  c.rawMode(() => {});
  t.writes.length = 0;
  assert.equal(c.sendRealtime(0x18), true);
  assert.equal(c.sendRealtime(0x85), true);
  assert.equal(c.sendRealtime(0x21), true);
  assert.equal(c.sendRealtime(0x3f), false);
  assert.equal(c.sendRealtime(0x91), false);
  assert.equal(c.sendLine('$H'), false);
  assert.deepEqual(t.writes.map((w) => [...w]), [[0x18], [0x85], [0x21]]);
  c.close();
});

test('rawMode: yarım kalmış metin satırı önce satır ayrıştırıcıda tamamlanır', async () => {
  const t = new StubTransport();
  const c = new UsbConnection({ transport: t, pollMs: 10000 });
  await c.connect();
  const lines = [];
  const got = [];
  c.addEventListener('line', (e) => lines.push(e.detail));
  t.feed('<Idle|MPos:0,0,0|WCO:0,0,0');
  c.rawMode((chunk) => got.push(...chunk));
  t.feed([...enc('>\r\n'), 0x43]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].type, 'status');
  assert.deepEqual(got, [0x43]);
  c.close();
});

test('transport detach → close olayı, sorgu durur', async () => {
  const t = new StubTransport();
  const c = new UsbConnection({ transport: t, pollMs: 20 });
  await c.connect();
  let closes = 0;
  c.addEventListener('close', () => closes++);
  t.detach();
  assert.equal(closes, 1);
  assert.equal(c.connected, false);
  t.writes.length = 0;
  await sleep(60);
  assert.equal(t.writes.length, 0);
  c.close(); // ikinci close olayı yok
  assert.equal(closes, 1);
});

test('karşılama satırı → reset olayı', async () => {
  const t = new StubTransport();
  const c = new UsbConnection({ transport: t, pollMs: 10000 });
  await c.connect();
  const resets = [];
  c.addEventListener('reset', (e) => resets.push(e.detail));
  t.feed("\r\nGrbl 3.7 [FluidNC v3.7.8 (usb) '$' for help]\r\n");
  assert.equal(resets.length, 1);
  assert.match(resets[0], /^Grbl 3\.7 \[FluidNC/);
  c.close();
});

test('transport açılmazsa connect hata verir', async () => {
  const t = new StubTransport();
  t.open = async () => { throw new Error('izin yok'); };
  const c = new UsbConnection({ transport: t });
  await assert.rejects(c.connect(), /izin yok/);
  assert.equal(c.connected, false);
});

test('FakeSerial: 0x85 dahil gerçek zamanlı baytlar ve sıfırlama karşılaması', async () => {
  const fake = new FakeSerial();
  const c = new UsbConnection({ transport: fake, pollMs: 20 });
  const resets = [];
  c.addEventListener('reset', () => resets.push(1));
  await c.connect();
  try {
    await until(() => c.status?.state === 'Idle');
    assert.deepEqual(c.status.ov, [100, 100, 100]);
    c.sendRealtime(0x18);
    await until(() => resets.length === 1);
  } finally { c.close(); }
});

test('Session bu bağlantıyla açılır; Idle\'da jog serbest', async () => {
  const fake = new FakeSerial();
  const s = createUsbSession(() => fake);
  assert.equal(s.machine.id, 'usb');
  assert.equal(s.machine.name, 'Plazma (USB)');
  await s.open();
  try {
    assert.equal(s.connected, true);
    await until(() => s.live);
    assert.equal(s.status.state, 'Idle');
    assert.equal(s.allowed.jog, true);
    // $J → Jog → Idle, konum ilerler
    assert.equal(s.sendLine('$J=G91 G21 X5.000 F3000'), true);
    await until(() => s.status.state === 'Idle' && s.status.wpos[0] === 5);
    await until(() => s.settled());
  } finally { s.close(); }
});

test('Session: USB çıkarılınca bağlantı koptu olur', async () => {
  const fake = new FakeSerial();
  const s = createUsbSession(() => fake);
  await s.open();
  try {
    await until(() => s.live);
    fake.detach();
    assert.equal(s.connected, false);
    assert.equal(s.error, 'Bağlantı koptu');
  } finally { s.close(); }
});

// --- Görev 6'nın uploadFile testi (Session + UsbConnection + FakeSerial) ---

async function liveSession(fake) {
  const s = createUsbSession(() => fake);
  await s.open();
  await until(() => s.live);
  return s;
}

test('uploadFile: yükleme sırasında sorgu durur, sonra sürer; boyut doğru', async () => {
  const fake = new FakeSerial();
  let s;
  const log = spy(fake, () => s?.conn);
  s = await liveSession(fake);
  try {
    const text = 'G0 X0 Y0\nG1 X10 F2500\n'.repeat(20); // 440 bayt → 4 blok
    const prog = [];
    const t0 = Date.now();
    const r = await uploadFile(s, 'tablet-is.nc', text, (a, b) => prog.push([a, b]), { okTimeoutMs: 3000 });
    assert.ok(Date.now() - t0 < 1500, 'ok beklenirken zaman aşımına düşülmedi');
    assert.equal(r.size, 512);
    assert.equal(fake.files.get('tablet-is.nc').length, 512);
    assert.equal(text.length, 440);
    assert.deepEqual(prog.at(-1), [440, 440]);
    const rawWrites = log.filter((w) => w.raw);
    assert.ok(rawWrites.length >= 5, 'bloklar ham kipte gitti');
    assert.ok(!rawWrites.some((w) => w.bytes.length === 1 && w.bytes[0] === 0x3f), 'ham kipte ? yok');
    const n = log.length;
    await sleep(250);
    assert.ok(log.slice(n).some((w) => w.bytes.length === 1 && w.bytes[0] === 0x3f), 'sorgu yeniden başladı');
    assert.equal(s.live, true);
  } finally { s.close(); }
});

test('uploadFile: son ACK ile aynı parçada gelen ok kaybolmaz', async () => {
  const fake = new FakeSerial();
  const s = await liveSession(fake);
  try {
    const seen = [];
    s.conn.addEventListener('line', (e) => seen.push(e.detail.type));
    // FakeSerial EOT'ye ACK ve 'ok\n'yi tek parçada gönderir
    const t0 = Date.now();
    await uploadFile(s, 'a.nc', 'G0 X1\n', null, { okTimeoutMs: 3000 });
    assert.ok(Date.now() - t0 < 1500);
    assert.ok(seen.includes('ok'));
  } finally { s.close(); }
});

test('uploadFile: yükleme sonrası ok gelmezse $SD/List boyutu karar verir', async () => {
  const fake = new FakeSerial();
  fake.okAfterUpload = false;
  const s = await liveSession(fake);
  try {
    const r = await uploadFile(s, 'b.nc', 'G0 X1\n', null, { okTimeoutMs: 100 });
    assert.equal(r.size, 128);
  } finally { s.close(); }
});

test('uploadFile: $SD/List cevapsızsa hata verir, işlenmemiş ret kalmaz', async () => {
  const fake = new FakeSerial();
  fake.answerSdList = false;
  const s = await liveSession(fake);
  try {
    await assert.rejects(uploadFile(s, 'c.nc', 'G0 X1\n', null, { okTimeoutMs: 100, listTimeoutMs: 100 }), /doğrulanamadı/);
    assert.equal(s.conn._raw, null);
    await sleep(150);
  } finally { s.close(); }
});

// --- FakeSerial SD çalıştırma simülasyonu ---

test('FakeSerial: $SD/Run 20 ms/satır, SD yüzdesi, ! → Hold:1 → Hold:0, ~ sürer, 0x18 işi bitirir', async () => {
  const fake = new FakeSerial();
  fake.files.set('is.nc', enc('G0 X0\n'.repeat(30)));
  const s = await liveSession(fake);
  try {
    const sds = [];
    const subs = [];
    s.conn.addEventListener('status', (e) => { if (e.detail.sd != null) sds.push(e.detail.sd); subs.push(e.detail.state + ':' + e.detail.subState); });
    s.sendLine('$SD/Run=/sd/is.nc');
    await until(() => s.status.state === 'Run');
    await until(() => sds.some((p) => p > 10));
    s.conn.sendRealtime(0x21);
    await until(() => subs.includes('Hold:1'));
    await until(() => subs.includes('Hold:0'));
    const held = fake.job.line;
    await sleep(100);
    assert.equal(fake.job.line, held, 'Hold sırasında satır ilerlemez');
    s.conn.sendRealtime(0x7e);
    await until(() => s.status.state === 'Run');
    s.conn.sendRealtime(0x18);
    await until(() => s.status.state === 'Idle' && fake.job === null);
  } finally { s.close(); }
});

test('FakeSerial: SD işi sonuna dek koşar (yüzde 100) ve Idle olur; besleme ayarı Ov alanında', async () => {
  const fake = new FakeSerial();
  fake.files.set('k.nc', enc('G1 X10 Y5 F2500\nG1 X0\n'));
  const s = await liveSession(fake);
  try {
    const sds = [];
    s.conn.addEventListener('status', (e) => { if (e.detail.sd != null) sds.push(e.detail.sd); });
    s.conn.sendRealtime(0x91);
    s.conn.sendRealtime(0x91);
    await until(() => s.status.ov?.[0] === 120);
    s.conn.sendRealtime(0x92);
    await until(() => s.status.ov?.[0] === 110);
    s.conn.sendRealtime(0x90);
    await until(() => s.status.ov?.[0] === 100);
    s.sendLine('$SD/Run=/sd/k.nc');
    await until(() => s.status.state === 'Run');
    await until(() => s.status.state === 'Idle' && fake.job === null);
    assert.ok(sds.includes(100), 'yüzde 100 görüldü');
    assert.deepEqual(s.status.wpos, [0, 5, 0]);
  } finally { s.close(); }
});

test('FakeSerial: $H, $X, G10 L20', async () => {
  const fake = new FakeSerial();
  fake.state = 'Alarm';
  const s = await liveSession(fake);
  try {
    assert.equal(s.status.state, 'Alarm');
    s.sendLine('$X');
    await until(() => s.status.state === 'Idle');
    fake.mpos = [100, 200, -5];
    s.sendLine('G10 L20 P1 X0 Y0');
    await until(() => s.status.mpos[0] === 100 && s.status.wpos[0] === 0 && s.status.wpos[1] === 0);
    assert.deepEqual(s.status.mpos, [100, 200, -5]);
    assert.deepEqual(s.status.wpos, [0, 0, -5]);
    s.sendLine('$H');
    await until(() => s.status.state === 'Home');
    await until(() => s.status.state === 'Idle');
  } finally { s.close(); }
});

// --- native.js yardımcıları ---

test('base64 dönüşümleri 0x80 üstü baytları korur', () => {
  const b = Uint8Array.of(0, 0x85, 0xff, 0x3f, 0x18);
  assert.deepEqual([...base64ToBytes(bytesToBase64(b))], [...b]);
});

test('nativeUsbTransport: eklentiyi base64 ile sarar', async () => {
  const calls = [];
  const listeners = {};
  const plugin = {
    async addListener(ev, cb) { listeners[ev] = cb; return { remove: () => { delete listeners[ev]; } }; },
    async list() { return { devices: [{ deviceId: 7, vendorId: 0x303a, productId: 1, name: 'esp' }] }; },
    async open(o) { calls.push(['open', o]); },
    async write(o) { calls.push(['write', o]); },
    async close() { calls.push(['close']); },
  };
  const t = nativeUsbTransport({}, plugin);
  const got = [];
  let detached = 0;
  t.onData((b) => got.push(...b));
  t.onDetach(() => detached++);
  await t.open();
  assert.deepEqual(calls[0], ['open', { deviceId: 7, baud: 115200 }]);
  await t.write(Uint8Array.of(0x85));
  assert.deepEqual(calls[1], ['write', { data: bytesToBase64(Uint8Array.of(0x85)) }]);
  listeners.data({ data: bytesToBase64(enc('ok\n')) });
  assert.deepEqual(got, [...enc('ok\n')]);
  t.close();
  assert.deepEqual(calls.at(-1), ['close']);
  assert.equal(Object.keys(listeners).length, 0);
  t.close(); // ikinci kapatma eklentiye gitmez
  assert.equal(calls.filter((c) => c[0] === 'close').length, 1);
});

// Eklenti gibi uygulama genelinde tek olay akışı ve tek kapı: her ad için birden çok dinleyici.
function sharedPlugin(devices = [{ deviceId: 7, vendorId: 0x303a, productId: 1, name: 'esp' }]) {
  const ls = { data: new Set(), detached: new Set() };
  const calls = [];
  return {
    ls, calls,
    async addListener(ev, cb) { ls[ev].add(cb); return { remove: () => ls[ev].delete(cb) }; },
    async list() { return { devices }; },
    async open(o) { calls.push(['open', o.deviceId]); },
    async write() {},
    async close() { calls.push(['close']); },
    emit(ev, d) { for (const cb of [...ls[ev]]) cb(d); },
  };
}

test('nativeUsbTransport: çıkarılınca dinleyicileri bırakır, sonra kapatma eklentiye gitmez', async () => {
  const P = sharedPlugin();
  const t = nativeUsbTransport({}, P);
  let detached = 0;
  t.onDetach(() => detached++);
  await t.open();
  P.emit('detached', {});
  assert.equal(detached, 1);
  assert.equal(P.ls.data.size + P.ls.detached.size, 0);
  t.close();
  assert.equal(P.calls.filter((c) => c[0] === 'close').length, 0, 'eski taşıyıcı yeni kapıyı kapatmaz');
});

test('nativeUsbTransport: açılamadıysa close eklentiye gitmez', async () => {
  const P = sharedPlugin();
  P.open = async () => { throw new Error('izin yok'); };
  const t = nativeUsbTransport({}, P);
  await assert.rejects(t.open(), /izin yok/);
  t.close();
  assert.equal(P.calls.length, 0);
  assert.equal(P.ls.data.size, 0);
});

test('pickSerialDevice: bilinen üretici, sonra serial: true; hub/klavye seçilmez', () => {
  const hub = { deviceId: 1, vendorId: 0x05e3, serial: false };
  const kb = { deviceId: 2, vendorId: 0x046d, serial: false };
  const ch = { deviceId: 3, vendorId: 0x1a86, serial: true };
  const other = { deviceId: 4, vendorId: 0x0403, serial: true };
  assert.equal(pickSerialDevice([hub, kb, ch]), ch);
  assert.equal(pickSerialDevice([hub, other, ch]), ch);
  assert.equal(pickSerialDevice([hub, other]), other);
  assert.equal(pickSerialDevice([hub, kb]), null);
  assert.equal(pickSerialDevice(undefined), null);
});

test('nativeUsbTransport: listede seri kart yoksa açıkça hata verir', async () => {
  const P = sharedPlugin([{ deviceId: 1, vendorId: 0x046d, productId: 1, name: 'klavye', serial: false }]);
  await assert.rejects(nativeUsbTransport({}, P).open(), /USB seri kart bulunamadı/);
  assert.equal(P.calls.length, 0);
});

test('nativeUsbTransport: klavyeyi değil seri kartı açar', async () => {
  const P = sharedPlugin([
    { deviceId: 1, vendorId: 0x046d, productId: 1, name: 'klavye', serial: false },
    { deviceId: 9, vendorId: 0x10c4, productId: 0xea60, name: 'CP2102', serial: true },
  ]);
  await nativeUsbTransport({}, P).open();
  assert.deepEqual(P.calls[0], ['open', 9]);
});

test('USB çıkar-tak: eski bağlantı veri almaz, her kart satırı tek line olayı', async () => {
  const P = sharedPlugin();
  const s = createUsbSession(() => nativeUsbTransport({}, P));
  await s.open();
  try {
    const first = s.conn;
    P.emit('detached', {});
    assert.equal(s.connected, false);
    assert.equal(first._dead, true);
    await until(() => s.connected, 4000); // Session 2 s sonra yeniden bağlanır
    assert.notEqual(s.conn, first);
    assert.equal(P.ls.data.size, 1, 'tek veri dinleyicisi');
    let oldLines = 0;
    first.addEventListener('line', () => oldLines++);
    let lines = 0;
    s.conn.addEventListener('line', () => lines++);
    const okBefore = s.log.filter((l) => l.kind === 'ok').length;
    P.emit('data', { data: bytesToBase64(enc('ok\n')) });
    assert.equal(lines, 1);
    assert.equal(oldLines, 0);
    assert.equal(s.log.filter((l) => l.kind === 'ok').length, okBefore + 1, 'ok bir kez kaydedildi');
  } finally { s.close(); }
});

test('ham kip 5 sn\'den uzun sürse de oturum bağlantıyı koparmaz', async () => {
  const fake = new FakeSerial();
  let clock = 1000;
  const s = new Session({ id: 'usb', name: 'Plazma (USB)' }, {
    connectionFactory: () => new UsbConnection({ transport: fake, now: () => clock }),
  });
  await s.open();
  try {
    await until(() => s.conn.statusAge() === 0);
    const conn = s.conn;
    conn.rawMode(() => {});
    clock += 10000; // yükleme 10 sn sürüyor
    assert.equal(conn.statusAge(), 0);
    s._checkStale();
    assert.equal(s.conn, conn, 'yeniden bağlanmadı');
    assert.equal(conn.connected, true);
    assert.equal(conn.sendLine('$J=G91 X1 F100'), false, 'ham kipte satır gitmez');
    assert.equal(conn.sendRealtime(0x3f), false, 'ham kipte sorgu / sıradan gerçek zamanlı bayt gitmez');
    assert.equal(conn.sendRealtime(0x7e), false);
    conn.rawMode(null);
    assert.equal(conn.statusAge(), 0, 'çıkışta sayaç tazelenir');
    s._checkStale();
    assert.equal(s.conn, conn);
  } finally { s.close(); }
});

test('nativeUsbTransport: cihaz yoksa açılmaz', async () => {
  const plugin = {
    async addListener() { return { remove() {} }; },
    async list() { return { devices: [] }; },
    async open() {}, async write() {}, async close() {},
  };
  await assert.rejects(nativeUsbTransport({}, plugin).open(), /USB/);
});
