// Kes sekmesi: ön kontrol listesi, değişen satırlar, Başlat (hepsi uygun değilse kilitli);
// kesim sürerken ilerleme (SD %), geçen / kalan süre, canlı hız (−10 / %100 / +10), Duraklat.
// DUR alt şeritte her zaman var. Ekranı uyanık tutma keep-awake.js'te; defter kaydı resume-dialog.js'teki
// attachJobHooks'ta (sekme açık olmasa da çalışsın diye).
import { h, toast, askConfirm, askForm } from './dom.js';
import { interpret } from '../gcode/interp.js';
import { isRecognized } from '../gcode/params.js';
import {
  precheck, editsSummary, estimateTimes, remainingSec, fmtDuration, reasonText, jobSummaryText,
} from '../job/precheck.js';
import { jobProblem } from '../job/pipeline.js';
import { dryRunText } from '../gcode/dryrun.js';
import { formatNumber } from '../gcode/params.js';
import { safeZOf } from './tab-zero.js';

// Yürüyen ya da son iş kuru kesim miydi (kayıt meta'sından)
const isDry = (r) => !!r.log?.entry?.meta?.dryRun;

const MAX_CHANGES_SHOWN = 30;
const estCache = new WeakMap();

// Karta gerçekten yüklenecek işin (ayarlar + adet + sac açısı uygulanmış) programı; sınır kontrolü bunun üzerinde yapılır
export function jobProgram(app) {
  return app.job?.program ?? app.program;
}

function estimateFor(program) {
  if (!program) return null;
  let e = estCache.get(program);
  if (!e) { e = estimateTimes(program); estCache.set(program, e); }
  return e;
}

// Ön kontrol girdileri (Kes sekmesi ve devam penceresi aynı kuralı kullanır).
// forJob (varsayılan, Kes sekmesi): karta gidecek iş denetlenir, adet ve sac açısı maddeleri de eklenir.
// Devam penceresi { program, forJob: false } verir: kayıttaki programın adet / açısı kayıtta işlenmiştir, madde eklenmez.
export function precheckFor(app, { program = null, forJob = true } = {}) {
  if (forJob) program = program ?? jobProgram(app);
  const s = app.session;
  const total = program?.contours.length ?? 0;
  return precheck({
    ...(forJob ? { nest: { count: app.job?.count ?? 1, problem: jobProblem(app.job) }, angle: app.angleInfo(), cornerMismatch: !!app.cornerMismatch() } : {}),
    status: { connected: s.connected, live: s.live, state: s.status?.state ?? null, wcoKnown: !!s.status?.wcoKnown },
    homed: app.homed,
    axesCheck: app.axesCheck(program),
    battery: app.battery,
    recognized: total ? { total, bad: program.contours.filter((c) => !isRecognized(c)).length } : null,
  });
}

export const allOk = (items) => items.every((x) => x.ok);

const checkItem = (x) => h('li', { class: x.info ? 'info' : x.ok ? 'ok' : 'bad' },
  h('span', { class: 'mk' }, x.info ? 'i' : x.ok ? '✔' : '✕'), h('span', {}, x.text));

export function checkList(items) {
  return h('ul', { class: 'checks' }, ...items.map(checkItem));
}

// Kısa liste için ayrım: geçen kontroller tek satırda toplanır, geçmeyenler ve bilgi satırları tek tek kalır
export function checkSummary(items) {
  const passed = items.filter((x) => x.ok && !x.info);
  const shown = items.filter((x) => !x.ok || x.info);
  return { passed, shown };
}

// Küçük ekran (M8: ~960×528) için kısa ön kontrol listesi; "tamam" satırına dokununca açılır / kapanır
export function compactCheckList(items) {
  const { passed, shown } = checkSummary(items);
  const ul = h('ul', { class: 'checks' });
  let open = false;
  const draw = () => {
    const sum = passed.length ? h('li', { class: 'ok tap', onclick: () => { open = !open; draw(); } },
      h('span', { class: 'mk' }, '✔'),
      h('span', {}, `${passed.length} kontrol tamam`),
      h('span', { class: 'more' }, open ? 'Gizle ▲' : 'Göster ▼')) : null;
    ul.replaceChildren(...[sum, ...(open ? passed.map(checkItem) : []), ...shown.map(checkItem)].filter(Boolean));
  };
  draw();
  return ul;
}

