import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUsbSession } from '../www/js/fluidnc/usb-connection.js';
import { FakeSerial } from '../www/js/dev/fake-serial.js';
import { JobRunner, RECONNECT_WAIT_MS, HALT_TIMEOUT_MS } from '../www/js/job/runner.js';
import { JobLog } from '../www/js/job/log.js';
import { JOB_FILE, RESUME_FILE } from '../www/js/fluidnc/sdfile.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = (s) => new TextEncoder().encode(s);

const until = async (cond, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('zaman aşımı');
    await sleep(5);
  }
};

class MemStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

// n satırlık düz kesim dosyası (sahte kart satır başına 20 ms harcar)
function program(n) {
  const out = ['G21', 'G90'];
  for (let i = 1; i <= n; i++) out.push(`G1 X${i} Y${i % 7} F2500`);
  return out.join('\n') + '\n';
}

// Kart: FakeSerial. transport: fabrikanın döndüreceği taşıyıcı (USB yokken bağlanamayan biri verilebilir)
async function setup({ fakeOpts = {}, runnerOpts = {}, storage: given = null, beforeRunner = null } = {}) {
  const fake = new FakeSerial();
  Object.assign(fake, fakeOpts);
  const box = { plugged: true };
  const dead = { open: () => Promise.reject(new Error('USB yok')), write() {}, close() {}, onData() {}, onDetach() {} };
  const s = createUsbSession(() => (box.plugged ? fake : dead));
  await s.open();
  await until(() => s.settled());
  const storage = given ?? new MemStorage();
  if (beforeRunner) await beforeRunner({ fake, s, storage });
  const log = new JobLog({ storage });
  const runner = new JobRunner({ session: s, log, ...runnerOpts });
  const writes = [];
  const write = fake.write.bind(fake);
  fake.write = (b) => {
    const st = s.conn?.status;
    writes.push({ bytes: Uint8Array.from(b), state: st ? (st.subState == null ? st.state : st.state + ':' + st.subState) : null });
    return write(b);
  };
  const done = () => { runner.dispose(); s.close(); fake.close(); };
  return { fake, s, runner, storage, log, box, writes, done };
}

const realtime = (writes, code) => writes.findIndex((w) => w.bytes.length === 1 && w.bytes[0] === code);

test('sabitler', () => {
  assert.equal(RECONNECT_WAIT_MS, 5000);
  assert.equal(HALT_TIMEOUT_MS, 3000);
});

test('tam iş: yükle → $SD/Run → running → done; kayıt finish(done)', async () => {
  const { fake, s, runner, storage, done } = await setup();
  try {
    const states = [];
    runner.addEventListener('change', () => { if (states.at(-1) !== runner.state) states.push(runner.state); });
    let samples = 0;
    runner.addEventListener('sample', () => samples++);
    const text = program(20);
    const p = runner.start({ fileName: 'parca.nc', text, program: null, meta: { edits: [{ role: 'cutZ', from: 1.5, to: 1.2 }] } });
    assert.equal(runner.state, 'uploading');
    await p;
    assert.equal(runner.state, 'running');
    assert.ok(fake.lines.includes('$SD/Run=/sd/tablet-is.nc'));
    assert.equal(new TextDecoder().decode(fake.files.get(JOB_FILE)).replace(/[\x1a\n]+$/, ''), text.trimEnd()); // XMODEM dolgusu
    await until(() => runner.state === 'done');
    assert.deepEqual(states, ['uploading', 'starting', 'running', 'done']);
    assert.ok(samples >= 3, 'kesim boyunca örnek alındı');
    assert.equal(runner.interruption, null);
    const e = JobLog.load(runner.logId, storage);
    assert.equal(e.result, 'done');
    assert.equal(e.meta.fileName, 'parca.nc');
    assert.equal(e.meta.runFile, JOB_FILE);
    assert.equal(e.meta.text, text);
    assert.deepEqual(e.meta.edits, [{ role: 'cutZ', from: 1.5, to: 1.2 }]);
    assert.deepEqual(e.meta.wco, [0, 0, 0]);
    assert.ok(e.samples.length >= 3);
    const s0 = e.samples.find((x) => x[1] === 'Run');
    assert.equal(s0.length, 6);
    assert.ok(typeof s0[5] === 'number', 'SD yüzdesi kaydedilir');
    assert.equal(JobLog.lastUnfinished(storage), null);
    assert.ok(s.settled() || s.status.state === 'Idle');
  } finally { done(); }
});

