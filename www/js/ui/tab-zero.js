// Sıfır sekmesi: sıfır köşesi bilgisi, konum, jog paneli (El Terminali'ndeki gibi: adım 0.1/1/10/100,
// basılı tutunca sürekli), "X-Y burası sıfır", "Z burası sıfır", Home, Kilit aç, "Çevresini dolaş",
// makrolar. Kesim yürütücü meşgulken (yükleme, kesim) jog ve komut tuşları kilitlidir.
import { h, toast, askConfirm, askChoice, askForm, pressable } from './dom.js';
import { newId, missingDefaults } from '../store.js';
import { JogKeyPress } from '../jog/keypress.js';
import { parseMacroLines, needsConfirm, validateMacro, upsertMacro, removeMacro } from '../macros/macros.js';
import { ICON, stateLabel } from './common.js';
import { interpret } from '../gcode/interp.js';
import { findParams, formatNumber } from '../gcode/params.js';
import { zeroMark, boundsText, fmtDeg } from '../job/precheck.js';
import { angleText, cornerWarnText, CORNER_LABELS } from './tab-nest.js';
import { partBounds } from '../gcode/nest.js';
import { cornerZeroLine } from '../fluidnc/axes.js';

const STEPS = [0.1, 1, 10, 100];
const HOLD_MS = 300;          // bundan uzun basış sürekli jog olur
const JOG_FEED_XY = 3000;     // mm/dk
const JOG_FEED_Z = 600;
const DEFAULT_SAFE_Z = 10;
let savedStep = 1;            // seçili adım sekme değişince korunur

// "Çevresini dolaş" satırları: güvenli yüksekliğe çık, iş sınırının köşelerini dolaş, başlangıca dön.
// Torç komutu yok. bounds: iş koordinatı; start: [x, y] (şu anki iş konumu)
export function tourLines(bounds, safeZ, start) {
  const f = formatNumber;
  const [x0, y0] = bounds.min;
  const [x1, y1] = bounds.max;
  const out = [`G90 G0 Z${f(safeZ)}`];
  for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]) out.push(`G0 X${f(x)} Y${f(y)}`);
  if (start && Number.isFinite(start[0]) && Number.isFinite(start[1])) out.push(`G0 X${f(start[0])} Y${f(start[1])}`);
  return out;
}

// Çevresini dolaşılacak iş sınırı: kesilecek işin (dizilmişse tüm kopyaların) kesim bölümü; park gibi
// kuyruk hareketleri girmez. Bölüm bulunamazsa işin genel sınırı.
export function jobTourBounds(program) {
  if (!program) return null;
  let b = null;
  try { b = partBounds(program); } catch { b = null; }
  return b ?? program.bounds ?? null;
}

// Dosyadaki (ayarlar uygulanmış) en yüksek güvenli yükseklik; yoksa 10
export function safeZOf(app) {
  try {
    const text = app.jobText();
    const g = findParams(text, interpret(text)).groups.safeZ;
    return g.length ? Math.max(...g.map((x) => x.value)) : DEFAULT_SAFE_Z;
  } catch { return DEFAULT_SAFE_Z; }
}