// Kaydırılan sekmenin altına yapışan tuş çubuğu (Başlat / Duraklat hep görünür)
export const actionBar = (...kids) => h('div', { class: 'actionbar' }, ...kids.filter(Boolean));

export function renderCutTab(root, app) {
  const r = app.runner;
  const s = app.session;
  const view = h('div', { class: 'cutview' });
  root.append(view);

  // ilerleme alanları (yalnız kesim sürerken)
  const pg = {
    bar: h('i'), pct: h('span', { class: 'pg-pct' }), state: h('p', { class: 'pg-state' }),
    elapsed: h('span', { class: 'v' }), remain: h('span', { class: 'v' }), ov: h('span', { class: 'ov' }),
  };

  let sig = '';
  let confirming = false; // çift dokunuş iki onay penceresi açmasın
  function draw(force = false) {
    const busy = app.busy;
    const items = !busy && app.program ? precheckFor(app) : [];
    const next = JSON.stringify([r.state, busy, !!app.program, items, app.output?.changes.length ?? 0, app.file?.name, app.job?.count ?? 1, jobProblem(app.job), app.sheetDeg, app.angleInfo().state, app.cornerMismatch()]);
    if (!force && next === sig) { tick(); return; }
    sig = next;
    view.replaceChildren(...(busy ? runningView() : idleView(items)));
    tick();
  }

  function idleView(items) {
    if (!app.program) return [h('p', { class: 'empty' }, 'Önce Dosyalar sekmesinden bir G-code dosyası açın.')];
    const out = [];
    if (r.state === 'done') out.push(h('p', { class: 'okbox' }, isDry(r) ? 'Kuru kesim bitti.' : 'Son kesim bitti.'));
    else if (r.state === 'interrupted') {
      out.push(h('p', { class: 'errbox' }, isDry(r)
        ? `Kuru kesim durdu: ${reasonText(r.interruption?.reason)}`
        : `Son kesim yarım kaldı: ${reasonText(r.interruption?.reason)}`));
    }
    out.push(h('p', { class: 'pg-file' }, jobSummaryText(app.file.name, app.job?.count ?? 1, app.sheetDeg)));
    out.push(h('h3', {}, 'Ön kontroller'), compactCheckList(items));

    // değişen satırlar (tasarım: kullanıcı kesmeden önce farkı görebilir); satırlar dokununca açılır
    const ch = app.output?.changes ?? [];
    out.push(h('h3', {}, 'Ayar değişiklikleri'));
    if (!ch.length) out.push(h('p', { class: 'muted' }, 'Dosya olduğu gibi kesilecek.'));
    else {
      out.push(h('p', { class: 'p-sum on' }, editsSummary(app.edits)));
      const list = h('div', { class: 'diff', hidden: true }, ...ch.slice(0, MAX_CHANGES_SHOWN).map((c) => h('div', { class: 'drow' },
        h('span', { class: 'ln' }, String(c.line + 1)),
        h('span', { class: 'old' }, c.before.trim()),
        h('span', { class: 'new' }, c.after.trim()))));
      const more = ch.length > MAX_CHANGES_SHOWN ? h('p', { class: 'muted', hidden: true }, `… ve ${ch.length - MAX_CHANGES_SHOWN} satır daha`) : null;
      const toggle = h('button', { class: 'btn wide' }, `Değişen ${ch.length} satırı göster`);
      toggle.addEventListener('click', () => {
        app.fb.press();
        list.hidden = !list.hidden;
        if (more) more.hidden = list.hidden;
        toggle.textContent = list.hidden ? `Değişen ${ch.length} satırı göster` : 'Satırları gizle';
      });
      out.push(toggle, list);
      if (more) out.push(more);
    }

    const ok = allOk(items);
    const start = h('button', { class: 'btn go big', disabled: !ok, onclick: onStart }, 'Başlat');
    const dry = h('button', { class: 'btn big', disabled: !ok, onclick: onDryRun }, 'Kuru kesim');
    out.push(actionBar(h('div', { class: 'cutbtns' }, dry, start),
      ok ? null : h('p', { class: 'muted center' }, 'Bütün kontroller yeşil olunca Başlat ve Kuru kesim açılır.')));
    return out;
  }

  function runningView() {
    const minus = h('button', { class: 'btn', onclick: () => feed(-10) }, '−10');
    const reset = h('button', { class: 'btn', onclick: () => feed(0) }, '%100');
    const plus = h('button', { class: 'btn', onclick: () => feed(10) }, '+10');
    const pause = h('button', { class: 'btn warnbtn big wide', onclick: onPause }, 'Duraklat');
    const running = r.state === 'running';
    for (const b of [minus, reset, plus, pause]) b.disabled = !running;
    return [
      h('p', { class: 'pg-file' }, (() => {
        const m = r.log?.entry?.meta;
        const name = m?.fileName ? jobSummaryText(m.fileName, m.nest?.count, m.angle) : app.file?.name || '';
        return m?.dryRun ? `KURU KESİM · ${name}` : name;
      })()),
      pg.state,
      h('div', { class: 'pgbar' }, pg.bar, pg.pct),
      h('div', { class: 'card times' },
        h('span', {}, 'Geçen: ', pg.elapsed), h('span', {}, 'Kalan: ', pg.remain)),
      h('h3', {}, 'Kesim hızı'),
      h('div', { class: 'ovrow' }, minus, pg.ov, reset, plus),
      h('p', { class: 'muted' }, 'Duraklat: torç söner, makine yerinde durur. Devam penceresinden kalınan yerden sürer.'),
      actionBar(pause),
    ];
  }

  // canlı alanlar (100 ms'lik durum raporunda)
  function tick() {
    if (!app.busy) return;
    const st = s.status;
    const sd = r.state === 'running' && st?.sd != null ? st.sd : null;
    let stText;
    if (r.state === 'uploading') stText = "SD karta yükleniyor…";
    else if (r.state === 'starting') stText = 'Başlatılıyor…';
    else if (r.state === 'pausing') stText = 'Duruyor, torç sönüyor…';
    else stText = r.linkLost ? 'Bağlantı koptu, yeniden bağlanılıyor…' : isDry(r) ? 'Kuru kesim: torç kapalı, dosya olduğu gibi çalışıyor' : 'Kesiyor';
    pg.state.textContent = stText;
    pg.state.className = 'pg-state' + (r.linkLost ? ' err' : '');
    const p = sd ?? 0;
    pg.bar.style.width = p + '%';
    pg.pct.textContent = sd == null ? '' : `%${Math.floor(p)}`;
    const t0 = r.log?.entry?.startedAt;
    const el = t0 ? (Date.now() - t0) / 1000 : 0;
    pg.elapsed.textContent = t0 ? fmtDuration(el) : '—';
    const rem = sd == null ? null : remainingSec(estimateFor(r.program), sd, el);
    pg.remain.textContent = rem == null ? '—' : '≈ ' + fmtDuration(rem);
    const ov = st?.ov?.[0];
    pg.ov.textContent = ov != null ? `%${ov}` : '—';
  }

  function feed(d) {
    app.fb.press();
    if (!r.feedOverride(d)) toast('Hız yalnız kesim sürerken değişir', 'err');
  }

  function onPause() {
    app.fb.press();
    r.pause().catch?.(() => {});
  }

  async function onStart() {
    if (confirming || app.busy || !app.program) return;
    confirming = true;
    try { await startFlow(); } finally { confirming = false; }
  }

  async function onDryRun() {
    if (confirming || app.busy || !app.program) return;
    confirming = true;
    try { await dryFlow(); } finally { confirming = false; }
  }

  // Kuru kesim: karta gidecek işin (ayarlar + adet + sac açısı) yalnız torcu açmayan kopyası
  async function dryFlow() {
    app.flushJob();
    const problem = jobProblem(app.job);
    if (problem) { app.fb.error(); toast(problem, 'err'); return; }
    if (!allOk(precheckFor(app))) { app.fb.error(); toast('Ön kontroller geçmedi', 'err'); return; }
    app.fb.press();
    const jobText = app.jobText();
    const count = app.job?.count ?? 1;
    const angle = app.sheetDeg;
    let text, program;
    try {
      text = dryRunText(jobText);
      program = interpret(text);
    } catch (e) { app.fb.error(); toast(e.message, 'err'); return; }
    const ok = await askConfirm('Kuru kesim başlasın mı?',
      `${jobSummaryText(app.file.name, count, angle)}\n\nDosya olduğu gibi çalışır: prob yapılır, torç delme ve kesim yüksekliğine iner, giriş yolu ve hızlar aynıdır. Yalnız torç açılmaz.\nTorç saca çok yakın gezer: sac düz ve üstü boş olmalı.`, 'Kuru kesim');
    if (!ok) return;
    app.flushJob();
    if (jobProblem(app.job) || app.jobText() !== jobText) { app.fb.error(); toast('İş değişti; kuru kesim başlatılmadı', 'err'); return; }
    if (app.busy || !allOk(precheckFor(app))) { app.fb.error(); toast('Makine durumu değişti; kuru kesim başlatılmadı', 'err'); return; }
    try {
      await r.start({ fileName: app.file.name, text, program, meta: { edits: app.edits, nest: { count }, angle, dryRun: true } });
    } catch (e) {
      app.fb.error();
      toast(e.message || 'Kuru kesim başlatılamadı', 'err');
    }
  }

  async function startFlow() {
    app.flushJob();
    const problem = jobProblem(app.job);
    if (problem) { app.fb.error(); toast(problem, 'err'); return; }
    if (!allOk(precheckFor(app))) { app.fb.error(); toast('Ön kontroller geçmedi', 'err'); return; }
    app.fb.press();
    const text = app.jobText();
    let program;
    try { program = interpret(text); } catch (e) { toast(e.message, 'err'); return; }
    const ch = app.output?.changes.length ?? 0;
    const count = app.job?.count ?? 1;
    const angle = app.sheetDeg;
    const ok = await askConfirm('Kesim başlasın mı?',
      `${jobSummaryText(app.file.name, count, angle)}\n${ch ? editsSummary(app.edits) : 'Ayar değişikliği yok'}${app.appliedRecipe ? `\nGüç kaynağı: ${formatNumber(app.appliedRecipe.amps)} A · reçete: ${app.appliedRecipe.name}` : ''}\n\nTorç açılacak. Sacın ve torcun hazır olduğundan emin olun.`, 'Başlat');
    if (!ok) return;
    // onay penceresi açıkken durum değişmiş olabilir
    app.flushJob();
    const again = jobProblem(app.job);
    if (again) { app.fb.error(); toast(again, 'err'); return; }
    if (app.jobText() !== text) { app.fb.error(); toast('İş değişti; kesim başlatılmadı', 'err'); return; }
    if (app.busy || !allOk(precheckFor(app))) { app.fb.error(); toast('Makine durumu değişti; kesim başlatılmadı', 'err'); return; }
    try {
      await r.start({ fileName: app.file.name, text, program, meta: { edits: app.edits, nest: { count }, angle, ...(app.thcCal && count === 1 ? { thcCal: { ...app.thcCal } } : {}) } });
    } catch (e) {
      app.fb.error();
      toast(e.message || 'Kesim başlatılamadı', 'err');
    }
  }

  const onAny = () => draw();
  s.addEventListener('change', onAny);
  r.addEventListener('change', onAny);
  for (const ev of ['busy', 'edits', 'axes', 'battery', 'file', 'job', 'angle']) app.addEventListener(ev, onAny);
  const timer = setInterval(tick, 1000); // geçen süre bağlantı koptuğunda da artsın
  draw(true);
  return () => {
    clearInterval(timer);
    s.removeEventListener('change', onAny);
    r.removeEventListener('change', onAny);
    for (const ev of ['busy', 'edits', 'axes', 'battery', 'file', 'job', 'angle']) app.removeEventListener(ev, onAny);
  };
}