test('makine hazır değilken start reddedilir', async () => {
  const { s, runner, done } = await setup();
  try {
    s.sendLine('G0 X1'); // cevap gelene dek yerleşmemiş
    await assert.rejects(runner.start({ fileName: 'a.nc', text: program(3) }), /Makine hazır değil/);
    assert.equal(runner.state, 'idle');
  } finally { done(); }
});

test('startResume devam dosyasını yükleyip çalıştırır', async () => {
  const { fake, runner, storage, done } = await setup();
  try {
    await runner.startResume({ text: program(3), program: null, meta: { fileName: 'parca.nc', from: 'abc' } });
    assert.ok(fake.lines.includes('$SD/Run=/sd/' + RESUME_FILE));
    assert.equal(JobLog.load(runner.logId, storage).meta.runFile, RESUME_FILE);
    await until(() => runner.state === 'done');
  } finally { done(); }
});

test('Duraklat: ! → Hold:0 → 0x18; konum kesin, alarm yok, torç söner', async () => {
  const { fake, runner, storage, writes, done } = await setup({ fakeOpts: { alarmOnReset: true } });
  try {
    await runner.start({ fileName: 'p.nc', text: program(100) });
    await until(() => fake.job && fake.job.line > 10);
    await runner.pause();
    const hold = realtime(writes, 0x21);
    const reset = realtime(writes, 0x18);
    assert.ok(hold >= 0 && reset > hold, '! önce, 0x18 sonra');
    assert.equal(writes[reset].state, 'Hold:0', '0x18 makine tam durunca gönderildi');
    assert.equal(runner.state, 'interrupted');
    assert.equal(runner.interruption.reason, 'pause');
    assert.equal(runner.interruption.exact, true);
    const e = JobLog.load(runner.logId, storage);
    assert.equal(runner.interruption.at, e.samples.at(-1)[0]);
    assert.equal(e.samples.at(-1)[1], 'Hold');
    assert.equal(e.result, 'pause');
    await until(() => fake.job === null);
    await sleep(150);
    assert.notEqual(fake.state, 'Alarm', 'durmuş makine sıfırlandı: alarm/konum kaybı yok');
    assert.equal(JobLog.lastUnfinished(storage), runner.logId);
  } finally { done(); }
});

test('DUR: stopCommands hemen, Hold:0 sonra 0x18; neden stop', async () => {
  const { fake, runner, writes, done } = await setup({ fakeOpts: { alarmOnReset: true } });
  try {
    await runner.start({ fileName: 'p.nc', text: program(100) });
    await until(() => fake.job && fake.job.line > 5);
    const n = writes.length;
    const p = runner.stop();
    assert.equal(writes[n].bytes[0], 0x21, '! hemen gider');
    assert.equal(writes[n + 1].bytes[0], 0x85);
    await p;
    const reset = realtime(writes, 0x18);
    assert.ok(reset > n);
    assert.equal(writes[reset].state, 'Hold:0');
    assert.equal(runner.state, 'interrupted');
    assert.deepEqual({ ...runner.interruption, at: 0 }, { reason: 'stop', at: 0, exact: true });
    await until(() => fake.job === null);
    await sleep(150);
    assert.notEqual(fake.state, 'Alarm');
  } finally { done(); }
});

test('DUR iş yokken: durdurma baytı ve torç kapatma satırı (M3 S0); sıfırlama yok', async () => {
  const { runner, writes, done } = await setup();
  try {
    const n = writes.length;
    await runner.stop();
    const sent = writes.slice(n).filter((w) => w.bytes[0] !== 0x3f).map((w) => (w.bytes.length === 1 ? w.bytes[0] : new TextDecoder().decode(w.bytes).trim()));
    assert.deepEqual(sent, [0x85, 'M3 S0']);
    assert.equal(runner.state, 'idle');
    assert.equal(runner.interruption, null);
  } finally { done(); }
});

