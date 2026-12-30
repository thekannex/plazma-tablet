// Kesintiden sonra devam penceresi ve kesim olaylarının uygulama düzeyindeki işleri.
//
// attachJobHooks(app): (ekranı açık tutma keep-awake.js'te) iş bitince ya da yarım
//   kalınca deftere yazar (defter yazılamazsa yalnız uyarı: kesim hiç etkilenmez); kesintide pencereyi açar.
// checkUnfinishedOnStart(app): açılışta bitmemiş kesim kaydı varsa pencereyi açar. Önce kartın ilk durum
//   raporu beklenir: tabletin işi hâlâ sürüyorsa yürütücü kayda yeniden bağlanır, pencere açılmaz.
// openResumeDialog(app, { logId, interruption }): pencere sağ paneli kaplar, çizim (solda) ve DUR
//   (alt şeritte) açık kalır. Devam dosyası her zaman KAYITTAKİ metinden üretilir (meta.text): açık
//   dosya o arada değişmiş olabilir.
import { thcCalResult } from './recipes.js';
import { h, toast } from './dom.js';
import { JobLog } from '../job/log.js';
import { interpret } from '../gcode/interp.js';
import { locateStop, buildResume, canResumeAtPoint, backoffMm, resumeBlockReason } from '../gcode/resume.js';
import { reasonText, contourPercent, wcoCheck } from '../job/precheck.js';
import { precheckFor, allOk, compactCheckList, actionBar } from './tab-cut.js';

const PREVIEW_LINES = 16;
const RED = '#ff5a4f';
const CYAN = '#6dd8ff';

// ---- defter ----

function journalFind(app, logId) {
  try { return app.journal.list().find((x) => x.logId === logId) ?? null; } catch { return null; }
}

// Defter yazımı hiçbir zaman hata fırlatmaz (kesimi kesmesin); yalnız uyarı gösterir
function journalSafe(app, fn) {
  try { fn(); app.emit('journal'); } catch (e) { toast(e?.message || 'Defter kaydedilemedi', 'err'); }
}

function writeJournal(app, entry, result) {
  if (!entry) return;
  const meta = entry.meta ?? {};
  const patch = {
    logId: entry.id,
    startedAt: entry.startedAt,
    endedAt: entry.endedAt ?? Date.now(),
    fileName: meta.fileName ?? '',
    result,
    edits: meta.edits && !Array.isArray(meta.edits) ? meta.edits : {},
    wco: meta.wco ?? null,
    resumeOf: meta.resumeOf ?? null,
    nestCount: meta.nest?.count ?? 1,
    angle: Number.isFinite(meta.angle) ? meta.angle : 0,
  };
  journalSafe(app, () => {
    const old = journalFind(app, entry.id);
    if (old) app.journal.update(old.id, patch);
    else app.journal.add({ ...patch, amps: '', note: '' });
  });
}

function journalPatch(app, logId, patch) {
  journalSafe(app, () => {
    const old = journalFind(app, logId);
    if (old) app.journal.update(old.id, patch);
  });
}

// ---- kesim olayları ----

