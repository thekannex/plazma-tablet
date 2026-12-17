// Yatay düzen: solda büyük çizim, sağda sekmeli panel, altta her ekranda durum şeridi + DUR.
//
// Sekme kaydı (Görev 11 bunu kullanır):
//   layout.registerTab(id, label, render)
//     render(body, app) → temizleme işlevi (isteğe bağlı). Sekme her seçilişte boş gövdeye yeniden çizilir.
//     Aynı id ile yeniden kaydedilirse yeri değişmez, yalnız çizim işlevi değişir (yer tutucuyu değiştirmek için).
//   layout.select(id), layout.current, layout.rerender() (açık sekmeyi baştan çiz)
//   layout.setTabBadge(id, text|null) (ör. 'KESİMDE'), layout.previewHost (çizim kutusu)
import { h } from './dom.js';
import { stateLabel, stateClass } from './common.js';

export function createLayout(root, app) {
  const canvas = h('canvas', { class: 'pv-canvas', 'aria-label': 'Kesim yolu çizimi' });
  const pvEmpty = h('div', { class: 'pv-empty' });
  const pvInfo = h('div', { class: 'pv-info' });
  const pvLegend = h('div', { class: 'pv-legend' },
    h('span', { class: 'lg-cut' }, 'kesim'), h('span', { class: 'lg-rapid' }, 'boşta'),
    h('span', { class: 'lg-pierce' }, '✕ delme'), h('span', { class: 'lg-torch' }, '● torç'));
  const previewHost = h('section', { id: 'preview' }, canvas, pvEmpty, pvInfo, pvLegend);

  const tabbar = h('nav', { id: 'tabbar', role: 'tablist' });
  const body = h('div', { id: 'tabbody', class: 'scroll', role: 'tabpanel' });
  const panel = h('aside', { id: 'panel' }, tabbar, body);

  const strip = createStrip(app);
  root.replaceChildren(h('div', { id: 'main' }, previewHost, panel), strip.el);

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
    try { cleanup?.(); } catch { /* yok say */ }
    cleanup = null;
    body.replaceChildren();
    body.scrollTop = 0;
    const t = tabs.get(current);
    if (!t) return;
    const r = t.render(body, app);
    cleanup = typeof r === 'function' ? r : null;
  }

  const layout = {
    canvas,
    previewHost,
    pvEmpty,
    pvInfo,
    strip,
    get current() { return current; },

    registerTab(id, label, render) {
      const old = tabs.get(id);
      if (old) {
        old.label = label;
        old.render = render;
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
      tabs.set(id, { label, render, btn, text, badge });
      tabbar.append(btn);
      if (!current) layout.select(id);
    },

    select(id) {
      if (!tabs.has(id)) return;
      current = id;
      paintTabs();
      draw();
    },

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

// --- alt şerit: USB, makine durumu, X/Y/Z (iş), dosya adı, DUR ---

const fmtPos = (v) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(1));

function usbText(s) {
  if (s.live) return ['USB BAĞLI', 'ok'];
  if (s.connected) return ['CEVAP YOK', 'warn'];
  if (s.connecting) return ['BAĞLANIYOR…', 'warn'];
  return ['KABLOYU TAKIN', 'err'];
}

export function createStrip(app) {
  const usb = h('span', { class: 'pill' });
  const state = h('span', { class: 'pill' });
  const ax = ['X', 'Y', 'Z'].map((a) => h('span', { class: 'v' }));
  const pos = h('div', { class: 'pos' }, ...['X', 'Y', 'Z'].flatMap((a, i) => [h('b', {}, a), ax[i]]));
  const job = h('span', { class: 'pill job', hidden: true });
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
    const [ut, uc] = usbText(s);
    usb.textContent = ut;
    usb.className = 'pill ' + uc;
    if (!s.live && s.error && !s.connected) usb.title = s.error;
    state.textContent = stateLabel(s);
    state.className = 'pill ' + (s.connected ? stateClass(s) : 'off');
    // bağlı değilken USB etiketi zaten söylüyor; dar ekranda (M8: 853 px) yer açılsın
    state.hidden = !s.connected;
    const w = s.live ? s.status?.wpos : null;
    ax.forEach((e, i) => { e.textContent = fmtPos(w?.[i]); });

    const r = app.runner;
    let jt = '';
    let jc = 'warn';
    if (r?.state === 'uploading') jt = progress != null ? `Yükleme %${progress}` : 'Yükleniyor…';
    else if (r?.state === 'starting') jt = 'Başlatılıyor…';
    else if (r?.state === 'running') { jt = r.linkLost ? 'USB koptu…' : 'KESİYOR'; jc = r.linkLost ? 'err' : 'ok'; }
    else if (r?.state === 'pausing') jt = 'Duruyor…';
    else if (r?.state === 'interrupted') { jt = 'YARIM KALDI'; jc = 'err'; }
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