test('hız ayarı yalnız kesimde: +10 / -10 / 0', async () => {
  const { fake, runner, done } = await setup();
  try {
    assert.equal(runner.feedOverride(10), false);
    await runner.start({ fileName: 'p.nc', text: program(60) });
    assert.equal(runner.feedOverride(10), true);
    await until(() => fake.feedOv === 110);
    runner.feedOverride(-10); runner.feedOverride(-10);
    await until(() => fake.feedOv === 90);
    runner.feedOverride(0);
    await until(() => fake.feedOv === 100);
    await runner.stop();
  } finally { done(); }
});

test('USB çıkıp 2 s içinde geri gelir, iş sürüyor → running, kesinti yok', async () => {
  const { fake, s, runner, storage, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(200) });
    await until(() => fake.job && fake.job.line > 10);
    const oldConn = s.conn;
    fake.detach();
    await until(() => !s.connected);
    assert.equal(runner.state, 'running', 'kopunca hemen kesinti yazılmaz');
    assert.equal(runner.linkLost, true);
    await until(() => s.conn !== oldConn && s.live, 4000); // oturum 2 s sonra yeniden bağlanır
    const before = JobLog.load(runner.logId, storage);
    await until(() => runner.linkLost === false);
    assert.equal(runner.state, 'running');
    assert.equal(runner.interruption, null);
    await until(() => runner.state === 'done', 6000);
    const e = JobLog.load(runner.logId, storage);
    assert.equal(e.result, 'done');
    assert.ok(e.samples.length > before.samples.length, 'kayıt yeni bağlantıda sürdü');
  } finally { done(); }
});

test('USB çıkıp gelmez → süre dolunca interrupted(usb), at = son örnek', async () => {
  const { fake, s, runner, storage, box, done } = await setup({ runnerOpts: { reconnectMs: 400 } });
  try {
    await runner.start({ fileName: 'p.nc', text: program(200) });
    await until(() => fake.job && fake.job.line > 10);
    box.plugged = false;
    fake.detach();
    await sleep(200);
    assert.equal(runner.state, 'running');
    await until(() => runner.state === 'interrupted');
    assert.equal(runner.interruption.reason, 'usb');
    assert.equal(runner.interruption.exact, false);
    const e = JobLog.load(runner.logId, storage);
    assert.equal(e.result, 'usb');
    assert.equal(runner.interruption.at, e.samples.at(-1)[0]);
  } finally { done(); }
});

test('kesinti(usb) sonrası geç bağlanır, iş sürüyor → yeniden running', async () => {
  const { fake, s, runner, storage, box, done } = await setup({ runnerOpts: { reconnectMs: 300 } });
  try {
    await runner.start({ fileName: 'p.nc', text: program(250) });
    await until(() => fake.job && fake.job.line > 10);
    box.plugged = false;
    fake.detach();
    await until(() => runner.state === 'interrupted');
    assert.equal(JobLog.lastUnfinished(storage), runner.logId);
    box.plugged = true; // Android izni sonradan verildi
    await until(() => runner.state === 'running', 4000);
    assert.equal(runner.interruption, null);
    assert.equal(JobLog.load(runner.logId, storage).result, null);
    await runner.stop();
  } finally { done(); }
});

test('kablo takılınca kart Idle (iş bitmiş/sıfırlanmış) → done değil, kesinti', async () => {
  const { fake, runner, done } = await setup({ runnerOpts: { reconnectMs: 5000 } });
  try {
    await runner.start({ fileName: 'p.nc', text: program(200) });
    await until(() => fake.job && fake.job.line > 10);
    fake.detach();
    fake._stopJob(); fake._setState('Idle'); // kopukken kart yeniden başladı
    await until(() => runner.state !== 'running', 4000);
    assert.equal(runner.state, 'interrupted');
    assert.equal(runner.interruption.reason, 'usb');
  } finally { done(); }
});

