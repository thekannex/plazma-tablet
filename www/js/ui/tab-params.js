// Ayarlar sekmesi: dosyada bulunan kesim ayarları, her farklı değer ayrı satır.
// Saf kısımlar (paramModel, setParamEdit, setFeedPercent, parseNum, validFor) Node'da test edilir.
// app.edits biçimi (applyParams ile aynı): { <tür>: { '<eski değer>': yeni değer }, cutFeedPercent?: sayı }
import { h } from './dom.js';
import { PARAM_KINDS, PARAM_LABELS, findParams, formatNumber } from '../gcode/params.js';
import { paramIcon } from './param-icons.js';
import { recipeBar } from './recipes.js';
import { attachKeypad } from './keypad.js';

export const THC_NOTE = 'THC açıkken kesim yüksekliği yalnız başlangıç yüksekliğidir';

// '1,5' → 1.5; boş / bozuk → NaN
export function parseNum(s) {
  const t = String(s ?? '').trim().replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return NaN;
  return Number(t);
}

// Hızlar sıfırdan büyük; yükseklikler sıfırdan büyük (probdan sonra Z0 sacın yüzeyi: 0 ya da eksi
// torcu saca bindirir); süre eksi olamaz; kafa ofseti (anahtar ofseti) herhangi bir sonlu sayı.
const POSITIVE = new Set(['cutFeed', 'probeFeed', 'cutZ', 'pierceZ', 'safeZ']);
export function validFor(kind, n) {
  if (!Number.isFinite(n)) return false;
  if (POSITIVE.has(kind)) return n > 0;
  if (kind === 'pierceDelay') return n >= 0;
  return true;
}

// Ayar düzenlemelerinin kalıcı kaydı: dosya adı + uzunluk + FNV-1a özeti. Uygulama kapanıp açılınca
// düzenlemeler yalnız aynı dosyaya geri yüklenir.
export function editsKey(name, text) {
  let hsh = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hsh ^= text.charCodeAt(i);
    hsh = Math.imul(hsh, 0x01000193) >>> 0;
  }
  return `${name}|${text.length}|${hsh.toString(16)}`;
}

// saved: { key, edits } | null → { edits, dropped } (dropped: kayıtlı değişiklik vardı ama dosya tutmadı)
export function restoreEdits(saved, name, text) {
  const has = saved && saved.edits && typeof saved.edits === 'object' && Object.keys(saved.edits).length > 0;
  if (!has) return { edits: {}, dropped: false };
  if (saved.key === editsKey(name, text)) return { edits: saved.edits, dropped: false };
  return { edits: {}, dropped: true };
}

const pctOf = (edits) => (typeof edits?.cutFeedPercent === 'number' ? edits.cutFeedPercent : null);

// Açık düzenleme yoksa geçerli olacak değer (oran yalnız kesim hızına uygulanır; applyParams ile aynı yuvarlama)
function baseValue(kind, value, edits) {
  const pct = pctOf(edits);
  return kind === 'cutFeed' && pct !== null ? Math.round((value * pct) / 100) : value;
}

export function effectiveValue(kind, value, edits) {
  const e = edits?.[kind];
  const key = String(value);
  if (e && Object.prototype.hasOwnProperty.call(e, key)) return Number(e[key]);
  return baseValue(kind, value, edits);
}

// findParams gruplarından ekran modeli: [{ kind, label, rows: [{ value, count, current, changed }] }]
export function paramModel(groups, edits) {
  return PARAM_KINDS.map((kind) => ({
    kind,
    label: PARAM_LABELS[kind],
    rows: (groups[kind] ?? []).map((g) => {
      const current = effectiveValue(kind, g.value, edits);
      return { value: g.value, count: g.count, current, changed: current !== g.value };
    }),
  }));
}

// Yeni düzenleme nesnesi döner (eskisi değişmez). Yeni değer açık kayıt olmadan da geçerli olacak
// değerse (dosyadaki ya da orandan gelen) kayıt silinir.
export function setParamEdit(edits, kind, value, newValue) {
  const out = { ...edits };
  const kindEdits = { ...(out[kind] ?? {}) };
  const key = String(value);
  if (newValue === baseValue(kind, value, edits)) delete kindEdits[key];
  else kindEdits[key] = newValue;
  if (Object.keys(kindEdits).length) out[kind] = kindEdits; else delete out[kind];
  return out;
}

// null / %100 → oran yok
export function setFeedPercent(edits, pct) {
  const out = { ...edits };
  if (pct == null || pct === 100) delete out.cutFeedPercent;
  else out.cutFeedPercent = pct;
  // oranla aynı sonucu veren açık kayıtlar gereksiz
  if (out.cutFeed) {
    const cf = { ...out.cutFeed };
    for (const k of Object.keys(cf)) if (cf[k] === baseValue('cutFeed', Number(k), out)) delete cf[k];
    if (Object.keys(cf).length) out.cutFeed = cf; else delete out.cutFeed;
  }
  return out;
}

// --- arayüz ---

const fmt = (n) => formatNumber(n);

