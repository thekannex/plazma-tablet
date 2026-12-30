// Yatay düzen: solda büyük çizim, sağda sekmeli panel, altta her ekranda durum şeridi + DUR.
//
// Sekme kaydı (Görev 11 bunu kullanır):
//   layout.registerTab(id, label, render)
//     render(body, app) → temizleme işlevi (isteğe bağlı). Sekme her seçilişte boş gövdeye yeniden çizilir.
//     Aynı id ile yeniden kaydedilirse yeri değişmez, yalnız çizim işlevi değişir (yer tutucuyu değiştirmek için).
//   layout.select(id), layout.current, layout.rerender() (açık sekmeyi baştan çiz)
//   layout.setTabBadge(id, text|null) (ör. 'KESİMDE'), layout.previewHost (çizim kutusu)
import { h } from './dom.js';
import { closeKeypad } from './keypad.js';
import { createScrollbar } from './scrollbar.js';
import { stateLabel, stateClass } from './common.js';
import { createAlarmCard } from './alarm-card.js';
import { renderMachines } from './machines.js';
import { jobPill } from '../job/precheck.js';
import { openResumeDialog, isResumeDialogOpen } from './resume-dialog.js';

export function createLayout(root, app) {
  const canvas = h('canvas', { class: 'pv-canvas', 'aria-label': 'Kesim yolu çizimi' });
  const pvEmpty = h('div', { class: 'pv-empty' });
  const pvInfo = h('div', { class: 'pv-info' });
  const pvLegend = h('div', { class: 'pv-legend' },
    h('span', { class: 'lg-cut' }, 'kesim'), h('span', { class: 'lg-rapid' }, 'boşta'),
    h('span', { class: 'lg-pierce' }, '✕ delme'), h('span', { class: 'lg-torch' }, '● torç'));
  const alarm = createAlarmCard(app);
  const previewHost = h('section', { id: 'preview' }, canvas, pvEmpty, pvInfo, pvLegend, alarm.el);

  const tabbar = h('nav', { id: 'tabbar', role: 'tablist' });
  const body = h('div', { id: 'tabbody', class: 'scroll', role: 'tabpanel' });
  const sbar = createScrollbar(body);
  const panel = h('aside', { id: 'panel' }, tabbar, h('div', { id: 'tabwrap' }, body, sbar.el));

  const strip = createStrip(app, { onState: () => { layout.hideMachines(); alarm.show(); }, onLink: () => layout.toggleMachines() });
  const machines = h('section', { id: 'machines', hidden: true });
  let machinesOff = null; // açık makineler ekranının temizleyicisi
  root.replaceChildren(h('div', { id: 'main' }, previewHost, panel, machines), strip.el);

  const tabs = new Map(); // id → { label, render, btn, badge }
  let current = null;
  let cleanup = null;

  function paintTabs() {
    for (const [id, t] of tabs) {
      t.btn.classList.toggle('on', id === current);
      t.btn.setAttribute('aria-selected', id === current ? 'true' : 'false');
    }
  }

  function draw() {
    closeKeypad(); // sekme değişince açık tuş takımı kapanır
    try { cleanup?.(); } catch { /* yok say */ }
    cleanup = null;
    body.replaceChildren();
    body.scrollTop = 0;
    const t = tabs.get(current);
    if (!t) return;
    const r = t.render(body, app);
    cleanup = typeof r === 'function' ? r : null;
    sbar.show(!!t.opts.scrollbar);
  }

  const layout = {
    canvas,
    previewHost,
    pvEmpty,
    pvInfo,
    strip,
    get current() { return current; },

    registerTab(id, label, render, opts = {}) {
      const old = tabs.get(id);
      if (old) {
        old.label = label;
        old.render = render;
        old.opts = opts;
        old.text.textContent = label;
        if (current === id) draw();
        return;
      }
      const text = h('span', {}, label);
      const badge = h('i', { class: 'badge', hidden: true });
      const btn = h('button', {
        role: 'tab', dataset: { tab: id },
        onclick: () => { app.fb?.press(); layout.select(id); },
      }, text, badge);
      tabs.set(id, { label, render, opts, btn, text, badge });
      tabbar.append(btn);
      if (!current) layout.select(id);
    },

    select(id) {
      if (!tabs.has(id)) return;
      current = id;
      paintTabs();
      draw();
    },

    showMachines() {
      if (machinesOff) return;
      closeKeypad();
      machines.hidden = false;
      machinesOff = renderMachines(machines, app);
    },
    hideMachines() {
      if (!machinesOff) return;
      machinesOff();
      machinesOff = null;
      closeKeypad();
      machines.hidden = true;
      machines.replaceChildren();
    },
    toggleMachines() { if (machinesOff) layout.hideMachines(); else if (app.canSwitch()) layout.showMachines(); },

    rerender() { draw(); },

    setTabBadge(id, text) {
      const t = tabs.get(id);
      if (!t) return;
      t.badge.hidden = !text;
      t.badge.textContent = text ?? '';
    },
  };
  return layout;
}