test('karşılama satırı (THC sıfırlaması) → interrupted(reset); ALARM:3 önce gelse de', async () => {
  for (const alarmOnReset of [false, true]) {
    const { fake, runner, done } = await setup({ fakeOpts: { alarmOnReset } });
    try {
      await runner.start({ fileName: 'p.nc', text: program(100) });
      await until(() => fake.job && fake.job.line > 5);
      fake.externalReset(); // Nano uart1'den 0x18 gönderdi
      await until(() => runner.state === 'interrupted');
      assert.equal(runner.interruption.reason, 'reset', 'alarmOnReset=' + alarmOnReset);
      assert.equal(runner.interruption.exact, false);
    } finally { done(); }
  }
});

test('ALARM → interrupted(alarm)', async () => {
  for (const [inject, reason] of [[(f) => f.alarm(1), 'alarm']]) {
    const { fake, runner, done } = await setup();
    try {
      await runner.start({ fileName: 'p.nc', text: program(100) });
      await until(() => fake.job && fake.job.line > 5);
      inject(fake);
      await until(() => runner.state === 'interrupted');
      assert.equal(runner.interruption.reason, reason);
    } finally { done(); }
  }
});

test('iş yokken Run görülür → yalnız foreign olayı', async () => {
  const { fake, runner, done } = await setup();
  try {
    let foreign = 0;
    runner.addEventListener('foreign', () => foreign++);
    fake.files.set('baska.nc', enc(program(30)));
    fake.foreignCommand('$SD/Run=/sd/baska.nc'); // başka cihaz (Wi-Fi) işi başlattı
    await until(() => foreign > 0);
    await sleep(250);
    assert.equal(foreign, 1, 'aynı iş için bir kez');
    assert.equal(runner.state, 'idle');
    assert.equal(runner.interruption, null);
  } finally { done(); }
});

test('kesimde SD başka dosya gösterir → interrupted(other)', async () => {
  const { fake, runner, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(100) });
    await until(() => fake.job && fake.job.line > 5);
    fake.job.name = 'baska.nc';
    await until(() => runner.state === 'interrupted');
    assert.equal(runner.interruption.reason, 'other');
  } finally { done(); }
});

// --- Düzeltme turu 1 ---

// İki kontür: her biri prob + G10 L20 P1 Z-2.3 ile Z sıfırını yeniden yazar (gerçek plazma dosyaları gibi)
function probedProgram() {
  const out = ['G21', 'G90'];
  for (let c = 0; c < 2; c++) {
    out.push(`G0 X${c * 50} Y0`, 'G38.2 Z-50 F500', 'G10 L20 P1 Z-2.3', 'G0 Z3.8', 'G1 Z1.5 F1000');
    for (let i = 1; i <= 30; i++) out.push(`G1 X${c * 50 + i} Y${i % 5} F2500`);
    out.push('G0 Z10');
  }
  return out.join('\n') + '\n';
}

test('kontür başında prob + G10 ile WCO değişir: örnek Z program Z\'siyle aynı', async () => {
  const { runner, storage, done } = await setup({ fakeOpts: { wcoEvery: 10, probeZ: [-40, -45] } });
  try {
    await runner.start({ fileName: 'p.nc', text: probedProgram() });
    await until(() => runner.state === 'done', 6000);
    const e = JobLog.load(runner.logId, storage);
    const allowed = new Set([0, -40, -2.3, 3.8, 1.5, 10, -7.3]); // -40/-7.3: prob anında eski sıfıra göre
    const bad = e.samples.filter((s) => s[1] === 'Run' && !allowed.has(s[4]));
    assert.deepEqual(bad, []);
    assert.ok(e.samples.filter((s) => s[4] === 1.5).length > 10, 'kesim yüksekliği örnekleri');
    assert.ok(e.notes.some((n) => n.kind === 'wco'), 'WCO değişimi kayda not edildi');
  } finally { done(); }
});

