import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBlackbox, BlackboxWatcher, MAX_EVENTS, GAP_MS, BOOT_WAIT_MS, eventText } from '../www/js/job/blackbox.js';

class MemStorage {
  constructor() { this.map = new Map(); this.fail = 0; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { if (this.fail > 0) { this.fail--; throw new Error('Quota'); } this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

function setup() {
  const box = createBlackbox(new MemStorage());
  let t = 1000;
  const w = new BlackboxWatcher({ box, now: () => t });
  return { box, w, tick: (ms) => { t += ms; }, kinds: () => box.list().reverse().map((e) => e.kind) };
}
const snap = (o = {}) => ({ connected: true, boardName: null, noConfig: false, state: 'Idle', mpos: [10.04, 20, 3], sd: null, job: 'idle', file: null, ...o });

test('kara kutu: en çok MAX_EVENTS olay tutar, yeni üstte', () => {
  const box = createBlackbox(new MemStorage());
  for (let i = 0; i < MAX_EVENTS + 5; i++) box.add({ t: i, kind: 'x' });
  const l = box.list();
  assert.equal(l.length, MAX_EVENTS);
  assert.equal(l[0].t, MAX_EVENTS + 4);
});

test('kara kutu: depo doluysa hata fırlatmaz', () => {
  const st = new MemStorage();
  const box = createBlackbox(st);
  box.add({ t: 1, kind: 'a' });
  st.fail = 5;
  assert.doesNotThrow(() => box.add({ t: 2, kind: 'b' }));
  st.map.set('karakutu', '{bozuk');
  assert.deepEqual(box.list(), []);
});

test('izleyici: kesim sırasında kopma bağlamıyla yazılır, geri gelince süre yazılır', () => {
  const { box, w, tick, kinds } = setup();
  w.session(snap());
  w.session(snap({ state: 'Run', job: 'running', file: 'a.nc', sd: 42.4, mpos: [100.26, 50, 1] }));
  tick(500);
  w.session(snap({ connected: false }));
  tick(4000);
  w.session(snap());
  assert.deepEqual(kinds(), ['back', 'lost', 'back']);
  const [back, lost, first] = box.list();
  assert.equal(first.first, true);
  assert.deepEqual({ job: lost.job, file: lost.file, sd: lost.sd, state: lost.state, pos: lost.pos }, { job: 'running', file: 'a.nc', sd: 42, state: 'Run', pos: [100.3, 50, 1] });
  assert.equal(back.gapMs, 4000);
  assert.equal(eventText(lost)[2], 'err');
});

test('izleyici: ayarsız açılış ve normal ad ayrı yazılır, aynı ad yinelenmez', () => {
  const { w, kinds } = setup();
  w.session(snap());
  w.session(snap({ boardName: 'Plazma' }));
  w.session(snap({ boardName: 'Plazma' }));
  w.reset();
  w.session(snap({ boardName: null }));
  w.session(snap({ boardName: 'Default (Test Drive)', noConfig: true }));
  assert.deepEqual(kinds(), ['back', 'board', 'reset', 'noconfig']);
});

test('izleyici: durum boşluğu yalnız kesimde ve seyrek yazılır', () => {
  const { w, tick, kinds } = setup();
  w.session(snap());
  w.status(snap());
  tick(GAP_MS + 500);
  w.status(snap()); // boşta: yazılmaz
  const run = snap({ job: 'running', state: 'Run' });
  tick(GAP_MS + 500);
  w.status(run);
  tick(GAP_MS + 500);
  w.status(run); // 5 sn dolmadan ikinci boşluk yazılmaz
  assert.deepEqual(kinds(), ['back', 'gap']);
});

test('izleyici: açılış kaydı bir kez sorulur, çökme izi yakalanır', () => {
  const { box, w, tick } = setup();
  w.session(snap());
  assert.equal(w.bootDue, false); // ad henüz bilinmiyor
  w.session(snap({ boardName: 'Plazma' }));
  assert.equal(w.bootDue, true);
  w.bootStart();
  assert.equal(w.bootDue, false);
  w.message('ERR: Showing startup log from previous panic');
  w.message('INFO: FluidNC v4.0.3');
  assert.equal(w.bootTick(), false);
  tick(BOOT_WAIT_MS);
  assert.equal(w.bootTick(), true);
  const e = box.list()[0];
  assert.equal(e.kind, 'boot');
  assert.equal(e.panic, true);
  assert.equal(e.errs.length, 1);
  assert.match(eventText(e)[0], /ÇÖKME/);
  assert.equal(w.bootDue, false);
  w.reset(); // kart yeniden başladı: yeniden sorulur
  w.session(snap({ boardName: 'Plazma' }));
  assert.equal(w.bootDue, true);
});

test('izleyici: açılış kaydına cevap gelmezse olay yazılmaz, yeniden denenir', () => {
  const { w, tick, kinds } = setup();
  w.session(snap());
  w.session(snap({ boardName: 'Plazma' }));
  w.bootStart();
  tick(BOOT_WAIT_MS);
  w.bootTick();
  assert.deepEqual(kinds(), ['back', 'board']);
  assert.equal(w.bootDue, true);
});

test('izleyici: kesim başladı / bitti / yarıda kaldı; duraklatma yeni başlangıç sayılmaz', () => {
  const { w, kinds } = setup();
  w.job('uploading', 'a.nc');
  w.job('running', 'a.nc');
  w.job('pausing', 'a.nc');
  w.job('running', 'a.nc');
  w.job('interrupted', 'a.nc', 'usb');
  w.job('idle', 'a.nc');
  w.job('running', 'a.nc');
  w.job('done', 'a.nc');
  assert.deepEqual(kinds(), ['job', 'job', 'job', 'job']);
});

test('izleyici: kartın hata satırı bağlamıyla yazılır, 5 sn içinde yinelenmez, açılış kaydında ayrı toplanır', () => {
  const { box, w, tick, kinds } = setup();
  w.session(snap({ boardName: 'Plazma' }));
  w.session(snap({ boardName: 'Plazma', job: 'running', state: 'Idle', sd: 34.9, file: 'a.nc' }));
  assert.equal(w.cardText('error:33'), true);
  assert.equal(w.cardText('error:33'), false);
  tick(6000);
  assert.equal(w.cardText('error:33'), true);
  assert.deepEqual(kinds(), ['back', 'board', 'text', 'text']);
  const e = box.list()[0];
  assert.deepEqual({ text: e.text, job: e.job, sd: e.sd }, { text: 'error:33', job: 'running', sd: 35 });
  assert.match(eventText(e)[0], /error:33/);
  w.bootStart();
  assert.equal(w.cardText('ERR: bir sey'), false); // açılış kaydına gider
  tick(BOOT_WAIT_MS);
  w.bootTick();
  assert.equal(box.list()[0].kind, 'boot');
});