// --- alt şerit: bağlantı (dokununca makineler ekranı), makine durumu, X/Y/Z (iş), dosya adı, DUR ---

const fmtPos = (v) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(1));

function linkText(s) {
  const usb = s.machine.id === 'usb';
  if (s.live) return [usb ? 'USB BAĞLI' : 'WI‑FI BAĞLI', 'ok'];
  if (s.connected) return ['CEVAP YOK', 'warn'];
  if (s.connecting) return ['BAĞLANIYOR…', 'warn'];
  return [usb ? 'KABLOYU TAKIN' : 'WI‑FI YOK', 'err'];
}

export function createStrip(app, { onState, onLink } = {}) {
  const usb = h('button', { class: 'pill', 'aria-label': 'Makineler: bağlantıyı seç', onclick: () => { app.fb?.press(); onLink?.(); } });
  const state = h('span', { class: 'pill', onclick: () => onState?.() }); // gizlenen alarm kartını geri açar
  const ax = ['X', 'Y', 'Z'].map((a) => h('span', { class: 'v' }));
  const pos = h('div', { class: 'pos' }, ...['X', 'Y', 'Z'].flatMap((a, i) => [h('b', {}, a), ax[i]]));
  let jobTap = false;
  // YARIM KALDI etiketine dokunmak devam penceresini açar (Kapat / Yok say ile etiket de kalkar)
  const job = h('span', {
    class: 'pill job', hidden: true,
    onclick: () => {
      const r = app.runner;
      if (!jobTap || !r?.logId || isResumeDialogOpen()) return;
      app.fb?.press();
      openResumeDialog(app, { logId: r.logId, interruption: r.interruption ? { ...r.interruption } : null });
    },
  });
  const file = h('span', { class: 'fname' });
  const stop = h('button', {
    id: 'stop', type: 'button',
    'aria-label': 'Dur: makineyi durdur. 1,5 saniye basılı tutunca yumuşak sıfırlama',
  }, h('span', { class: 'm' }), 'DUR');
  bindStop(stop, app);
  const el = h('footer', { id: 'strip' }, usb, state, pos, job, file, stop);

  let progress = null; // yükleme yüzdesi

  function update() {
    const s = app.session;
    const [ut, uc] = linkText(s);
    usb.textContent = ut;
    usb.className = 'pill link ' + uc;
    if (!s.live && s.error && !s.connected) usb.title = s.error;
    state.textContent = stateLabel(s);
    state.className = 'pill ' + (s.connected ? stateClass(s) : 'off');
    // bağlı değilken USB etiketi zaten söylüyor; dar ekranda (M8: 853 px) yer açılsın
    state.hidden = !s.connected;
    const w = s.live ? s.status?.wpos : null;
    ax.forEach((e, i) => { e.textContent = fmtPos(w?.[i]); });

    const { text: jt, cls: jc, tap } = jobPill(app.runner, progress);
    jobTap = tap;
    job.hidden = !jt;
    job.textContent = jt;
    job.className = 'pill job ' + jc;

    file.textContent = app.file ? app.file.name : 'Dosya yok';
    file.classList.toggle('none', !app.file);
  }

  app.session.addEventListener('change', update);
  app.runner?.addEventListener('change', () => { if (app.runner.state !== 'uploading') progress = null; update(); });
  app.runner?.addEventListener('progress', (e) => {
    const { done, total } = e.detail;
    progress = total ? Math.floor((done / total) * 100) : null;
    update();
  });
  app.addEventListener('file', update);
  update();
  return { el, update, stopButton: stop };
}

// DUR: basıldığı an durdurur (iş yürüyorsa yürütücü üzerinden: tam durunca 0x18 ile torç söner);
// 1,5 s basılı tutulursa yumuşak sıfırlama (0x18) da gönderilir. Bağlantı yükleme (ham) kipindeyken
// de çalışır: UsbConnection DUR baytlarını (0x18, 0x85, '!') ham kipte de geçirir.
export const LONG_STOP_MS = 1500;

export function bindStop(el, app) {
  let timer = null;
  const press = () => {
    app.stop();
    el.classList.add('pressed');
    clearTimeout(timer);
    timer = setTimeout(() => { app.softReset(); }, LONG_STOP_MS);
  };
  const end = () => { clearTimeout(timer); timer = null; el.classList.remove('pressed'); };
  el.addEventListener('pointerdown', press);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointerleave', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  // Klavye (Enter / boşluk): yalnız durdur
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); app.stop(); }
  });
}