test('DUR: tabletin izlemediği iş (başka cihaz) de Hold:0 sonra 0x18 ile bitirilir', async () => {
  const { fake, runner, writes, done } = await setup({ fakeOpts: { alarmOnReset: true } });
  try {
    fake.files.set('baska.nc', enc(program(100)));
    fake.foreignCommand('$SD/Run=/sd/baska.nc');
    await until(() => runner.session.status?.state === 'Run');
    const n = writes.length;
    await runner.stop();
    const reset = realtime(writes, 0x18);
    assert.ok(reset > n, '0x18 gönderildi');
    assert.equal(writes[reset].state, 'Hold:0');
    await until(() => fake.job === null);
    await sleep(150);
    assert.notEqual(fake.state, 'Alarm');
  } finally { done(); }
});

test('error: satırı ama iş sürüyor → kesinti yok, not edilir; iş biter', async () => {
  const { fake, runner, storage, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(60) });
    await until(() => fake.job && fake.job.line > 5);
    fake.inject('error:20'); // tabletin kendi satırına cevap (ör. jog)
    await sleep(300);
    assert.equal(runner.state, 'running');
    await until(() => runner.state === 'done');
    assert.ok(JobLog.load(runner.logId, storage).notes.some((n) => n.kind === 'error' && n.code === 20));
  } finally { done(); }
});

test('error: satırı ve iş durdu → interrupted(error)', async () => {
  const { fake, runner, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(100) });
    await until(() => fake.job && fake.job.line > 5);
    fake.inject('error:20');
    fake._stopJob(); fake._setState('Idle');
    await until(() => runner.state !== 'running');
    assert.equal(runner.state, 'interrupted');
    assert.equal(runner.interruption.reason, 'error');
  } finally { done(); }
});

test('$SD/Run gönderildi, ok gelmeden USB koptu → başlamış sayılır, yeniden bağlanınca sürer', async () => {
  const { fake, s, runner, done } = await setup();
  try {
    const cmd = fake._command.bind(fake);
    fake._command = (line) => { cmd(line); if (line.startsWith('$SD/Run=')) fake.detach(); };
    await runner.start({ fileName: 'p.nc', text: program(200) });
    assert.equal(runner.state, 'running');
    assert.equal(runner.linkLost, true);
    await until(() => runner.linkLost === false, 4000);
    assert.equal(runner.state, 'running');
    await runner.stop();
  } finally { done(); }
});

test('Duraklatırken makine Alarm görünür → exact false', async () => {
  const { fake, runner, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(100) });
    await until(() => fake.job && fake.job.line > 5);
    const p = runner.pause();
    fake._stopJob(); fake._setState('Alarm'); // satırsız alarm (yalnız durum raporunda)
    await p;
    assert.equal(runner.state, 'interrupted');
    assert.equal(runner.interruption.exact, false);
  } finally { done(); }
});

test('Duraklatırken USB koptu; yeniden bağlanınca Hold:0 → 0x18 gönderilir', async () => {
  const { fake, runner, writes, done } = await setup({ fakeOpts: { alarmOnReset: true } });
  try {
    await runner.start({ fileName: 'p.nc', text: program(200) });
    await until(() => fake.job && fake.job.line > 5);
    const p = runner.pause(); // '!' gitti
    fake.detach();            // Hold:0 görülmeden koptu
    await p;
    assert.equal(runner.state, 'interrupted');
    assert.equal(runner.interruption.exact, false);
    assert.equal(realtime(writes, 0x18), -1, 'kopukken 0x18 gidemez');
    await until(() => realtime(writes, 0x18) >= 0, 4000);
    assert.equal(writes[realtime(writes, 0x18)].state, 'Hold:0');
    await until(() => fake.job === null);
    await sleep(150);
    assert.notEqual(fake.state, 'Alarm');
  } finally { done(); }
});

// ---- Görev 11 düzeltme turu 1: iş sıfırı bilinmeden kesim kaydı tutulmaz ----

