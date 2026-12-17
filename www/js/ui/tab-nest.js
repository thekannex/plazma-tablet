// Adet sekmesi: aynı parçadan kaç tane keseceğini, sacın ölçüsünü, iş sıfırının köşesini ve parça yönünü seçer.
// Saf kısımlar (sheetFrame, copyLabels, angleText, fitInfo) Node'da test edilir.
// Ayarlar app.setNest ile değişir; iş 150 ms sonra yeniden hesaplanır ve 'job' olayıyla ekran tazelenir.
import { h } from './dom.js';
import { parseNum } from './tab-params.js';
import { CORNERS, MAX_COUNT, bestOrientation, partBounds } from '../gcode/nest.js';
import { jobProblem } from '../job/pipeline.js';
import { formatNumber } from '../gcode/params.js';
import { fmtDeg } from '../job/precheck.js';

export const CORNER_LABELS = { fl: 'Sol ön', fr: 'Sağ ön', rl: 'Sol arka', rr: 'Sağ arka' };

// Sac çerçevesi (iş koordinatı): iş sıfırı sac köşesindedir; dikdörtgen (0,0)'dan seçili köşenin
// yönüne doğru uzanır. deg: sac açısı; çizimde çerçeve (0,0) etrafında bu kadar döndürülür.
export function sheetFrame(nest, deg = 0) {
  const c = CORNERS[nest.corner] ?? CORNERS.fl;
  const x = c.sx * nest.sheetW;
  const y = c.sy * nest.sheetH;
  return { min: [Math.min(0, x), Math.min(0, y)], max: [Math.max(0, x), Math.max(0, y)], deg: deg || 0 };
}

// Her kopyanın ilk delme noktasında kopya sırası: [{ xy: [x, y], text: '1' }, ...].
// Adet 1'de ya da iş sorunluysa boş (iş dizilmemiştir). Her kopyada aynı sayıda kontür vardır.
export function copyLabels(job) {
  if (!job || job.count < 2 || jobProblem(job) || !job.program) return [];
  const cs = job.program.contours;
  const per = cs.length / job.count;
  if (!Number.isInteger(per) || per < 1) return [];
  const out = [];
  for (let k = 0; k < job.count; k++) {
    const p = cs[k * per].startXY;
    if (p && p[0] != null && p[1] != null) out.push({ xy: [p[0], p[1]], text: String(k + 1) });
  }
  return out;
}

// Sac açısı bilgi satırı; info = app.angleInfo() → { state: none|ok|stale|unknown, deg }
// live: kart bağlı ve canlı mı (değilse "unknown" bağlantı beklemektir)
export function angleText(info, live = true) {
  if (info?.state === 'ok') return `Sac açısı: ${fmtDeg(info.deg)}° uygulanıyor`;
  if (info?.state === 'unknown') return live ? 'İş sıfırı okunuyor…' : 'Sac açısı: bağlantı bekleniyor';
  if (info?.state === 'stale') return `Sac açısı: yeniden ölçülmeli (eski değer ${fmtDeg(info.deg)}°)`;
  return 'Sac açısı: ölçülmedi';
}

// Köşe, açı ölçülürkenki köşeden farklıysa uyarı metni, değilse null (app.cornerMismatch())
export function cornerWarnText(app) {
  const was = app.cornerMismatch();
  if (!was) return null;
  return `Köşe, açı ölçülürken '${CORNER_LABELS[was] ?? was}' idi; köşe değiştiyse yeniden ölçün`;
}

const boundsCache = new WeakMap();
function partBoundsOf(program) {
  if (!program) return null;
  if (boundsCache.has(program)) return boundsCache.get(program);
  let b = null;
  try { b = partBounds(program); } catch { b = null; }
  boundsCache.set(program, b);
  return b;
}

// Bu saca en çok kaç parça sığar ve öbür yön daha çok sığdırıyor mu.
// → { max, other: { orient, max } | null } ya da null (kesim konturu yok)
export function fitInfo(program, nest, job) {
  const bounds = partBoundsOf(program);
  if (!bounds) return null;
  const r = bestOrientation({ bounds, sheetW: nest.sheetW, sheetH: nest.sheetH, gap: nest.gap, margin: nest.margin });
  const cur = nest.orient === 90 ? r.max90 : r.max0;
  const oth = nest.orient === 90 ? r.max0 : r.max90;
  const max = job && job.count >= 2 && job.max != null ? job.max : cur;
  return { max, other: oth > cur ? { orient: nest.orient === 90 ? 0 : 90, max: oth } : null };
}

// --- arayüz ---

const fmt = (n) => formatNumber(n);

