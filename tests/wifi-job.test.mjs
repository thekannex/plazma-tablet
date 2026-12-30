// Uçtan uca Wi-Fi: gerçek HTTP ve WebSocket ile sahte FluidNC 4.1.1 kartına yükleme, okuma, kesim, DUR
import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startFakeNetwork } from '../tools/fake-network.mjs';
import { WifiConnection } from '../www/js/fluidnc/wifi-connection.js';
import { UsbConnection } from '../www/js/fluidnc/usb-connection.js';
import { wifiFiles } from '../www/js/fluidnc/wifi-files.js';
import { FakeSerial } from '../www/js/dev/fake-serial.js';
import { Session } from '../www/js/session.js';
import { uploadFile } from '../www/js/fluidnc/sdfile.js';
import { listSdFiles, readSdFile } from '../www/js/fluidnc/sdread.js';
import { JobRunner } from '../www/js/job/runner.js';
import { JobLog } from '../www/js/job/log.js';
import { interpret } from '../www/js/gcode/interp.js';
import { locateStop } from '../www/js/gcode/resume.js';

const until = async (cond, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('zaman aşımı');
    await new Promise((r) => setTimeout(r, 5));
  }
};
class MemStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.get(k) ?? null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}
const program = (n) => 'G21\nG90\n' + Array.from({ length: n }, (_, i) => `G1 X${i} Y${i % 7} F2500`).join('\n') + '\n';

async function setup() {
  const net = await startFakeNetwork();
  const usb = new FakeSerial();
  const wifi = { id: 'w', name: 'Plazma', lastIp: net.ip, port: net.port, wsPort: net.port };
  const s = new Session(wifi, {
    connectionFactory: ({ ip, port, wsPort, machine }) => (machine.id === 'usb'
      ? new UsbConnection({ transport: usb })
      : new WifiConnection({ ip, port, wsPort, files: wifiFiles, WebSocketImpl: WebSocket })),
  });
  await s.open();
  await until(() => s.settled());
  const runner = new JobRunner({ session: s, log: new JobLog({ storage: new MemStorage() }) });
  return { net, usb, wifi, s, runner, done() { runner.dispose(); s.close(); net.close(); usb.close(); } };
}

test('yükleme HTTP ile gider, boyutu listeden doğrulanır; okuma aynı metni verir (boş satırlı, CRLF)', async () => {
  const { net, s, done } = await setup();
  try {
    const text = 'G21\n\n( ölçü çap 10 )\nG0 X1\n';
    const prog = [];
    const size = new TextEncoder().encode(text).length;
    assert.deepEqual(await uploadFile(s, 'a.nc', text, (a, b) => prog.push([a, b])), { size });
    assert.deepEqual(prog.at(-1), [size, size]);
    assert.ok(net.requests.includes('POST /upload'));
    net.board.files.set('crlf.nc', new TextEncoder().encode('G21\r\n\r\nG0 X1\r\n'));
    const files = await listSdFiles(s);
    assert.deepEqual(files.map((f) => f.name).sort(), ['a.nc', 'crlf.nc']);
    assert.equal(await readSdFile(s, 'a.nc', size), text);
    assert.equal(await readSdFile(s, 'crlf.nc', 14), 'G21\n\nG0 X1\n');
    await assert.rejects(readSdFile(s, 'yok.nc', 5));
    await until(() => s.settled());
  } finally { done(); }
});

test('kart yüklemeyi reddeder ya da eksik yazarsa kesim başlamaz', async () => {
  const { net, s, runner, done } = await setup();
  try {
    net.opts.failUpload = true;
    await assert.rejects(runner.start({ fileName: 'p.nc', text: program(5) }), /yüklenemedi/);
    net.opts.failUpload = false;
    net.opts.truncate = 3;
    await until(() => s.settled());
    await assert.rejects(runner.start({ fileName: 'p.nc', text: program(5) }), /doğrulanamadı/);
    assert.equal(runner.state, 'idle');
    assert.ok(!net.board.lines.some((l) => l.startsWith('$SD/Run')));
  } finally { done(); }
});

test('kesim Wi-Fi ile baştan sona; bitince done', async () => {
  const { net, runner, s, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(30) });
    assert.equal(runner.state, 'running');
    await until(() => runner.state !== 'running');
    assert.equal(runner.state, 'done');
    assert.equal(net.board.lines.filter((l) => l === '$SD/Run=/sd/tablet-is.nc').length, 1);
    await until(() => s.settled());
  } finally { done(); }
});

test('DUR: önce ! ile durur, sonra 0x18 ile iş biter (alarm yok)', async () => {
  const { net, runner, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(300) });
    await until(() => net.board.job?.line > 5);
    await runner.stop();
    await until(() => net.board.job === null);
    assert.equal(runner.state, 'interrupted');
    assert.equal(runner.interruption.reason, 'stop');
    assert.notEqual(net.board.state, 'Alarm');
  } finally { done(); }
});