test('kart WCO bildirmedi → start reddedilir (kayda 0,0 yazılmaz)', async () => {
  const { runner, fake, done } = await setup({ fakeOpts: { sendWco: false }, runnerOpts: { wcoWaitMs: 300 } });
  try {
    await assert.rejects(runner.start({ fileName: 'p.nc', text: program(5) }), /İş sıfırı/);
    assert.equal(runner.state, 'idle');
    assert.ok(!fake.lines.some((l) => l.startsWith('$SD/Run')));
  } finally { done(); }
});

test('FakeSerial bağlanınca ilk raporda WCO gönderir (wcoEvery seyrek olsa da); kayıt kartın WCO\'sunu tutar', async () => {
  const { runner, fake, log, done } = await setup({ fakeOpts: { wcoEvery: 50, wco: [-900, -650, -40] } });
  try {
    await runner.start({ fileName: 'p.nc', text: program(5) });
    assert.deepEqual(log.entry.meta.wco, [-900, -650, -40]);
    await until(() => runner.state === 'done');
  } finally { done(); fake.close(); }
});

// ---- Son düzeltme dalgası ----
import { uploadFile } from '../www/js/fluidnc/sdfile.js';

// Tek kontürlü (M3 … M5) dosya ve ardından uzun bir torç kapalı kuyruk
function torchProgram(cut = 20, tail = 30) {
  const out = ['G21', 'G90', 'G0 X0 Y0', 'M3 S1000'];
  for (let i = 1; i <= cut; i++) out.push(`G1 X${i} Y0 F2500`);
  out.push('M5');
  for (let i = 1; i <= tail; i++) out.push(`G0 X${100 + i} Y5`);
  return out.join('\n') + '\n';
}

test('error: ile iş durdu → ilk Idle raporunda 0x18 (torç söner), konum korunur', async () => {
  const { fake, runner, writes, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(100) });
    await until(() => fake.job && fake.job.line > 5);
    fake.inject('error:20');
    fake._stopJob(); fake._setState('Idle');
    await until(() => runner.state === 'interrupted');
    assert.equal(runner.interruption.reason, 'error');
    await until(() => realtime(writes, 0x18) >= 0);
    assert.equal(writes[realtime(writes, 0x18)].state, 'Idle');
    await sleep(250);
    assert.equal(writes.filter((w) => w.bytes.length === 1 && w.bytes[0] === 0x18).length, 1, 'bir kez');
  } finally { done(); }
});

test('iş erken bitti (SD sonuna gelinmedi, hata/karşılama yok) → done değil, interrupted(reset) + 0x18', async () => {
  const { fake, runner, storage, writes, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(100) });
    await until(() => fake.job && fake.job.line > 30);
    fake._stopJob(); fake._setState('Idle'); // ör. THC Nano gecikmede sıfırladı, karşılama USB'ye gelmedi
    await until(() => runner.state !== 'running');
    assert.equal(runner.state, 'interrupted');
    assert.equal(runner.interruption.reason, 'reset');
    assert.equal(JobLog.load(runner.logId, storage).result, 'reset');
    await until(() => realtime(writes, 0x18) >= 0);
  } finally { done(); }
});

test('dismiss: yarım kalan iş ekrandan kalkar (interrupted → idle); süren işe dokunmaz', async () => {
  const { fake, runner, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(100) });
    await until(() => fake.job && fake.job.line > 10);
    runner.dismiss();
    assert.equal(runner.state, 'running');
    fake._stopJob(); fake._setState('Idle');
    await until(() => runner.state === 'interrupted');
    runner.dismiss();
    assert.equal(runner.state, 'idle');
  } finally { done(); }
});