// root: sekme gövdesi. app: { file, program, edits, output, setEdits(), busy, addEventListener }
export function renderParamsTab(root, app) {
  if (!app.program) {
    root.append(h('p', { class: 'empty' }, 'Önce Dosyalar sekmesinden bir G-code dosyası açın.'));
    return () => {};
  }
  const { groups, unrecognized } = findParams(app.file.text, app.program);
  const total = app.program.contours.length;
  const inputs = []; // { el, kind, value, row }

  const info = h('div', { class: 'p-info' });
  if (total === 0) info.append(h('p', { class: 'warnbox' }, 'Dosyada torç açan kontür yok.'));
  else if (unrecognized.length === total) {
    info.append(h('p', { class: 'warnbox' }, 'Hiçbir kontür tanınmadı: ayarlar değiştirilemez, dosya olduğu gibi kesilebilir.'));
  } else if (unrecognized.length) {
    info.append(h('p', { class: 'warnbox' }, `${unrecognized.length} / ${total} kontür tanınmadı, değiştirilmeyecek.`));
  }

  const summary = h('span', { class: 'p-sum' });
  const revert = h('button', {
    class: 'btn', onclick: () => { app.fb?.press(); app.appliedRecipe = null; app.setEdits({}, { force: true }); },
  }, 'Dosyadaki haline dön');

  const pctIn = h('input', { class: 'num', type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '100', 'aria-label': 'Tüm kesim hızları yüzde' });
  attachKeypad(pctIn, { label: 'Tüm kesim hızları %' });
  pctIn.addEventListener('input', () => {
    const t = pctIn.value.trim();
    if (t === '') { pctIn.classList.remove('bad'); app.setEdits(setFeedPercent(app.edits, null)); return; }
    const n = parseNum(t);
    const ok = Number.isFinite(n) && n >= 10 && n <= 300;
    pctIn.classList.toggle('bad', !ok);
    if (ok) app.setEdits(setFeedPercent(app.edits, n));
  });
  pctIn.addEventListener('change', () => refresh(true));

  const model = paramModel(groups, app.edits);
  const sections = model.map((g) => {
    const head = h('div', { class: 'phead' }, paramIcon(g.kind) ?? '', h('h3', {}, g.label));
    if (!g.rows.length) return h('section', { class: 'pgroup' }, head, h('p', { class: 'muted' }, 'Dosyada bulunamadı'));
    const rows = g.rows.map((r) => {
      const el = h('input', { class: 'num', type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': `${g.label} ${fmt(r.value)}` });
      attachKeypad(el, { label: `${g.label} (dosyada ${fmt(r.value)})`, negative: g.kind === 'headOffset' });
      const rowEl = h('div', { class: 'prow' },
        h('span', { class: 'pv' }, fmt(r.value)),
        h('span', { class: 'pc' }, `×${r.count} satır`),
        el);
      const entry = { el, kind: g.kind, value: r.value, row: rowEl };
      el.addEventListener('input', () => {
        const n = parseNum(el.value);
        const ok = validFor(g.kind, n);
        el.classList.toggle('bad', !ok);
        if (ok) app.setEdits(setParamEdit(app.edits, g.kind, r.value, n));
      });
      // Enter / odak kaybı: kutuyu geçerli değere eşitle (bozuk yazı kalmasın)
      el.addEventListener('change', () => { el.classList.remove('bad'); refresh(true); });
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
      inputs.push(entry);
      return rowEl;
    });
    if (g.kind === 'cutFeed') {
      rows.push(h('div', { class: 'prow pct' }, h('span', { class: 'pv' }, 'Tüm kesim hızları %'), pctIn));
    }
    if (g.kind === 'cutZ') rows.push(h('p', { class: 'note' }, THC_NOTE));
    return h('section', { class: 'pgroup' }, head, ...rows);
  });

  const recipe = recipeBar(app);
  root.append(
    info,
    recipe.el,
    h('div', { class: 'p-actions' }, summary, revert),
    ...sections,
  );

  // force: odaktaki kutu da yeniden yazılır (Enter, geri al)
  function refresh(force = false) {
    const m = paramModel(groups, app.edits);
    const byKey = new Map();
    for (const g of m) for (const r of g.rows) byKey.set(g.kind + ':' + r.value, r);
    for (const it of inputs) {
      const r = byKey.get(it.kind + ':' + it.value);
      it.row.classList.toggle('changed', r.changed);
      if (force || document.activeElement !== it.el) { it.el.value = fmt(r.current); it.el.classList.remove('bad'); }
    }
    const pct = pctOf(app.edits);
    pctIn.closest('.prow')?.classList.toggle('changed', pct !== null);
    if (force || document.activeElement !== pctIn) { pctIn.value = pct === null ? '' : fmt(pct); pctIn.classList.remove('bad'); }
    const n = app.output?.changes.length ?? 0;
    summary.textContent = n ? `${n} satır değişecek` : 'Değişiklik yok';
    summary.className = 'p-sum' + (n ? ' on' : '');
    revert.disabled = !n && pct === null && !Object.keys(app.edits).length;
    const busy = app.busy;
    for (const it of inputs) it.el.disabled = busy;
    pctIn.disabled = busy;
    if (busy) revert.disabled = true;
    recipe.refresh();
  }

  const onEdits = (e) => refresh(!!e.detail?.force);
  const onBusy = () => refresh(false);
  app.addEventListener('edits', onEdits);
  app.addEventListener('busy', onBusy);
  refresh(true);
  return () => { app.removeEventListener('edits', onEdits); app.removeEventListener('busy', onBusy); };
}