export function renderNestTab(root, app) {
  if (!app.program) {
    root.append(h('p', { class: 'empty' }, 'Önce Dosyalar sekmesinden bir G-code dosyası açın.'));
    const onFile = () => app.layout?.rerender();
    app.addEventListener('file', onFile);
    return () => app.removeEventListener('file', onFile);
  }

  // sayı kutusu: geçerli yazılınca hemen app.setNest; Enter / odak kaybında kutu geçerli değere eşitlenir
  const fields = []; // { el, key, ok(n) }
  function numField(key, label, { min, max = Infinity, int = false }) {
    const el = h('input', {
      class: 'num', type: 'text', inputmode: int ? 'numeric' : 'decimal', autocomplete: 'off', 'aria-label': label,
    });
    const ok = (n) => Number.isFinite(n) && n >= min && n <= max && (!int || Number.isInteger(n));
    el.addEventListener('input', () => {
      const n = parseNum(el.value);
      el.classList.toggle('bad', !ok(n));
      if (ok(n)) app.setNest({ [key]: n });
    });
    el.addEventListener('change', () => { el.classList.remove('bad'); refresh(true); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
    fields.push({ el, key });
    return { el };
  }

  // adet
  const count = numField('count', 'Adet', { min: 1, max: MAX_COUNT, int: true });
  count.el.classList.add('nest-count');
  const step = (d) => {
    app.fb?.press();
    app.setNest({ count: Math.max(1, app.nest.count + d) });
    refresh(true);
  };
  const minus = h('button', { class: 'btn nest-step', 'aria-label': 'Bir azalt', onclick: () => step(-1) }, '−');
  const plus = h('button', { class: 'btn nest-step', 'aria-label': 'Bir artır', onclick: () => step(1) }, '+');
  const countRow = h('div', { class: 'nest-count-row' }, minus, count.el, plus, h('span', { class: 'lbl' }, 'adet'));

  // boşluk, kenar payı, sac G × U
  const small = [
    ['gap', 'Boşluk', 0], ['margin', 'Kenar payı', 0], ['sheetW', 'Sac G', 1], ['sheetH', 'Sac U', 1],
  ].map(([key, label, min]) => {
    const f = numField(key, label + ' (mm)', { min });
    return h('label', { class: 'nest-f' }, h('span', {}, label), f.el);
  });
  const smallRow = h('div', { class: 'nest-fields' }, ...small);

  // köşe
  const cornerBtns = Object.keys(CORNERS).map((code) => {
    const b = h('button', { class: 'chip', onclick: () => { app.fb?.press(); app.setNest({ corner: code }); refresh(); } }, CORNER_LABELS[code]);
    return { code, el: b };
  });
  const cornerRow = h('div', { class: 'steprow' }, h('span', { class: 'lbl' }, 'Köşe'), ...cornerBtns.map((c) => c.el));

  // yön
  const orientBtns = [0, 90].map((deg) => ({
    deg,
    el: h('button', { class: 'chip', onclick: () => { app.fb?.press(); app.setNest({ orient: deg }); refresh(); } }, deg + '°'),
  }));
  const orientRow = h('div', { class: 'steprow' }, h('span', { class: 'lbl' }, 'Yön'), ...orientBtns.map((o) => o.el));
  const suggest = h('button', { class: 'btn warnbtn nest-suggest', hidden: true });
  suggest.addEventListener('click', () => {
    if (suggest.dataset.orient) { app.fb?.press(); app.setNest({ orient: Number(suggest.dataset.orient) }); refresh(); }
  });

  const maxLine = h('p', { class: 'nest-line' });
  const angleLine = h('p', { class: 'nest-line' });
  const cornerWarn = h('p', { class: 'warnbox', hidden: true });
  const problem = h('p', { class: 'errbox', hidden: true });

  root.append(h('div', { class: 'nest' }, countRow, smallRow, cornerRow, orientRow, suggest, maxLine, angleLine, cornerWarn, problem));

  // force: odaktaki kutu da yeniden yazılır
  function refresh(force = false) {
    const n = app.nest;
    for (const f of fields) {
      if (force || document.activeElement !== f.el) { f.el.value = fmt(n[f.key]); f.el.classList.remove('bad'); }
    }
    for (const c of cornerBtns) c.el.classList.toggle('on', c.code === n.corner);
    for (const o of orientBtns) o.el.classList.toggle('on', o.deg === n.orient);

    const fit = fitInfo(app.program, n, app.job);
    maxLine.textContent = fit ? `Bu saca en çok ${fit.max} tane sığar` : '';
    maxLine.hidden = !fit;
    if (fit?.other) {
      suggest.dataset.orient = String(fit.other.orient);
      suggest.textContent = `${fit.other.orient}° çevirince ${fit.other.max} tane sığar`;
      suggest.hidden = false;
    } else { delete suggest.dataset.orient; suggest.hidden = true; }

    angleLine.textContent = angleText(app.angleInfo(), app.session.live);
    angleLine.classList.toggle('warnbox', app.angleInfo().state === 'stale'); // sarı dolgu, koyu yazı
    const mm = cornerWarnText(app);
    cornerWarn.textContent = mm ?? '';
    cornerWarn.hidden = !mm;

    const p = jobProblem(app.job);
    problem.textContent = p ?? '';
    problem.hidden = !p;

    const busy = app.busy;
    for (const f of fields) f.el.disabled = busy;
    for (const b of [minus, plus, suggest, ...cornerBtns.map((c) => c.el), ...orientBtns.map((o) => o.el)]) b.disabled = busy;
  }

  const onChange = () => refresh(false);
  app.addEventListener('job', onChange);
  app.addEventListener('busy', onChange);
  app.addEventListener('angle', onChange);
  refresh(true);
  return () => { app.removeEventListener('job', onChange); app.removeEventListener('busy', onChange); app.removeEventListener('angle', onChange); };
}