test('kart dosyayı erken okuyup kapattı (SD alanı Run sürerken kayboldu) → iş bitince done (FluidNC 4.0.3, küçük dosya)', async () => {
  const { fake, runner, done } = await setup({ fakeOpts: { deferRunAck: false } }); // 4.0.3: 'ok' iş başlarken gelir
  try {
    await runner.start({ fileName: 'p.nc', text: program(100) });
    await until(() => fake.job && fake.job.line > 30);
    await sleep(150); // SD yüzdesi (düşük) bir kez görülsün
    fake.hideSd = true;
    await sleep(300); // Run + SD'siz raporlar
    assert.equal(runner.state, 'running');
    fake._stopJob(); fake.mpos = [100, 100 % 7, 0]; fake._setState('Idle'); // kuyruk boşaldı: makine program sonunda
    await until(() => runner.state !== 'running');
    assert.equal(runner.state, 'done');
  } finally { done(); }
});

test('kart dosyayı iş ortasında kapattı (SD alanı kayboldu, makine program sonunda değil) → done değil, kesinti', async () => {
  const { fake, runner, done } = await setup({ fakeOpts: { deferRunAck: false } });
  try {
    await runner.start({ fileName: 'p.nc', text: program(100) });
    await until(() => fake.job && fake.job.line > 30);
    await sleep(150);
    fake.hideSd = true;
    await sleep(300);
    fake._stopJob(); fake._setState('Idle'); // torç yolun ortasında kaldı
    await until(() => runner.state !== 'running');
    assert.equal(runner.state, 'interrupted');
    assert.equal(runner.interruption.reason, 'reset');
  } finally { done(); }
});

test('son SD yüzdesi raporlarda kaçsa da kartın bitiş ok\'u gelince iş done sayılır', async () => {
  const { fake, runner, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(100) });
    await until(() => fake.job && fake.job.line > 30);
    fake._stopJob('ok'); fake._setState('Idle');
    await until(() => runner.state !== 'running');
    assert.equal(runner.state, 'done');
  } finally { done(); }
});

test('son kontürün torç kapatma satırı geçildiyse kuyrukta biten iş done sayılır; öncesinde bitense kesinti', async () => {
  const text = torchProgram(20, 40);
  {
    const { fake, runner, done } = await setup();
    try {
      await runner.start({ fileName: 'p.nc', text });
      const m5 = fake.job.lines.indexOf('M5');
      await until(() => fake.job && fake.job.line > m5 + 15);
      await sleep(120); // bir durum raporu SD yüzdesini görsün
      fake._stopJob('ok'); fake._setState('Idle');
      await until(() => runner.state !== 'running');
      assert.equal(runner.state, 'done');
    } finally { done(); }
  }
  {
    const { fake, runner, done } = await setup();
    try {
      await runner.start({ fileName: 'p.nc', text });
      await until(() => fake.job && fake.job.line > 10);
      fake._stopJob(); fake._setState('Idle');
      await until(() => runner.state !== 'running');
      assert.equal(runner.state, 'interrupted');
      assert.equal(runner.interruption.reason, 'reset');
    } finally { done(); }
  }
});

test('error: sonrası rapor Idle ama SD alanı var (G4 beklemesi) → iş sürüyor sayılır', async () => {
  const { fake, runner, done } = await setup();
  try {
    await runner.start({ fileName: 'p.nc', text: program(60) });
    await until(() => fake.job && fake.job.line > 5);
    fake._pauseJob(); fake._setState('Idle'); // SD işi G4'te: Idle + SD
    fake.inject('error:20');
    await sleep(350);
    assert.equal(runner.state, 'running');
    fake._setState('Run'); fake._runJob();
    await until(() => runner.state === 'done');
  } finally { done(); }
});