export function attachJobHooks(app) {
  const r = app.runner;
  let prev = r.state;
  // Canlı hız ayarı değişince kayda not düşülür (devamda geri alma payı buna göre büyür)
  let lastOv = null;
  r.addEventListener('sample', () => {
    try {
      const ov = app.session.status?.ov?.[0];
      if (!Number.isFinite(ov) || ov === lastOv) return;
      lastOv = ov;
      r.log.note({ t: Date.now(), kind: 'ov', ov });
    } catch { /* kayıt notu kesimi etkilemez */ }
  });
  r.addEventListener('change', () => {
    const st = r.state;
    if (st === prev) return; // aynı durumda (ör. USB koptu işareti) yalnız şerit güncellenir
    const was = prev;
    prev = st;
    try {
      if (st === 'uploading') lastOv = null;
      // Kuru kesim: deftere yazılmaz, devam penceresi açılmaz
      if (r.log.entry?.meta?.dryRun) {
        if (st === 'done') toast('Kuru kesim bitti', 'ok');
        else if (st === 'interrupted') { app.fb.error(); toast('Kuru kesim durdu', 'err'); }
        else if (st === 'running' && was === 'idle' && r.reattached) toast('Kuru kesim sürüyor', 'ok');
        else if (st === 'running' && was === 'interrupted') toast('Yeniden bağlandı, kuru kesim sürüyor', 'ok');
        return;
      }
      if (st === 'done') {
        writeJournal(app, r.log.entry, 'done');
        toast('Kesim bitti', 'ok');
        // THC kalibrasyon yolu: Z özeti + Nano'da okunan voltajın reçeteye yazılması
        const cal = r.log.entry?.meta?.thcCal;
        if (cal) {
          let samples = [];
          try { samples = JobLog.load(r.logId)?.samples ?? []; } catch { samples = []; }
          thcCalResult(app, cal, samples).catch((e) => console.error(e));
        }
      } else if (st === 'interrupted') {
        writeJournal(app, r.log.entry, r.interruption?.reason ?? 'other');
        app.fb.error();
        openResumeDialog(app, { logId: r.logId, interruption: r.interruption ? { ...r.interruption } : null });
      } else if (st === 'running' && was === 'idle' && r.reattached) {
        // Program yeniden açıldı ve tabletin işi sürüyordu: aynı kayda bağlanıldı
        lastOv = null;
        closeResumeDialog(r.logId);
        journalPatch(app, r.logId, { result: null, endedAt: null });
        toast('Kesim sürüyor: kayıt kaldığı yerden sürdürülüyor', 'ok');
      } else if (st === 'running' && was === 'interrupted') {
        // USB geç bağlandı ve iş sürüyordu: kesinti geri alındı
        closeResumeDialog(r.logId);
        journalPatch(app, r.logId, { result: null, endedAt: null });
        toast('Yeniden bağlandı, kesim sürüyor', 'ok');
      }
    } catch (e) {
      // arayüz hatası kesimi etkilemez
      console.error(e);
    }
  });
  // Bağlantı geri geldi ve kartın elektriksiz kaldığı anlaşıldı: açık pencere yeni seçenekle yenilenir
  r.addEventListener('power', () => {
    if (r.log.entry?.meta?.dryRun) return;
    journalPatch(app, r.logId, { result: 'power' });
    if (current?.logId === r.logId) openResumeDialog(app, { logId: r.logId, interruption: { ...r.interruption } });
  });
}

// Kartın ilk durum raporu (ya da en çok ms) beklenir; yürütücü aynı raporu oturumdan sonra işler
function firstStatus(session, ms) {
  return new Promise((resolve) => {
    let timer = null;
    const done = () => { clearTimeout(timer); session.removeEventListener('change', on); setTimeout(resolve, 250); };
    const on = () => { if (session.live && session.status) done(); };
    timer = setTimeout(done, ms);
    session.addEventListener('change', on);
    on();
  });
}

export async function checkUnfinishedOnStart(app) {
  let id = null;
  try { id = JobLog.lastUnfinished(); } catch { id = null; }
  if (!id) return;
  await firstStatus(app.session, 3000);
  if (app.runner.logId === id) return; // yürütücü bu kayda yeniden bağlandı (olaylar pencereyi kendisi yönetir)
  if (app.runner.log?.entry?.meta?.dryRun && app.busy) return; // kuru kesim sürüyor: pencere sonra açılmaz, karışmasın
  try { if (JobLog.lastUnfinished() !== id) return; } catch { return; }
  // Program kesim sırasında kapandıysa defterde kayıt yoktur: şimdi eklenir
  let rec = null;
  try { rec = JobLog.load(id); } catch { rec = null; }
  if (rec && !journalFind(app, id)) {
    writeJournal(app, { id, meta: rec.meta, startedAt: rec.startedAt, endedAt: rec.endedAt }, rec.result ?? 'app');
  }
  openResumeDialog(app, { logId: id, interruption: null });
}