export function renderZeroTab(root, app) {
  const s = app.session;
  let step = savedStep;
  let macroRunning = null;
  const controls = []; // { el, need } — need: 'jog' | 'zero' | 'home' | 'unlock' | 'macro'

  const can = (need) => !app.busy && !!s.allowed[need] && !(need !== 'jog' && s.macroRunner.running);
  const reason = () => {
    if (app.busy) return 'Kesim sürerken kilitli';
    if (!s.live) return 'Makineye bağlı değil';
    if (s.macroRunner.running) return 'Komut sürüyor; bitmesini bekleyin';
    return `Makine şu an ${stateLabel(s).toLowerCase()}; bu tuş kilitli`;
  };
  const feedFor = (axis) => {
    const st = app.store.getSettings();
    return axis === 'Z' ? (st.jogFeedZ ?? JOG_FEED_Z) : (st.jogFeedXY ?? JOG_FEED_XY);
  };

  // --- köşe bilgisi ve çizimde işaret ---
  const corner = h('p', { class: 'zc' });
  function drawCorner() {
    const j = app.job;
    const nested = !!j && !j.error && !j.blocked && j.count >= 2;
    const z = app.program ? zeroMark(app.file.text, app.program.bounds, { count: nested ? j.count : 1, corner: app.nest.corner }) : null;
    corner.textContent = z ? z.text : 'Dosya açılmadı: iş sıfırını yine de ayarlayabilirsiniz.';
    corner.className = 'zc' + (z?.code ? ' hint' : '');
    app.setMarks(z ? [{ xy: z.xy, label: z.code ? 'Sıfır köşesi' : 'Sıfır', color: '#6dd8ff' }] : []);
  }

  // --- konum ---
  const dro = ['X', 'Y', 'Z'].map(() => h('span', { class: 'v' }, '—'));

  // --- jog tuşu (El Terminali: kısa dokunuş = adım, basılı tut = sürekli) ---
  function jogKey(label, axis, dir, icon) {
    const el = h('button', { class: 'jk', 'aria-label': label }, icon(), h('span', {}, label));
    const press = new JogKeyPress({
      holdMs: HOLD_MS,
      canJog: () => can('jog'),
      onTap: () => {
        if (!s.stepJogger.tap(axis, dir, step, feedFor(axis))) toast('Önceki adım bitmeden yeni adım alınmıyor');
      },
      onHoldStart: () => {
        const ok = s.contJogger.start(axis, dir, feedFor(axis));
        if (!ok) { app.fb.error(); toast('Makine durmadan sürekli jog başlamaz', 'err'); }
        return ok;
      },
      onHoldEnd: () => s.contJogger.stop(),
    });
    el.addEventListener('pointerdown', (e) => {
      if (press.pressed) return;
      if (!press.down(e.pointerId)) { app.fb.error(); toast(reason(), 'err'); return; }
      app.fb.press();
      el.classList.add('pressed');
      try { el.setPointerCapture?.(e.pointerId); } catch { /* yok */ }
    });
    const release = (e, tap) => {
      if (e.pointerId !== press.pointerId) return;
      el.classList.remove('pressed');
      press.up(e.pointerId, tap);
    };
    el.addEventListener('pointerup', (e) => release(e, true));
    el.addEventListener('pointercancel', (e) => release(e, false));
    el.addEventListener('lostpointercapture', (e) => release(e, false));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    controls.push({ el, need: 'jog' });
    return el;
  }

  // Onay penceresi açıkken durum değişmiş olabilir: göndermeden önce yeniden bak
  function sendIfAllowed(need, line) {
    if (can(need) && s.sendLine(line)) return true;
    app.fb.error();
    toast('Makine durumu değişti; komut gönderilmedi', 'err');
    return false;
  }

  function cmdBtn(label, need, fn, cls = '') {
    const el = h('button', { class: 'btn ' + cls }, label);
    el.addEventListener('click', () => {
      if (!can(need)) { app.fb.error(); toast(reason(), 'err'); return; }
      app.fb.press();
      fn();
    });
    controls.push({ el, need });
    return el;
  }

  const stepBtns = STEPS.map((v) => h('button', {
    class: 'chip',
    onclick: () => { app.fb.press(); step = v; savedStep = v; drawSteps(); },
  }, String(v)));
  const drawSteps = () => stepBtns.forEach((b, i) => b.classList.toggle('on', STEPS[i] === step));

  const xyZero = cmdBtn('X-Y burası sıfır', 'zero', async () => {
    if (await askConfirm('İş sıfırı', 'X ve Y iş sıfırı torcun şu anki yerine ayarlansın mı?', 'Ayarla')) {
      if (sendIfAllowed('zero', 'G10 L20 P1 X0 Y0')) toast('X-Y sıfırı ayarlandı', 'ok');
    }
  }, 'primary');
  const zZero = cmdBtn('Z burası sıfır', 'zero', async () => {
    if (await askConfirm('İş sıfırı', 'Z iş sıfırı şu anki yüksekliğe ayarlansın mı?', 'Ayarla')) {
      if (sendIfAllowed('zero', 'G10 L20 P1 Z0')) toast('Z sıfırı ayarlandı', 'ok');
    }
  });
  const homeBtn = cmdBtn('Home', 'home', () => { sendIfAllowed('home', '$H'); });
  const unlockBtn = cmdBtn('Kilit aç', 'unlock', async () => {
    if (await askConfirm('Kilit aç', 'Alarm kilidi açılsın mı? Konum kaybolduysa önce Home yapın; kesim için Home gerekir.', 'Kilidi aç')) {
      sendIfAllowed('unlock', '$X');
    }
  });

  const cornerName = () => (CORNER_LABELS[app.nest.corner] ?? '').toLowerCase();

  // --- Sac hep tablanın aynı köşesine dayanıyorsa: torç gitmeden sıfır o köşeye (makine alanından).
  // Köşe, Adet sekmesinde seçili sac köşesidir. ---
  const tableBtn = cmdBtn('', 'zero', async () => {
    const name = cornerName();
    const line = cornerZeroLine(app.axes, app.nest.corner);
    if (!line) { app.fb.error(); toast('Makine alanı okunamadı; bu tuş kullanılamaz', 'err'); return; }
    if (!(await askConfirm(`Tablanın ${name} köşesi`,
      `X-Y iş sıfırı tablanın ${name} köşesine (makinenin o köşedeki son noktası) ayarlansın mı? Torç hareket etmez. Sacı bu köşeye dayayın.`, 'Ayarla'))) return;
    if (sendIfAllowed('zero', line)) toast(`X-Y sıfırı tablanın ${name} köşesinde`, 'ok');
  });
  tableBtn.classList.add('wide');
  const drawTableBtn = () => { tableBtn.textContent = `Sıfır: tablanın ${cornerName()} köşesi`; };

  // --- Sacın konumu: köşe + kenar noktasıyla sac açısı (iş sıfırı sac köşesinde olmalı) ---
  const cornerBtn = cmdBtn('Köşe burası', 'zero', async () => {
    if (!(await askConfirm('Sacın köşesi',
      `Torç sacın ${cornerName()} köşesinde mi? İş sıfırı (X-Y) buraya ayarlanır ve önceki sac açısı silinir.`, 'Ayarla'))) return;
    if (sendIfAllowed('zero', 'G10 L20 P1 X0 Y0')) {
      if (app.cornerMarked()) toast('Köşe işaretlendi: şimdi torcu sacın kenarında 300 mm ileri götürüp "Kenar noktası"na basın', 'ok');
      else { app.fb.error(); toast('Makine konumu okunamadı; köşe işaretlenemedi', 'err'); }
    }
  }, 'primary');
  const edgeBtn = cmdBtn('Kenar noktası', 'zero', async () => {
    const r = app.measureEdge();
    if (!r.ok) { app.fb.error(); toast(r.reason, 'err'); return; }
    if (r.warn && !(await askConfirm('Sac eğik',
      `Sac çok eğik görünüyor (${fmtDeg(r.deg)}°). Yine de kullanılsın mı?`, 'Kullan'))) return;
    if (app.acceptAngle(r.deg)) toast(`Sac açısı ${fmtDeg(r.deg)}° olarak kaydedildi`, 'ok');
    else { app.fb.error(); toast('Açı kaydedilemedi', 'err'); }
  });
  const resetBtn = cmdBtn('Açıyı sıfırla', 'zero', () => {
    if (app.setSheetAngle(null)) toast('Sac açısı silindi', 'ok');
    else { app.fb.error(); toast('Sac açısı silinemedi', 'err'); }
  });
  const keepBtn = cmdBtn('Açısız devam', 'zero', () => {
    if (app.acceptNoAngle()) toast('Sac açısı 0° olarak bu sıfıra bağlandı', 'ok');
    else { app.fb.error(); toast('İş sıfırı okunamadı', 'err'); }
  });
  for (const b of [cornerBtn, edgeBtn, resetBtn, keepBtn]) b.classList.add('ang-btn');
  const angLine = h('p', { class: 'zc' });
  const cornerWarn = h('p', { class: 'warnbox', hidden: true });
  let angSig = '';
  function drawAngle() {
    const info = app.angleInfo();
    let t = angleText(info, s.live);
    const mm = cornerWarnText(app);
    if (app.cornerPending() && info.state !== 'ok') t += ' · köşe işaretli';
    const text = `Köşe: ${CORNER_LABELS[app.nest.corner] ?? ''} · ${t}`;
    const cls = info.state === 'stale' ? 'warnbox' : 'zc';
    const sig = text + '|' + cls + '|' + info.state + '|' + (mm ?? '');
    if (sig === angSig) return; // her durum raporunda DOM'a yazılmasın
    angSig = sig;
    angLine.textContent = text;
    angLine.className = cls;
    cornerWarn.textContent = mm ?? '';
    cornerWarn.hidden = !mm;
    keepBtn.hidden = info.state !== 'stale';
    resetBtn.disabled = info.state === 'none' || info.state === 'unknown';
  }

  // --- Çevresini dolaş ---
  const tourBtn = cmdBtn('Çevresini dolaş', 'macro', async () => {
    app.flushJob(); // bekleyen adet / ayar değişikliği varsa önce işi güncelle
    const b = jobTourBounds(app.jobView());
    if (!b) { toast('Önce bir dosya açın', 'err'); return; }
    const chk = app.axesCheck();
    if (chk && !chk.ok) { app.fb.error(); toast(chk.unknown ? 'Sınır hesaplanamadı (konumu bilinmeyen göreli hareket)' : 'Makine alanını taşıyor: ' + boundsText(chk.over), 'err'); return; }
    const safeZ = safeZOf(app);
    const start = s.status?.wpos ?? null;
    const lines = tourLines(b, safeZ, start);
    const warn = chk ? '' : '\nMakine alanı okunamadı: sınır denetlenmedi.';
    if (!(await askConfirm('Çevresini dolaş',
      `Torç Z${formatNumber(safeZ)} yüksekliğe çıkar, işin dört köşesine (kopyalar dahil) gider ve başladığı yere döner. Torç açılmaz.${warn}`, 'Dolaş'))) return;
    if (!can('macro')) { toast('Makine durumu değişti; dolaşılmadı', 'err'); return; }
    await runLines('tour', lines, 'Çevresi dolaşıldı');
  });

  async function runLines(id, lines, okText) {
    macroRunning = id;
    drawControls();
    drawMacros();
    const r = await s.macroRunner.run(lines);
    macroRunning = null;
    drawControls();
    drawMacros();
    if (r.ok) toast(okText, 'ok');
    else toast(r.line ? `${r.error}: ${r.line}` : r.error, 'err');
  }

  // --- makrolar ---
  const grid = h('div', { class: 'macro-grid' });
  let macroSig = '';
  function drawMacros() {
    const list = app.store.macros();
    const locked = !can('macro');
    const sig = JSON.stringify([list, macroRunning, locked]);
    if (sig === macroSig) return;
    macroSig = sig;
    grid.replaceChildren(...list.map((mc) => pressable(h('button', {
      class: 'macro' + (needsConfirm(mc.gcode) ? ' torch' : '') + (locked ? ' locked' : '') + (macroRunning === mc.id ? ' running' : ''),
    }, macroRunning === mc.id ? 'Çalışıyor…' : mc.name), { onTap: () => runMacro(mc), onLong: () => manageMacro(mc) })));
    const noEdit = app.busy || s.macroRunner.running;
    addBtn.disabled = noEdit;
    restoreBtn.disabled = noEdit || !missingDefaults(list).length;
  }

  // --- makro ekle / düzelt / sil (kesim ya da makro sürerken kapalı) ---
  const editable = () => {
    if (app.busy || s.macroRunner.running) { app.fb.error(); toast('Kesim ya da komut sürerken makro düzenlenmez', 'err'); return false; }
    return true;
  };
  function saveMacros(list) {
    try { app.store.saveMacros(list); } catch (e) { toast(e.message, 'err'); return false; }
    macroSig = '';
    drawMacros();
    return true;
  }
  // Form hatalıysa aynı yazıyla yeniden açılır; vazgeçilirse null
  async function macroForm(start, title) {
    let v = { name: start?.name ?? '', gcode: start?.gcode ?? '' };
    for (;;) {
      const got = await askForm({
        title,
        fields: [
          { name: 'name', label: 'Tuşta yazacak ad', value: v.name },
          { name: 'gcode', label: 'G-code (her komut ayrı satır)', value: v.gcode, type: 'textarea' },
        ],
      });
      if (!got) return null;
      v = got;
      const m = { id: start?.id ?? newId(), name: got.name.trim(), gcode: got.gcode.trim() };
      const err = validateMacro(m);
      if (err) { toast(err, 'err'); continue; }
      return m;
    }
  }
  async function addMacro() {
    if (!editable()) return;
    app.fb.press();
    const m = await macroForm(null, 'Yeni makro');
    if (m && saveMacros(upsertMacro(app.store.macros(), m))) toast(`"${m.name}" eklendi`, 'ok');
  }
  async function manageMacro(mc) {
    if (!editable()) return;
    app.fb.press();
    const act = await askChoice(mc.name, [
      { label: 'Düzelt', value: 'edit' },
      { label: 'Sil', value: 'del', danger: true },
    ], mc.gcode);
    if (act === 'edit') {
      const m = await macroForm(mc, 'Makroyu düzelt');
      if (m && saveMacros(upsertMacro(app.store.macros(), m))) toast('Kaydedildi', 'ok');
    } else if (act === 'del') {
      if (await askConfirm('Makro silinsin mi?', `"${mc.name}" silinecek. Hazır makrolar silinirse "Hazır makroları geri getir" ile geri gelir.`, 'Sil', true)) {
        saveMacros(removeMacro(app.store.macros(), mc.id));
      }
    }
  }
  async function restoreDefaults() {
    if (!editable()) return;
    app.fb.press();
    const miss = missingDefaults(app.store.macros());
    if (!miss.length) return;
    if (!(await askConfirm('Hazır makrolar eklensin mi?', miss.map((m) => '• ' + m.name).join('\n'), 'Ekle'))) return;
    if (saveMacros([...app.store.macros(), ...miss])) toast(`${miss.length} makro eklendi`, 'ok');
  }
  const addBtn = h('button', { class: 'btn', onclick: () => addMacro() }, '+ Makro ekle');
  const restoreBtn = h('button', { class: 'btn', onclick: () => restoreDefaults() }, 'Hazır makroları geri getir');
  const macroTools = h('div', { class: 'macro-tools' }, addBtn, restoreBtn);
  const macroHint = h('p', { class: 'muted macro-hint' }, 'Düzeltmek ya da silmek için makroya uzun basın.');
  async function runMacro(mc) {
    if (!can('macro')) { app.fb.error(); toast(reason(), 'err'); return; }
    app.fb.press();
    const lines = parseMacroLines(mc.gcode);
    if (!lines.length) { toast('Makro boş'); return; }
    if (needsConfirm(mc.gcode) && !(await askConfirm('Dikkat: torç', `"${mc.name}" M3/M4 içeriyor ve torcu açar. Çalıştırılsın mı?`, 'Çalıştır', true))) return;
    if (!can('macro')) { toast('Makine durumu değişti; makro çalıştırılmadı', 'err'); return; }
    await runLines(mc.id, lines, `"${mc.name}" tamamlandı`);
  }

  const busyNote = h('p', { class: 'warnbox', hidden: true }, 'Kesim sürerken jog ve sıfır tuşları kilitli.');

  root.append(
    corner,
    busyNote,
    h('div', { class: 'card droline', 'aria-label': 'İş koordinatları (mm)' },
      ...['X', 'Y', 'Z'].map((a, i) => h('span', { class: 'dc' }, h('b', {}, a), dro[i]))),
    // M8 ekranı (~960×528): jog, adım ve sıfır tuşları kaydırmadan aynı ekranda
    h('div', { class: 'zgrid' },
      h('div', { class: 'jogpad' },
        h('div', { class: 'dpad' },
          h('span'), jogKey('Y+', 'Y', 1, ICON.up), h('span'),
          jogKey('X−', 'X', -1, ICON.left), h('span', { class: 'dmid' }), jogKey('X+', 'X', 1, ICON.right),
          h('span'), jogKey('Y−', 'Y', -1, ICON.down), h('span')),
        h('div', { class: 'zcol' }, jogKey('Z+', 'Z', 1, ICON.up), jogKey('Z−', 'Z', -1, ICON.down))),
      h('div', { class: 'zside' }, xyZero, zZero, homeBtn, unlockBtn)),
    h('div', { class: 'steprow' }, h('span', { class: 'lbl' }, 'Adım (mm):'), ...stepBtns),
    tourBtn,
    h('h3', {}, 'Sacın konumu'),
    tableBtn,
    angLine,
    cornerWarn,
    h('div', { class: 'btngrid' }, cornerBtn, edgeBtn, resetBtn, keepBtn),
    h('h3', {}, 'Makrolar'),
    grid,
    macroHint,
    macroTools,
  );
  tourBtn.classList.add('wide');

  function drawControls() {
    for (const { el, need } of controls) el.classList.toggle('locked', !can(need));
    busyNote.hidden = !app.busy;
  }

  const fmt = (v) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(2));
  function onSession() {
    const w = s.live ? s.status?.wpos : null;
    dro.forEach((el, i) => { el.textContent = fmt(w?.[i]); });
    drawControls();
    drawMacros();
    drawAngle();
  }
  const onFile = () => { drawCorner(); drawTableBtn(); };

  s.addEventListener('change', onSession);
  app.addEventListener('busy', onSession);
  app.addEventListener('file', onFile);
  app.addEventListener('angle', onSession);
  app.addEventListener('job', onSession);
  app.addEventListener('job', onFile);
  drawSteps();
  drawTableBtn();
  drawCorner();
  onSession();
  return () => {
    s.removeEventListener('change', onSession);
    app.removeEventListener('busy', onSession);
    app.removeEventListener('file', onFile);
    app.removeEventListener('angle', onSession);
    app.removeEventListener('job', onSession);
    app.removeEventListener('job', onFile);
    s.contJogger.stop();
    app.setMarks([]);
  };
}