test('uygulama yeniden açıldı, tabletin işi sürüyor → aynı kayda yeniden bağlanır (pencere/uyarı yok)', async () => {
  const storage = new MemStorage();
  const text = program(150);
  let oldId;
  const { fake, runner, done } = await setup({
    storage,
    beforeRunner: async ({ fake: f }) => {
      const prev = new JobLog({ storage });
      oldId = prev.start({ fileName: 'p.nc', runFile: JOB_FILE, text, edits: {}, wco: [0, 0, 0], startedAt: Date.now() });
      prev.add([Date.now(), 'Run', 1, 1, 0, 1]);
      prev.flush(); // uygulama burada kapandı (sonuç yazılmadı)
      f.files.set(JOB_FILE, enc(text));
      f.foreignCommand('$SD/Run=/sd/' + JOB_FILE);
    },
  });
  try {
    let foreign = 0;
    runner.addEventListener('foreign', () => foreign++);
    await until(() => runner.state === 'running');
    assert.equal(runner.logId, oldId);
    assert.equal(runner.runFile, JOB_FILE);
    assert.equal(foreign, 0);
    await until(() => runner.state === 'done', 6000);
    const e = JobLog.load(oldId, storage);
    assert.equal(e.result, 'done');
    assert.ok(e.samples.length > 3, 'örnekler aynı kayda sürdü');
    assert.equal(e.samples[0][2], 1, 'eski örnekler korundu');
    assert.equal(JobLog.lastUnfinished(storage), null);
  } finally { done(); }
});

test('yeniden açılışta başka dosya çalışıyorsa (kayıt eşleşmez) bağlanılmaz, yalnız uyarı', async () => {
  const storage = new MemStorage();
  const { fake, runner, done } = await setup({
    storage,
    beforeRunner: async () => {
      const prev = new JobLog({ storage });
      prev.start({ fileName: 'p.nc', runFile: RESUME_FILE, text: program(5), edits: {}, wco: [0, 0, 0] });
    },
  });
  try {
    let foreign = 0;
    runner.addEventListener('foreign', () => foreign++);
    fake.files.set(JOB_FILE, enc(program(80)));
    fake.foreignCommand('$SD/Run=/sd/' + JOB_FILE);
    await until(() => foreign > 0);
    assert.equal(runner.state, 'idle');
  } finally { done(); }
});

test('WCO beklenirken makine yerleşik değil oldu → start reddedilir', async () => {
  const { fake, runner, done } = await setup({ fakeOpts: { sendWco: false }, runnerOpts: { wcoWaitMs: 1500 } });
  try {
    const p = runner.start({ fileName: 'p.nc', text: program(5) });
    await sleep(150);
    fake._setState('Run'); fake.sendWco = true; fake._wcoDirty = true;
    await assert.rejects(p, /Makine hazır değil/);
    assert.equal(runner.state, 'idle');
    assert.ok(!fake.lines.some((l) => l.startsWith('$SD/Run')));
  } finally { done(); }
});

test('önceki bağlantının WCO\'su yeni bağlantıda kullanılmaz → start reddedilir', async () => {
  const { fake, s, runner, done } = await setup({ runnerOpts: { wcoWaitMs: 300 } });
  try {
    await until(() => s.status?.wcoKnown);
    await sleep(150);
    const old = s.conn;
    fake.sendWco = false;
    fake.detach();
    await until(() => s.conn !== old && s.settled(), 5000);
    await assert.rejects(runner.start({ fileName: 'p.nc', text: program(5) }), /İş sıfırı/);
  } finally { done(); }
});

test('yükleme sırasında bağlantı koparsa uploadFile hemen hata verir', async () => {
  const { fake, s, done } = await setup();
  try {
    const rx = fake._rxWrite.bind(fake);
    fake._rxWrite = () => {}; // kart cevap vermiyor (ACK yok)
    const t0 = Date.now();
    const p = uploadFile(s, 'x.nc', program(30), null);
    p.catch(() => {});
    await sleep(200);
    fake.detach();
    await assert.rejects(p);
    assert.ok(Date.now() - t0 < 2000, 'beklemeden: ' + (Date.now() - t0) + ' ms');
    fake._rxWrite = rx;
  } finally { done(); }
});

test('ham kipte (yükleme) safetyStop 0x85 göndermez; normalde gönderir', async () => {
  const { s, writes, done } = await setup();
  try {
    s.conn.rawMode(() => {});
    let n = writes.length;
    s.safetyStop();
    assert.equal(writes.slice(n).filter((w) => w.bytes[0] === 0x85).length, 0);
    s.conn.rawMode(null);
    n = writes.length;
    s.safetyStop();
    assert.equal(writes.slice(n).filter((w) => w.bytes[0] === 0x85).length, 1);
  } finally { done(); }
});