// ---- pencere ----

let current = null; // { logId, close(mark) }

export function closeResumeDialog(logId = null) {
  if (current && (logId === null || current.logId === logId)) current.close(false);
}

export function isResumeDialogOpen() { return !!current; }

// Son örneklerdeki en büyük kayıt aralığı (ms) — geri alma payı için
function lastGapMs(samples) {
  const used = samples.filter((s) => Array.isArray(s) && (s[1] === 'Run' || s[1] === 'Hold') && Number.isFinite(s[0]));
  let gap = 100;
  for (let i = used.length - 1; i > 0 && i > used.length - 20; i--) gap = Math.max(gap, used[i][0] - used[i - 1][0]);
  return gap;
}

export function openResumeDialog(app, { logId, interruption = null }) {
  if (current) current.close(false);
  const s = app.session;
  const host = document.getElementById('panel') ?? document.body;
  const pane = h('section', { class: 'rpane', role: 'dialog', 'aria-label': 'Kesintiden sonra devam' });
  const body = h('div', { class: 'rbody scroll' });
  pane.append(body);
  host.append(pane);

  let alive = true;
  const listeners = [];
  const on = (target, ev, fn) => { target.addEventListener(ev, fn); listeners.push(() => target.removeEventListener(ev, fn)); };

  function close(mark) {
    if (!alive) return;
    alive = false;
    if (mark) {
      try { JobLog.markResumed(logId); } catch { /* yok say */ }
      if (app.runner?.logId === logId) app.runner.dismiss?.(); // alt şeritteki YARIM KALDI etiketi de kalkar
    }
    listeners.forEach((f) => f());
    pane.remove();
    app.setPreviewOverride(null);
    if (current?.logId === logId) current = null;
  }
  current = { logId, close };

  const dismissBtn = (label = 'Kapat / Yok say') => h('button', {
    class: 'btn', onclick: () => { app.fb.press(); close(true); },
  }, label);

  // --- kayıt ---
  let rec = null;
  try { rec = JobLog.load(logId); } catch { rec = null; }
  let program = null;
  try { if (rec?.meta?.text) program = interpret(rec.meta.text); } catch { program = null; }
  if (!rec || !program) {
    body.append(
      h('h2', {}, 'Kesim yarım kaldı'),
      h('p', { class: 'errbox' }, 'Kayıt okunamadı'),
      h('p', {}, 'Bu kesimin kaydı bozuk ya da silinmiş; kaldığı yerden devam edilemez. Dosyayı Dosyalar sekmesinden açıp yeniden kesebilirsiniz.'),
      h('div', { class: 'dlg-actions' }, dismissBtn('Kapat')));
    return { close };
  }

  const text = rec.meta.text;
  const fileName = rec.meta.fileName ?? '';
  const reason = interruption?.reason ?? rec.result ?? 'app';
  const exact = !!interruption?.exact;
  const samples = rec.samples ?? [];
  const stopAt = interruption?.at ?? samples.at(-1)?.[0] ?? Date.now();
  let stop;
  try { stop = locateStop(program, samples, { stopAt, exact }); } catch { stop = { kind: 'unknown', contour: null, line: null, point: null, gapOk: false, exact: false }; }
  const finished = stop.kind === 'between' && stop.contour === null;

  // --- seçim durumu ---
  // Kontür kullanıcıya seçtirilir: izleme güvenilmez, ya da kart tablet görmeden işi sürdürmüş olabilir
  // (USB koptu / program kapandı: son kayıt makinenin durduğu yer değil). Bu durumda yalnız kontür başından.
  let pick = stop.kind === 'unknown' || reason === 'app' || reason === 'usb';
  let picked = stop.contour ?? (finished ? null : 0);
  // Elektrik kesintisinde son kayıt durulan yerdir; ama bağlantı elektrikten önce koptuysa makine biraz daha
  // kesmiş olabilir. Bu yüzden yer, kullanıcı parçaya bakıp onaylamadan kullanılmaz.
  let confirmed = reason !== 'power';
  let wcoAccepted = null; // kullanıcının onayladığı fark [dx, dy]; fark değişirse onay geçersiz
  let built = null; // { mode, res, rprog }
  const point = Array.isArray(stop.point) ? stop.point : null;

  // Kablo takılınca kart Idle görünüyorsa iş çıkarken bitmiş olabilir
  const maybeFinished = () => (reason === 'app' || reason === 'usb' || reason === 'power') && s.live && s.status?.state === 'Idle';
  // USB / program kapandı: son örnek makinenin durduğu yer değil
  const pointLabel = reason === 'usb' || reason === 'app' || reason === 'power' ? 'Son kayıt' : 'Kalınan yer';
  // Devam kesiminin devamında kontür numaraları asıl dosyadaki gibi gösterilir
  const base = Number.isInteger(rec.meta.contourBase) ? rec.meta.contourBase : 0;
  const cno = (i) => base + i + 1;

  function stopFor(mode) {
    if (mode === 'point') return stop;
    const c = pick ? picked : (stop.contour ?? picked);
    return { kind: 'between', contour: c, line: null, point: null, fraction: null, gapOk: false, exact: false };
  }

  function showStopPreview() {
    const c = pick ? picked : stop.contour;
    const marks = point ? [{ xy: point, label: pointLabel, color: RED }] : [];
    app.setPreviewOverride({ program, highlight: c == null ? null : { contour: c, line: !pick && stop.kind === 'cut' ? stop.line : null }, marks });
  }

  // --- makine hazırlığı (Home, iş sıfırı) ---
  // Kart bu bağlantıda WCO bildirmeden karşılaştırma yapılmaz (o ana dek wco [0,0,0] görünür)
  const wco = () => (s.status?.wcoKnown ? wcoCheck(rec.meta.wco, s.status.wco, wcoAccepted) : { diff: null, confirm: false });

  function machineSection() {
    const out = [];
    if (!s.live) {
      out.push(h('p', { class: 'warnbox' }, 'Makine bağlı değil. Bağlantı gelince devam edebilirsiniz.'));
      return { out, ready: false };
    }
    const st = s.status?.state;
    // Kart WCO'yu bildirene dek (yeni bağlantı) Home sorulmaz: homed da WCO'yu bekler
    if (st !== 'Alarm' && !s.status?.wcoKnown) {
      out.push(h('p', { class: 'warnbox' }, 'İş sıfırı okunuyor…'));
      return { out, ready: false };
    }
    if (st === 'Alarm' || !app.homed) {
      const homeBtn = h('button', {
        class: 'btn primary wide', disabled: !s.allowed.home || app.busy,
        onclick: () => { app.fb.press(); if (!s.sendLine('$H')) toast('Home gönderilemedi', 'err'); },
      }, 'Home yap');
      out.push(h('div', { class: 'rstep' },
        h('p', { class: 'warnbox' }, st === 'Alarm' ? 'Makine ALARM durumunda: konum kaybolmuş olabilir.' : 'Makine konumu doğrulanmadı.'),
        h('p', {}, 'Önce Home: makine konumunu bulur. İş sıfırı kartta saklı olduğu için Home sonrası yerine gelir.'),
        homeBtn));
      return { out, ready: false };
    }
    if (!s.status?.wcoKnown) {
      out.push(h('p', { class: 'warnbox' }, 'İş sıfırı okunuyor…'));
      return { out, ready: false };
    }
    const { diff: d, confirm } = wco();
    if (d && confirm) {
      out.push(h('div', { class: 'rstep' },
        h('p', { class: 'errbox' }, 'Sıfır noktası değişmiş'),
        h('p', {}, `Kesim başladığındaki iş sıfırından farkı: X ${d[0].toFixed(2)} mm, Y ${d[1].toFixed(2)} mm. Sac ya da sıfır yerinden oynadıysa devam dosyası yanlış yere keser.`),
        h('button', { class: 'btn danger wide', onclick: () => { app.fb.press(); wcoAccepted = d.slice(); draw(); } }, 'Biliyorum, bu sıfırla devam et')));
      return { out, ready: false };
    }
    return { out, ready: true };
  }

  // Göreli (G91) XY hareketli kontürden devam edilemez
  const blockedOf = (i) => (i == null ? null : resumeBlockReason(program, i));
  const allBlocked = program.contours.length > 0 && program.contours.every((c) => blockedOf(c.index));

  // --- devam dosyası ---
  function build(mode) {
    const st = stopFor(mode);
    if (st.contour == null) { toast('Önce bir kontür seçin', 'err'); return; }
    let backoff = 0;
    if (mode === 'point' && !stop.exact) {
      // canlı hız ayarı (%100'ün üstü) kayıt aralığında alınan yolu uzatır
      const ovNote = (rec.notes ?? []).filter((n) => n?.kind === 'ov' && Number.isFinite(n.ov)).at(-1);
      const ov = Math.max(100, ovNote?.ov ?? 100);
      const feed = (program.lines[stop.line]?.feed ?? 2500) * ov / 100;
      backoff = backoffMm(feed, lastGapMs(samples));
    }
    try {
      const res = buildResume(text, program, st, mode, { backoff, fileName });
      // başlık satırında asıl dosyanın kontür numarası
      res.text = res.text.replace(/^(; DEVAM: .* kontür )(\d+)/, (m0, p, n) => p + (base + Number(n)));
      const rprog = interpret(res.text);
      built = { mode, res, rprog, backoff, contour: st.contour };
      app.setPreviewOverride({ program: rprog, highlight: null, marks: [{ xy: res.startXY, label: 'Devam başlangıcı', color: CYAN }, ...(point ? [{ xy: point, label: pointLabel, color: RED }] : [])] });
      draw();
    } catch (e) {
      app.fb.error();
      toast(e?.message || 'Devam dosyası üretilemedi', 'err');
    }
  }

  async function startResume(startBtn) {
    if (!built) return;
    const items = precheckFor(app, { program: built.rprog, forJob: false });
    if (!allOk(items) || !s.status?.wcoKnown || wco().confirm) { app.fb.error(); toast('Ön kontroller geçmedi', 'err'); draw(); return; }
    app.fb.press();
    startBtn.disabled = true;
    try {
      await app.runner.startResume({
        text: built.res.text,
        program: built.rprog,
        meta: { fileName, edits: rec.meta.edits ?? {}, nest: rec.meta.nest, angle: rec.meta.angle, resumeOf: logId, resumeMode: built.mode, contourBase: base + built.contour },
      });
      try { JobLog.markResumed(logId); } catch { /* yok say */ }
      journalPatch(app, logId, { resumed: true });
      close(false);
      app.layout?.select('cut');
    } catch (e) {
      app.fb.error();
      toast(e?.message || 'Devam başlatılamadı', 'err');
      if (alive) startBtn.disabled = false;
    }
  }

  function markDone() {
    app.fb.press();
    journalPatch(app, logId, { result: 'done', markedDone: true });
    close(true);
    toast('İş bitti olarak kaydedildi', 'ok');
  }

  // --- çizim ---
  function draw() {
    if (!alive) return;
    const head = [
      h('h2', {}, 'Kesim yarım kaldı'),
      h('p', { class: 'rreason' }, reasonText(reason)),
      h('p', { class: 'muted' }, `${fileName}${rec.meta.resumeOf ? ' (devam kesimi)' : ''}`),
    ];
    const parts = [];

    if (built) {
      // önizleme + Başlat
      const items = precheckFor(app, { program: built.rprog, forJob: false });
      const m = machineSection();
      const startBtn = h('button', { class: 'btn go big wide', disabled: !allOk(items) || !m.ready || app.busy }, 'Başlat');
      startBtn.addEventListener('click', () => startResume(startBtn));
      // açıklama ve boş satırlar atlanır: prob / delme bloğu görünsün
      const all = built.res.text.split('\n');
      const lines = [all[0], ...all.slice(1).filter((l) => l.trim() && !/^\s*[;(]/.test(l))].slice(0, PREVIEW_LINES).join('\n');
      parts.push(
        h('p', { class: 'okbox' }, built.mode === 'point' ? 'Kaldığı noktadan devam dosyası' : 'Kontürün başından devam dosyası'),
        built.mode === 'point' && built.backoff ? h('p', { class: 'muted' }, `Kayıt aralığı payı: ${built.backoff} mm geriden başlar.`) : null,
        h('p', {}, 'Çizimde devam dosyası görünüyor. İlk satırlar:'),
        h('pre', { class: 'gpre' }, lines),
        ...m.out,
        h('h3', {}, 'Ön kontroller'),
        compactCheckList(items),
        h('div', { class: 'dlg-actions' },
          h('button', { class: 'btn', onclick: () => { app.fb.press(); built = null; showStopPreview(); draw(); } }, 'Geri'),
          dismissBtn()),
        actionBar(startBtn));
      body.replaceChildren(...head, ...parts.filter(Boolean));
      return;
    }

    if (!confirmed && !pick) {
      const pc = contourPercent(program, stop);
      const where = finished ? 'son kontürün sonu'
        : stop.kind === 'cut' ? `${cno(stop.contour)}. kontür${pc != null ? `, %${pc}` : ''}` : `${cno(stop.contour)}. kontürün başı`;
      const [ask, yes] = finished ? ['bütün kontürler kesilmiş mi?', 'Evet, hepsi kesilmiş']
        : stop.kind === 'cut' ? ['kesik, çizimdeki kırmızı noktada mı bitiyor?', 'Evet, orada bitiyor']
          : [`${cno(stop.contour)}. kontür hiç kesilmemiş mi?`, 'Evet, kesilmemiş'];
      parts.push(
        h('p', { class: 'rwhere' }, 'Son kayıt: ' + where),
        h('p', { class: 'warnbox' }, 'Parçaya bakın: ' + ask),
        h('button', { class: 'btn go wide', onclick: () => { app.fb.press(); confirmed = true; draw(); } }, yes),
        h('button', { class: 'btn wide', onclick: () => { app.fb.press(); pick = true; showStopPreview(); draw(); } }, 'Hayır, kontürü ben seçeceğim'),
        h('p', { class: 'muted' }, 'Bağlantı elektrikten önce koptuysa makine biraz daha kesmiş olabilir.'
          + (s.status?.state === 'Alarm' ? ' Çizimi görmek için ALARM kutusunda Gizle’ye basın.' : '')),
        h('div', { class: 'dlg-actions' }, dismissBtn()));
      body.replaceChildren(...head, ...parts);
      return;
    }

    if (finished && !pick) {
      parts.push(
        h('p', { class: 'okbox' }, 'Bütün kontürler kesilmiş görünüyor.'),
        h('button', { class: 'btn primary wide', onclick: markDone }, 'İş bitti olarak kaydet'),
        h('button', { class: 'btn wide', onclick: () => { app.fb.press(); pick = true; picked = 0; showStopPreview(); draw(); } }, 'Yine de bir kontürden kes'),
        h('div', { class: 'dlg-actions' }, dismissBtn()));
      body.replaceChildren(...head, ...parts);
      return;
    }

    if (allBlocked) {
      parts.push(h('p', { class: 'errbox' }, 'Kaldığı yerden devam edilemez'));
      parts.push(h('p', {}, blockedOf(0)));
      if (maybeFinished()) parts.push(h('button', { class: 'btn wide', onclick: markDone }, 'İş bitti olarak kaydet'));
      parts.push(h('div', { class: 'dlg-actions' }, dismissBtn('Kapat')));
      body.replaceChildren(...head, ...parts);
      return;
    }

    if (pick) {
      if (maybeFinished()) parts.push(h('p', { class: 'warnbox' }, 'İş bitmiş olabilir'));
      parts.push(h('p', { class: 'warnbox' }, 'Kalınan yer kesin bilinmiyor'));
      if (reason === 'usb') parts.push(h('p', { class: 'muted' }, 'Bağlantı yokken kart işi sürdürmüş olabilir; son kayıt makinenin durduğu yer değildir.'));
      parts.push(h('p', {}, 'Parçaya bakın ve kesilmemiş ilk kontürü seçin (çizimde sarı görünür). Devam kontürün başından olur.'));
      parts.push(h('div', { class: 'clist' }, ...program.contours.map((c) => h('button', {
        class: 'chip' + (picked === c.index ? ' on' : ''),
        onclick: () => { app.fb.press(); picked = c.index; showStopPreview(); draw(); },
      }, `${cno(c.index)}`))));
      parts.push(h('p', { class: 'muted' }, picked == null ? 'Kontür seçilmedi' : `Seçili: ${cno(picked)}. kontür`));
      if (blockedOf(picked)) parts.push(h('p', { class: 'errbox' }, blockedOf(picked)));
      parts.push(h('button', { class: 'btn primary wide', disabled: picked == null || !!blockedOf(picked), onclick: () => { app.fb.press(); build('contour'); } }, 'Kontürün başından'));
      if (maybeFinished()) parts.push(h('button', { class: 'btn wide', onclick: markDone }, 'İş bitti olarak kaydet'));
    } else {
      const pc = contourPercent(program, stop);
      const where = stop.kind === 'cut'
        ? `${cno(stop.contour)}. kontür${pc != null ? `, %${pc}` : ''}`
        : `${cno(stop.contour)}. kontürün başı`;
      parts.push(h('p', { class: 'rwhere' }, 'Kalınan yer: ' + where));
      if (blockedOf(stop.contour)) {
        parts.push(h('p', { class: 'errbox' }, blockedOf(stop.contour)));
        parts.push(h('button', { class: 'btn wide', onclick: () => { app.fb.press(); pick = true; picked = null; showStopPreview(); draw(); } }, 'Başka bir kontür seç'));
      } else parts.push(h('button', { class: 'btn primary wide', onclick: () => { app.fb.press(); build('contour'); } }, 'Kontürün başından'));
      if (blockedOf(stop.contour)) { /* noktadan devam da yok */ } else if (canResumeAtPoint(program, stop)) {
        parts.push(h('button', { class: 'btn go wide', onclick: () => { app.fb.press(); build('point'); } }, 'Kaldığı noktadan'));
        parts.push(h('p', { class: 'muted' }, 'Kaldığı noktadan: güvenli yüksekliğe çıkar, o noktaya gider, prob ve delme yapar, kontürün kalanını keser. Parçada küçük bir delme izi kalır.'));
      } else if (stop.kind === 'cut') {
        parts.push(h('p', { class: 'muted' }, 'Kaldığı noktadan devam bu kontürde güvenli değil (kayıt boşluğu, göreli kesim ya da tanınmayan dizi): yalnız kontürün başından.'));
      }
    }
    const m = machineSection();
    parts.push(...m.out);
    parts.push(h('div', { class: 'dlg-actions' }, dismissBtn()));
    body.replaceChildren(...head, ...parts);
  }

  // makine durumu değişince (bağlandı, Home bitti) yeniden çiz — imza değişmedikçe dokunma
  let sig = '';
  const refresh = () => {
    const next = JSON.stringify([s.live, s.status?.state, app.homed, !!s.status?.wcoKnown, wco().confirm, app.busy, maybeFinished(), app.axes ? 1 : 0, app.battery]);
    if (next === sig) return;
    sig = next;
    draw();
  };
  on(s, 'change', refresh);
  on(app, 'busy', refresh);
  on(app, 'axes', refresh);
  on(app, 'battery', refresh);

  showStopPreview();
  draw();
  sig = '';
  refresh();
  return { close };
}