test('Wi-Fi kesimde kopar: kart kesmeyi sürdürür, yeniden bağlanınca iş izlenir ve biter', async () => {
  const { net, runner, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(220) });
    await until(() => net.board.job?.line > 5);
    net.dropClient();
    await until(() => runner.linkLost);
    assert.ok(net.board.job, 'kart işi sürdürüyor');
    await until(() => !runner.linkLost);
    assert.equal(runner.state, 'running');
    await until(() => runner.state !== 'running', 9000);
    assert.equal(runner.state, 'done');
  } finally { done(); }
});

test('switchMachine: USB ↔ Wi-Fi; eski bağlantının geç olayları yeniyi bozmaz', async () => {
  const { net, usb, wifi, s, done } = await setup();
  try {
    usb.mpos = [5, 0, 0];
    const old = s.conn;
    await s.switchMachine({ id: 'usb', name: 'USB' });
    await until(() => s.settled());
    assert.equal(old.connected, false);
    assert.equal(s.status.mpos[0], 5);
    old.dispatchEvent(new Event('close'));
    assert.equal(s.connected, true);
    // Cevap vermeyen adrese geçerken vazgeçilirse ilk deneme sonradan araya girmez
    s.switchMachine({ id: 'x', name: 'Yok', lastIp: '127.0.0.1', port: 9, wsPort: 9 });
    await s.switchMachine(wifi);
    await until(() => s.settled());
    await new Promise((r) => setTimeout(r, 2300));
    assert.equal(s.machine.id, 'w');
    assert.equal(s.live, true);
    assert.equal(s.sendLine('$J=G91 G21 X5.000 F3000'), true);
    await until(() => net.board.lines.includes('$J=G91 G21 X5.000 F3000'));
  } finally { done(); }
});

// ---- elektrik kesintisi ----

const plasma = (n) => ['G21', 'G90', 'G0 Z10', 'G0 X0 Y0', 'G38.2 Z-100 F300', 'G10 L20 P1 Z0', 'G0 Z3.8', 'M3 S1000', 'G4 P0.5', 'G1 Z1.5 F2500',
  ...Array.from({ length: n }, (_, i) => `G1 X${i + 1} Y0 F2500`), 'M5', 'G0 Z10'].join('\n') + '\n';

test('elektrik kesilir: yeniden bağlanınca neden "power" olur, son kayıt noktası ve günlük kalır', async () => {
  const { net, s, runner, done } = await setup();
  try {
    let power = 0;
    runner.addEventListener('power', () => power++);
    const text = plasma(200);
    await runner.start({ fileName: 'p.nc', text, program: interpret(text) });
    await until(() => net.board.job?.line > 40);
    const last = runner.log.samples.at(-1);
    net.powerCycle();
    await until(() => runner.state === 'interrupted', 9000);
    await until(() => power === 1);
    assert.equal(runner.interruption.reason, 'power');
    assert.equal(runner.interruption.exact, false);
    assert.equal(JobLog.load(runner.logId, runner.log.storage).result, 'power');
    const stop = locateStop(interpret(text), runner.log.samples, { stopAt: runner.interruption.at });
    assert.equal(stop.kind, 'cut');
    assert.ok(Math.abs(stop.point[0] - last[2]) < 15, 'son örneğin yakınında');
    await until(() => s.status?.state === 'Alarm');
  } finally { done(); }
});

test('Wi-Fi koptu, iş bu arada başka nedenle durdu (elektrik gitmedi) → "power" sayılmaz', async () => {
  const { net, runner, done } = await setup();
  try {
    const text = plasma(200);
    await runner.start({ fileName: 'p.nc', text, program: interpret(text) });
    await until(() => net.board.job?.line > 40);
    net.dropClient();
    net.board.externalReset(); // THC sıfırlaması: kart açık kaldı
    await until(() => runner.state === 'interrupted', 9000);
    await until(() => net.board.lines.includes('$#'));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(runner.interruption.reason, 'usb');
  } finally { done(); }
});

test('kesimde hiç prob görülmediyse elektrik kesintisi ayırt edilemez → bağlantı koptu sayılır', async () => {
  const { net, runner, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(300) });
    await until(() => net.board.job?.line > 10);
    net.powerCycle();
    await until(() => runner.state === 'interrupted', 9000);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(runner.interruption.reason, 'usb');
    assert.ok(!net.board.lines.includes('$#'));
  } finally { done(); }
});

test('yarım iş penceresi kapatıldıktan sonra gelen elektrik bilgisi kaydı yeniden "yarım" yapmaz', async () => {
  const { net, runner, done } = await setup();
  try {
    const text = plasma(200);
    await runner.start({ fileName: 'p.nc', text, program: interpret(text) });
    await until(() => net.board.job?.line > 40);
    const st = runner.log.storage;
    runner.addEventListener('change', () => { if (runner.state === 'interrupted') JobLog.markResumed(runner.logId, st); });
    net.powerCycle();
    await until(() => runner.state === 'interrupted', 9000);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(JobLog.lastUnfinished(st), null);
  } finally { done(); }
});
