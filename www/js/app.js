// Uygulama girişi: oturum (USB ya da ?fake=1 ile sahte kart), kesim yürütücü, açık dosya ve ayar
// düzenlemeleri, düzen (çizim + sekmeler + alt şerit), DUR, güncelleme denetimi.
//
// app olayları (EventTarget): 'file' (dosya açıldı), 'edits' (ayar düzenlemesi; detail.force),
// 'busy' (kesim yürütücü meşgul/boş oldu), 'axes' (makine alanı okundu), 'update' (güncelleme sonucu),
// 'battery' (batarya okundu), 'job' (karta gidecek iş yeniden hesaplandı: adet / açı / ayar değişti),
// 'angle' (sac açısı durumu değişti: ölçüldü / sıfırlandı / geçersiz oldu / köşe işaretlendi).
import { cardText } from './gcode/card-text.js';
import { h, toast } from './ui/dom.js';
import { createStore } from './store.js';
import { UsbConnection } from './fluidnc/usb-connection.js';
import { WifiConnection } from './fluidnc/wifi-connection.js';
import { wifiFiles } from './fluidnc/wifi-files.js';
import { boardMachine, guardUnload, KART_VERSION } from './board-page.js';
import { Session } from './session.js';
import { nativeUsbTransport, isNative, getAppVersion, getBattery, vibrate, httpGetText } from './native.js';
import { FakeSerial } from './dev/fake-serial.js';
import { SAMPLE_SD } from './dev/sample-sd.js';
import { JobRunner } from './job/runner.js';
import { JobLog } from './job/log.js';
import { createJournal } from './job/journal.js';
import { createBlackbox, BlackboxWatcher } from './job/blackbox.js';
import { attachSafetyStops } from './safety.js';
import { Feedback, webAudioTones } from './feedback.js';
import { UpdateChecker } from './update.js';
import { interpret } from './gcode/interp.js';
import { applyParams, withMachineHeadOffset } from './gcode/params.js';
import { checkBounds } from './gcode/limits.js';
import { createLayout } from './ui/layout.js';
import { createPreview } from './ui/preview.js';
import { renderFilesTab } from './ui/files.js';
import { renderParamsTab, editsKey, restoreEdits } from './ui/tab-params.js';
import { renderNestTab, sheetFrame, copyLabels } from './ui/tab-nest.js';
import { renderZeroTab } from './ui/tab-zero.js';
import { renderCutTab } from './ui/tab-cut.js';
import { renderJournal } from './ui/journal.js';
import { attachJobHooks, checkUnfinishedOnStart } from './ui/resume-dialog.js';
import { attachKeepAwake } from './keep-awake.js';
import { readAxes } from './fluidnc/axes.js';
import { alarmLine } from './fluidnc/alarms.js';
import { HomedTracker, boundsCheckFor, zeroCorner } from './job/precheck.js';
import { buildJob } from './job/pipeline.js';
import { CORNERS, LAYOUTS, MAX_COUNT } from './gcode/nest.js';
import { angleState, machineXY, measureEdge, cornerStillZero } from './job/sheet-angle.js';

const USB_MACHINE = { id: 'usb', name: 'Plazma (USB)' };
const BOARD = boardMachine(); // kart sürümünde sayfanın açıldığı kart, tablet uygulamasında null
const FAKE = !BOARD && new URLSearchParams(location.search).get('fake') === '1';
const BUSY = new Set(['uploading', 'starting', 'running', 'pausing']);
const NEST_DEBOUNCE_MS = 150; // adet / açı tuşlarına basılırken her seferinde yeniden hesaplanmasın
// order / waitSec: soğutmalı kesim (kopya sırası: düz ya da atlayarak; kopyalar arası bekleme, s)
const DEFAULT_NEST = { count: 1, gap: 10, margin: 10, sheetW: 1500, sheetH: 3000, corner: 'fl', orient: 0, layout: 'grid', order: 'plain', waitSec: 0 };
// Dizilim ayarını doğrular: geçersiz alanlar eski değerde kalır
function cleanNest(base, part) {
  const out = { ...base };
  const num = (v, min, max = Infinity) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);
  const c = num(part.count, 1, MAX_COUNT);
  if (c !== null) out.count = Math.floor(c);
  for (const k of ['gap', 'margin']) { const v = num(part[k], 0); if (v !== null) out[k] = v; }
  for (const k of ['sheetW', 'sheetH']) { const v = num(part[k], 1); if (v !== null) out[k] = v; }
  if (CORNERS[part.corner]) out.corner = part.corner;
  if (part.orient === 0 || part.orient === 90) out.orient = part.orient;
  if (LAYOUTS.includes(part.layout)) out.layout = part.layout;
  if (part.order === 'plain' || part.order === 'skip') out.order = part.order;
  const ws = num(part.waitSec, 0, 600);
  if (ws !== null) out.waitSec = ws;
  return out;
}

// Kayıtlı sac açısını doğrular: { p1:[x,y], deg, corner? } ya da null.
// corner: açı ölçülürken seçili köşe (eski kayıtlarda yok)
function cleanAngle(v) {
  const f = Number.isFinite;
  if (!v || !Array.isArray(v.p1) || !f(v.p1[0]) || !f(v.p1[1]) || !f(v.deg)) return null;
  const out = { p1: [v.p1[0], v.p1[1]], deg: v.deg };
  if (typeof v.corner === 'string' && CORNERS[v.corner]) out.corner = v.corner;
  return out;
}

class App extends EventTarget {
  constructor() {
    super();
    this.store = createStore();
    this.fb = new Feedback({ vibrate, playTones: webAudioTones, getSettings: () => this.store.getSettings() });

    // Açık dosya: { name, text }; program: yorumlanmış asıl dosya; output: applyParams sonucu
    this.file = null;
    this.program = null;
    this.edits = {};
    this.output = null;
    this.nest = { ...DEFAULT_NEST }; // geçerli dizilim ayarı: { count, gap, margin, sheetW, sheetH, corner, orient }
    this.sheetDeg = 0;      // buildJob'a giren açı (derece): kayıtlı açı 'ok' iken o, değilse 0
    this._sheetAngle = cleanAngle(this.store.getSettings().sheetAngle); // { p1:[x,y], deg, corner? } ya da null
    this.pendingP1 = null;  // "Köşe burası" ile işaretlenen köşenin makine XY'si (bellekte; kenar noktası bekler)
    this._angleSig = '';
    this.job = null;        // buildJob sonucu: karta gidecek iş (dizilim + açı uygulanmış)
    this._jobTimer = null;
    this._jobStale = false;
    this.axes = null;       // Görev 11: readAxes sonucu {x:{min,max}, y:..., z:...} ya da null
    this.highlight = null;  // Görev 11: { contour, line } (kalınan yer)
    this.marks = [];        // çizim işaretleri [{ xy, color, label }] (ör. sıfır köşesi)
    this.previewOverride = null; // { program, highlight, marks } — devam dosyası önizlemesi
    this.homedTracker = new HomedTracker();
    this.battery = null;    // { level, charging } ya da null (tarayıcı)
    this.layout = null;
    this.preview = null;

    let transportFactory;
    if (FAKE) {
      // Sahte kart: aynı nesne yeniden bağlanmalarda da kullanılır (makine durumu korunur)
      const fake = new FakeSerial();
      fake.mpos = [-850, 620, -30];
      fake.wco = [-900, 650, -40];
      fake.lineMs = 150;      // iş birkaç saniye sürsün (ilerleme, Duraklat denenebilsin)
      fake.holdDetach = true; // fake.detach(): kablo fake.attach() çağrılana dek takılmaz
      fake.wcoEvery = 10;     // FluidNC gibi: WCO bağlanınca, değişince ve 10 raporda bir
      // Makine alanı gerçek makinedeki gibi: 1750 × 3150, Home sağ önde (X 0 … −1750, Y 0 … +3150)
      fake.settings = {
        '$/axes/x/max_travel_mm': '1750.000', '$/axes/x/homing/mpos_mm': '0.000', '$/axes/x/homing/positive_direction': 'true',
        '$/axes/y/max_travel_mm': '3150.000', '$/axes/y/homing/mpos_mm': '0.000', '$/axes/y/homing/positive_direction': 'false',
        '$/axes/z/max_travel_mm': '100.000', '$/axes/z/homing/mpos_mm': '0.000', '$/axes/z/homing/positive_direction': 'true',
      };
      fake.files.set(SAMPLE_SD.name, new TextEncoder().encode(SAMPLE_SD.text)); // 'Makinedeki dosyalar' denensin
      this.fake = fake;
      transportFactory = () => fake;
    } else {
      this.fake = null;
      transportFactory = () => nativeUsbTransport();
    }
    // Bağlantı: USB kablosu ya da ağdaki bir kart (Makineler ekranından seçilir, hatırlanır)
    const link = this.store.getSettings().link;
    const saved = this.store.listMachines().find((m) => m.id === link);
    this.session = new Session(BOARD ?? saved ?? USB_MACHINE, {
      connectionFactory: ({ ip, port, wsPort, machine }) => (machine.id === 'usb'
        ? new UsbConnection({ transport: transportFactory() })
        : new WifiConnection({ ip, port, wsPort, files: wifiFiles })),
    });
    // iş sıfırı (WCO) kaydedilen köşeden ayrılırsa ya da geri gelirse açı durumu değişir
    this.session.addEventListener('change', () => this._syncAngle());
    this.jobLog = new JobLog();
    this.runner = new JobRunner({ session: this.session, log: this.jobLog });
    this.journal = createJournal();
    // Kara kutu: kopma / çökme / alarm olaylarının zaman damgalı kaydı (Defter sekmesinde görünür)
    this.blackbox = createBlackbox();
    this.bbWatch = new BlackboxWatcher({ box: this.blackbox });

    // Güncelleme yalnız Android uygulamasında denetlenir (tarayıcıda hiç ağ isteği yok)
    this.updater = isNative
      ? new UpdateChecker({ getVersion: () => getAppVersion(), fetchText: (url) => httpGetText(url, 8000), store: this.store })
      : null;

    let wasBusy = false;
    this.runner.addEventListener('change', () => {
      const b = this.busy;
      if (b !== wasBusy) {
        wasBusy = b;
        if (!b && this._jobStale) { this._jobStale = false; this._rebuildJob(); }
        if (!b) this._syncAngle();
        this.emit('busy');
      }
    });
  }

  // Kesim sürerken makine değişmez (ağ taraması da yapılmaz)
  canSwitch() {
    if (BOARD) { toast('Bu sayfa kartın içinden açıldı; başka makine seçilmez'); return false; }
    if (!this.busy) return true;
    toast('Kesim sürerken makine değiştirilemez', 'err');
    return false;
  }

  // Makineler ekranından seçim: 'usb' ya da kayıtlı makine. Seçim hatırlanır. → değiştiyse true
  connectTo(target, { close = true } = {}) {
    if (!this.canSwitch()) return false;
    this.fb.press();
    const m = target === 'usb' ? USB_MACHINE : target;
    const old = this.session.machine;
    this.store.saveSettings({ ...this.store.getSettings(), link: m.id });
    const same = old.id === m.id && old.lastIp === m.lastIp && old.port === m.port;
    if (!(same && this.session.live)) {
      if (old.id !== m.id) {
        // Ağdaki başka bir karta geçildi: yarım kalan işin bekleyen sıfırlaması ona gönderilmez.
        // USB ↔ Wi-Fi geçişi aynı makine olabilir (kablo koptu): yürüyen işe yeniden bağlanılabilsin.
        if (old.id !== 'usb' && m.id !== 'usb') this.runner.forgetMachine();
        this.pendingP1 = null;
        this.setAxes(null);
        this.emit('machine');
      }
      this.session.switchMachine(m);
    }
    if (close) this.layout?.hideMachines();
    return true;
  }

  machineRenamed(m) {
    if (this.session.machine.id === m.id) this.session.machine = { ...this.session.machine, name: m.name };
  }

  emit(name, detail = null) { this.dispatchEvent(new CustomEvent(name, { detail })); }

  // Kesim yürütücü meşgul (yükleme, başlatma, kesim, duruş): dosya / ayar değişmez, jog ve Başlat kapalı
  get busy() { return BUSY.has(this.runner?.state); }
  get uploading() { return this.runner?.state === 'uploading'; }
  // Bu oturumda Home yapıldı (ya da kart Alarm'da değil ve WCO okundu); 0x18 / yeniden bağlanma siler
  get homed() { return this.homedTracker.homed; }

  // Sınır kontrolü sonucu: { ok, over, unknown? } ya da null (makine alanı ya da iş sıfırı bilinmiyor).
  // Konumu bilinmeyen XY hareketi varsa ok değil (unknown); çizilecek XY yoksa ok.
  axesCheck(program = this.jobView()) {
    return boundsCheckFor(program, this.axes, this.session.status);
  }

  setMarks(marks) {
    this.marks = marks ?? [];
    this.preview?.invalidate();
  }

  // Devam dosyası önizlemesi (null: açık dosyaya dön)
  setPreviewOverride(v) {
    this.previewOverride = v ?? null;
    this.preview?.invalidate();
  }

  get kartVersion() { return BOARD ? KART_VERSION : null; }
  get version() { return this.updater?.version ?? null; }
  get update() { return this.updater?.update ?? null; }
  checkUpdates() { return this.updater ? this.updater.check() : null; }
  recheckUpdates(force = false) {
    if (!this.updater) return Promise.resolve({ ok: false, available: false });
    const p = force ? this.updater.force() : this.updater.recheck();
    p.then(() => this.emit('update'));
    return p;
  }

  // Dosyayı aç: yorumla (inç dosyası vb. reddedilir), isteğe bağlı depoya kaydet. Başarılıysa true.
  // restore: true → bu dosya için kaydedilmiş ayar düzenlemeleri geri yüklenir (açılışta)
  openFile(name, text, { save = false, restore = false } = {}) {
    if (this.busy) { toast('Kesim sürerken dosya değiştirilemez', 'err'); return false; }
    let program;
    try {
      program = interpret(text);
    } catch (e) {
      toast(`${name}: ${e.message}`, 'err');
      this.fb.error();
      return false;
    }
    if (save) {
      try { this.store.saveFile(name, text); } catch (e) { toast(e.message, 'err'); }
    }
    let edits = {};
    if (restore) {
      const r = restoreEdits(this.store.getSettings().lastEdits ?? null, name, text);
      edits = r.edits;
      if (r.dropped) toast('Ayar değişiklikleri sıfırlandı', 'err');
    }
    const settings = this.store.getSettings();
    // Kayıtlı düzenleme geri gelmediyse dosyanın kafa ofseti makinenin değerine çevrilir (Ayarlar'da değiştirilebilir)
    if (!Object.keys(edits).length) edits = withMachineHeadOffset(text, program, edits, Number(settings.headOffset));
    const output = applyParams(text, program, edits);
    const def = settings.nestDefaults ?? {};
    let nest = cleanNest(DEFAULT_NEST, def);
    nest.corner = zeroCorner(text, program.bounds)?.code ?? 'fl';
    const ln = settings.lastNest;
    if (restore && ln && ln.key === editsKey(name, text)) nest = cleanNest(nest, ln);
    this.file = { name, text };
    this.program = program;
    this.highlight = null;
    this.edits = edits;
    this.thcCal = null; // { recipeId, shape, length }: açık dosya THC kalibrasyon yoluysa (recipes.js)
    this.appliedRecipe = null; // { name, amps }: Ayarlar'da uygulanan reçete (kesim onayında hatırlatılır)
    this.output = output;
    this.nest = nest;
    this.sheetDeg = this._effectiveDeg(); // kayıtlı açı yalnız iş sıfırı hâlâ ölçüm köşesindeyse uygulanır
    this._rebuildJob();
    this._saveEdits();
    this._syncAngle(); // yeni dosyanın köşesi açı köşesinden farklı olabilir
    this.emit('file');
    this.emit('edits', { force: true });
    this.preview?.invalidate();
    return true;
  }

  setEdits(edits, { force = false } = {}) {
    if (!this.program || this.busy) return;
    const output = applyParams(this.file.text, this.program, edits);
    this.edits = edits;
    this.output = output;
    this._scheduleJob(); // Başlat ve jobText bekleyen hesabı hemen yapar (flushJob)
    this._saveEdits();
    this.emit('edits', { force });
    this.preview?.invalidate();
  }

  // Dizilim ayarını değiştir (kısmi nesne); iş 150 ms sonra yeniden hesaplanır. Kesim sürerken yok sayılır.
  setNest(partial) {
    if (!this.file || this.busy) return;
    this.nest = cleanNest(this.nest, partial ?? {});
    this._saveEdits();
    this._scheduleJob();
    this._syncAngle(); // köşe değiştiyse açı köşe uyarısı güncellensin
  }

  // Sac açısı durumu: { state: 'none'|'ok'|'stale'|'unknown', deg, corner }. Kayıtlı açı yalnız kartın bildirdiği iş sıfırı
  // (WCO) ölçüm köşesindeyse geçerlidir; WCO bilinmiyorsa (bağlı değil) geçersiz sayılır.
  // WCO hiç okunmadıysa ve açı kayıtlıysa state 'unknown' (yeniden ölçülmeli demek değil; bağlantı / iş sıfırı bekleniyor)
  angleInfo() {
    const st = this.session.live ? this.session.status : null;
    const corner = this._sheetAngle?.corner ?? null; // açı ölçülürken seçili köşe (eski kayıtta null)
    if (this._sheetAngle && !st?.wcoKnown) return { state: 'unknown', deg: this._sheetAngle.deg, corner };
    return { ...angleState(this._sheetAngle, st?.wcoKnown ? st.wco : null), corner };
  }

  // Seçili köşe, açı ölçülürkenki köşeden farklı mı? → ölçüldüğü köşe kodu ya da null
  // (açı yoksa ya da eski kayıtta köşe bilgisi yoksa null: uyarı yok)
  cornerMismatch() {
    const c = this._sheetAngle?.corner;
    return c && c !== this.nest.corner ? c : null;
  }

  // İşaretlenen köşe hâlâ iş sıfırı mı (X-Y sıfır başka yere alınmadıysa)
  cornerPending() {
    const st = this.session.live ? this.session.status : null;
    return !!this.pendingP1 && cornerStillZero(this.pendingP1, st?.wcoKnown ? st.wco : null);
  }

  _effectiveDeg() {
    const i = this.angleInfo();
    return i.state === 'ok' ? i.deg : 0;
  }

  // Açı durumu değişti mi diye bakar; uygulanan açı değiştiyse işi yeniden kurar. Kesim sürerken dokunmaz.
  _syncAngle() {
    if (this.busy) return;
    const info = this.angleInfo();
    const sig = info.state + '|' + info.deg + '|' + (this.cornerMismatch() ?? '');
    const deg = info.state === 'ok' ? info.deg : 0;
    if (deg !== this.sheetDeg) {
      this.sheetDeg = deg;
      if (this.file) this._scheduleJob();
      this.preview?.invalidate();
    }
    if (sig !== this._angleSig) { this._angleSig = sig; this.emit('angle'); }
  }

  // Kayıtlı açıyı değiştir (null: sil); ayarlara yazılır (diğer anahtarlar korunur)
  setSheetAngle(v) {
    if (this.busy) return false;
    this._sheetAngle = cleanAngle(v);
    const ok = this.store.saveSettings({ ...this.store.getSettings(), sheetAngle: this._sheetAngle });
    if (!ok) toast('Ayarlar kaydedilemedi (depolama dolu)', 'err');
    this._syncAngle();
    return ok;
  }

  // "Köşe burası" gönderildi: köşenin makine XY'si hatırlanır, eski açı silinir
  // → true; makine XY'si bilinmiyorsa false (köşe işaretlenmez)
  cornerMarked() {
    this.pendingP1 = machineXY(this.session.status);
    this.setSheetAngle(null);
    this.emit('angle');
    return !!this.pendingP1;
  }

  // "Kenar noktası": şu anki konum p2. → { ok, deg, warn } | { ok:false, reason }
  measureEdge() {
    const st = this.session.status;
    return measureEdge({
      corner: this.nest.corner, p1: this.pendingP1, p2: machineXY(st), wco: st?.wcoKnown ? st.wco : null,
    });
  }

  // Ölçülen açıyı kabul et (köşe = işaretlenen nokta)
  acceptAngle(deg) {
    if (!this.pendingP1 || !Number.isFinite(deg)) return false;
    return this.setSheetAngle({ p1: this.pendingP1, deg, corner: this.nest.corner });
  }

  // "Açısız devam": iş sıfırı artık yeni yerde; açı 0 olarak o noktaya bağlanır
  acceptNoAngle() {
    const st = this.session.status;
    if (!this.session.live || !st?.wcoKnown) return false;
    return this.setSheetAngle({ p1: [st.wco[0], st.wco[1]], deg: 0, corner: this.nest.corner });
  }

  _scheduleJob() {
    clearTimeout(this._jobTimer);
    this._jobTimer = setTimeout(() => {
      this._jobTimer = null;
      if (!this.file) return;
      if (this.busy) { this._jobStale = true; return; } // kesim bitince yenilenir
      this._rebuildJob();
    }, NEST_DEBOUNCE_MS);
  }

  // Bekleyen (debounce) hesap varsa hemen yap; Başlat ve jobText eski işi göndermesin
  flushJob() {
    if (this._jobTimer && !this.busy) this._rebuildJob();
  }

  // Düzenlenmiş metin → dizilim → sac açısı → karta gidecek iş (app.job)
  _rebuildJob() {
    clearTimeout(this._jobTimer);
    this._jobTimer = null;
    this._jobStale = false;
    if (!this.file) { this.job = null; return; }
    this.job = buildJob({ text: this.output?.text ?? this.file.text, nest: this.nest, deg: this.sheetDeg });
    this.emit('job');
    this.preview?.invalidate();
  }

  // Son dosya, düzenlemeler ve dizilim ayarı tek yazımda kalıcı kaydedilir: Android arka plandaki
  // WebView'i kapatabilir, açılışta değişiklikler sessizce kaybolmasın.
  // Genel değerler (boşluk, kenar payı, sac ölçüsü) ve dosyaya özgü olanlar (adet, köşe, yön) ayrı tutulur.
  _saveEdits() {
    if (!this.file) return;
    const s = this.store.getSettings();
    const n = this.nest;
    const key = editsKey(this.file.name, this.file.text);
    const ok = this.store.saveSettings({
      ...s,
      lastFile: this.file.name,
      lastEdits: { key, edits: this.edits },
      nestDefaults: { gap: n.gap, margin: n.margin, sheetW: n.sheetW, sheetH: n.sheetH, order: n.order, waitSec: n.waitSec },
      lastNest: { key, count: n.count, corner: n.corner, orient: n.orient, layout: n.layout },
    });
    if (!ok) toast('Ayarlar kaydedilemedi (depolama dolu)', 'err');
  }

  // (ayarlar + adet + sac açısı uygulanmış; asıl dosya değişmez)
  jobText() {
    this.flushJob();
    return cardText(this.job?.text ?? this.output?.text ?? this.file?.text ?? null);
  }

  // Karta gidecek işin yorumu (çizim, sınır, ön kontroller bunu kullanır); dosya yoksa null
  jobView() { return this.job?.program ?? this.program; }

  setAxes(axes) {
    this.axes = axes ?? null;
    this.emit('axes');
    this.preview?.invalidate();
  }

  setHighlight(hl) {
    this.highlight = hl ?? null;
    this.preview?.invalidate();
  }

  // Sınır taşmaları (makine alanı biliniyorsa)
  overflow() {
    const b = this.jobView()?.bounds;
    if (!this.axes || !b || !this.session.status?.wcoKnown) return [];
    return checkBounds(b, this.session.status?.wco ?? [0, 0, 0], this.axes).over;
  }

  // Makine alanı iş koordinatında (çizim için)
  machineRect() {
    const a = this.axes;
    if (!a?.x || !a?.y) return null;
    const w = this.session.status?.wco ?? [0, 0, 0];
    return { min: [a.x.min - w[0], a.y.min - w[1]], max: [a.x.max - w[0], a.y.max - w[1]] };
  }

  // DUR (normal basış): makro ve jog kesilir; yürütücü durdurma baytlarını gönderir, iş yürüyorsa
  // tam durunca 0x18 ile bitirir (torç söner). Ham (yükleme) kipte de çalışır.
  // Önce durdurma baytları, sonra arayüz işleri; her adım ayrı korunur, biri hata verse de diğerleri çalışır.
  stop() {
    const s = this.session;
    const safe = (fn) => { try { fn(); } catch { /* yok say */ } };
    safe(() => {
      if (this.runner) this.runner.stop()?.catch?.(() => {});
      else s.stopAll();
    });
    safe(() => s.macroRunner.cancel());
    safe(() => s.contJogger.stop());
    safe(() => s.stepJogger.reset());
    safe(() => this.fb.stop());
  }

  // DUR (uzun basış): yumuşak sıfırlama 0x18
  softReset() {
    this.session.softReset();
    this.fb.error();
    toast('Yumuşak sıfırlama gönderildi', 'err');
  }
}

const app = new App();
window.__app = app; // tarayıcıda hata ayıklama için

// --- düzen ---
const layout = createLayout(document.getElementById('app'), app);
app.layout = layout;

layout.registerTab('files', 'Dosyalar', renderFilesTab);
layout.registerTab('params', 'Ayarlar', renderParamsTab);
layout.registerTab('nest', 'Adet', renderNestTab);
layout.registerTab('zero', 'Sıfır', renderZeroTab, { scrollbar: true });
layout.registerTab('cut', 'Kesim', renderCutTab);
layout.registerTab('journal', 'Defter', renderJournal);

// --- çizim ---
let lastTorch = '';
let lastOver = '';
app.preview = createPreview(layout.previewHost, layout.canvas, () => ({
  program: app.previewOverride ? app.previewOverride.program : app.jobView(),
  highlight: app.previewOverride ? app.previewOverride.highlight ?? null : app.highlight,
  overflow: app.previewOverride ? [] : app.overflow(),
  machineRect: app.machineRect(),
  marks: app.previewOverride ? app.previewOverride.marks ?? [] : app.marks,
  sheet: app.previewOverride || !app.file ? null : sheetFrame(app.nest, app.sheetDeg),
  labels: app.previewOverride ? [] : copyLabels(app.job),
  torchPos: app.session.live ? app.session.status?.wpos ?? null : null,
}));

function drawInfo() {
  const p = app.jobView();
  layout.pvEmpty.textContent = !p ? 'Dosya açılmadı — "Dosyalar" sekmesinden açın'
    : !p.bounds ? 'Dosyada çizilecek XY hareketi yok' : '';
  layout.pvEmpty.hidden = !!(p && p.bounds);
  if (p?.bounds) {
    const w = p.bounds.max[0] - p.bounds.min[0];
    const hh = p.bounds.max[1] - p.bounds.min[1];
    const over = app.overflow();
    layout.pvInfo.replaceChildren(
      h('span', {}, `${w.toFixed(1)} × ${hh.toFixed(1)} mm · ${p.contours.length} kontür`),
      ...(over.length ? [h('span', { class: 'pill err' }, 'Makine alanını taşıyor')] : []));
    layout.pvInfo.hidden = false;
  } else layout.pvInfo.hidden = true;
}

app.addEventListener('file', drawInfo);
app.addEventListener('job', drawInfo);
app.addEventListener('axes', drawInfo);
app.session.addEventListener('change', () => {
  const st = app.session.live ? app.session.status : null;
  const t = st?.wpos ? st.wpos[0] + ',' + st.wpos[1] : '';
  if (t !== lastTorch) { lastTorch = t; app.preview.torch(); }
  // iş sıfırı değişince taşma yeniden hesaplanır
  const o = JSON.stringify(app.overflow()) + JSON.stringify(st?.wco ?? null);
  if (o !== lastOver) { lastOver = o; app.preview.invalidate(); drawInfo(); }
});
drawInfo();

// --- oturum olayları ---
app.session.addEventListener('message', (e) => {
  const d = e.detail;
  if (d.type === 'alarm') toast(alarmLine(d.code), 'err');
});
app.session.addEventListener('log', () => {
  const k = app.session.log.at(-1)?.kind;
  if (k === 'error' || k === 'alarm') app.fb.error();
});
app.runner.addEventListener('logerror', () => toast('Kesim kaydı yazılamadı (depolama dolu?)', 'err'));
app.runner.addEventListener('foreign', () => toast('Makinede başka bir iş çalışıyor', 'err'));

attachSafetyStops(document, window, () => app.session.safetyStop());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') app.recheckUpdates();
});

// Son açılan dosyayı geri yükle (uygulama yeniden açıldığında kaldığı yerden)
const last = app.store.getSettings().lastFile;
if (last) {
  const text = app.store.loadFile(last);
  if (text != null) app.openFile(last, text, { restore: true });
}

// --- Home izleme: bağlantı değişince ve kart sıfırlanınca (karşılama satırı) $H bayrağı silinir ---
let homedConn = null;
const onBoardReset = () => app.homedTracker.reset();
app.session.addEventListener('change', () => {
  const c = app.session.conn;
  if (c !== homedConn) {
    homedConn?.removeEventListener('reset', onBoardReset);
    homedConn = c;
    c?.addEventListener('reset', onBoardReset);
    app.homedTracker.connection();
  }
  if (app.session.live) app.homedTracker.status(app.session.status);
});

// --- makine adı: bağlanınca ve kart her yeniden başladığında bir kez sorulur ($I). Kart çökmeden sonra
// ayarsız ('Default (Test Drive)') açıldıysa çizimin üstünde uyarı çıkar (alarm-card.js) ---
let nameAsk = 0;
let nameTries = 0; // cevap vermeyen kart sürekli sorulmaz: bağlantı / yeniden başlama başına en çok 3
let nameConn = null;
app.session.addEventListener('change', () => {
  const s = app.session;
  if (s.conn !== nameConn) { nameConn = s.conn; nameTries = 0; }
  if (s.boardName != null) { nameTries = 0; return; }
  if (nameTries >= 3 || app.busy || s.macroRunner.running || s.contJogger.active) return;
  if (!s.settled() || Date.now() - nameAsk < 3000) return;
  nameAsk = Date.now();
  nameTries++;
  s.sendLine('$I');
});

// --- makine alanı: makine yerleşik Idle iken bir kez okunur (okunamazsa 10 s sonra yeniden) ---
let axesReading = false;
let axesTry = 0;
app.addEventListener('machine', () => { axesTry = 0; });
app.session.addEventListener('change', async () => {
  const s = app.session;
  if (app.axes || axesReading || app.busy || s.macroRunner.running || s.contJogger.active) return;
  if (!s.settled() || Date.now() - axesTry < 10000) return;
  axesReading = true;
  axesTry = Date.now();
  try {
    const conn = s.conn;
    const a = await readAxes(s);
    if (a && s.conn === conn) app.setAxes(a); // okurken makine değiştiyse eski makinenin alanı yazılmaz
  } catch { /* yeniden denenir */ } finally { axesReading = false; }
});

// --- kara kutu: kartın başına geleni kendiliğinden kaydeder (job/blackbox.js) ---
const bbSnap = () => {
  const s = app.session;
  const st = s.status;
  return { connected: s.connected, boardName: s.boardName, noConfig: s.noConfig, state: st?.state ?? null, mpos: st?.mpos ?? null, sd: st?.sd ?? null, job: app.runner.state, file: app.file?.name ?? null };
};
const bbEmit = () => app.emit('blackbox');
const bbSafe = (fn) => { try { fn(); bbEmit(); } catch { /* kara kutu hiçbir şeyi durdurmaz */ } };
let bbConn = null;
const bbOnStatus = () => { try { app.bbWatch.status(bbSnap()); } catch { /* yok say */ } };
const bbOnReset = () => bbSafe(() => app.bbWatch.reset());
app.session.addEventListener('change', () => {
  const s = app.session;
  if (s.conn !== bbConn) {
    bbConn?.removeEventListener('status', bbOnStatus);
    bbConn?.removeEventListener('reset', bbOnReset);
    bbConn = s.conn;
    bbConn?.addEventListener('status', bbOnStatus);
    bbConn?.addEventListener('reset', bbOnReset);
  }
  const w = app.bbWatch;
  bbSafe(() => {
    w.session(bbSnap());
    w.bootTick();
    // kartın açılış kaydı ($SS): bağlantı / yeniden başlama başına bir kez, yalnız makine boştayken
    if (w.bootDue && !app.busy && !axesReading && !s.macroRunner.running && !s.contJogger.active && s.settled() && s.sendLine('$SS')) w.bootStart();
  });
});
app.session.addEventListener('message', (e) => {
  const d = e.detail;
  if (d.type === 'alarm') bbSafe(() => app.bbWatch.alarm(d.code));
  else if (d.type === 'msg') {
    // açılış kaydı toplanırken bütün satırlar; sonrasında yalnız hata / uyarı mesajları yazılır
    try {
      if (app.bbWatch.boot) app.bbWatch.message(d.text);
      else if (/^(ERR|WARN)\b/i.test(d.text) && app.bbWatch.cardText(d.text)) bbEmit();
    } catch { /* yok say */ }
  }
});
// kartın 'error:N' cevapları (hangi satırın hatası olduğu bilinmese de alarmdan hemen önceki numara ipucudur)
app.session.addEventListener('log', () => {
  const l = app.session.log.at(-1);
  if (l?.kind !== 'error') return;
  try { if (app.bbWatch.cardText(l.text)) bbEmit(); } catch { /* yok say */ }
});
app.runner.addEventListener('change', () => bbSafe(() => app.bbWatch.job(app.runner.state, app.file?.name ?? null, app.runner.interruption?.reason)));
Promise.resolve(isNative ? getAppVersion() : null).catch(() => null).then((v) => bbSafe(() => app.bbWatch.appStart(typeof v === 'string' ? v : v?.version)));

// --- batarya (Android): 30 s'de bir ---
async function pollBattery() {
  const b = await getBattery();
  const sig = JSON.stringify(b);
  if (sig !== JSON.stringify(app.battery)) { app.battery = b; app.emit('battery'); }
}
pollBattery();
setInterval(pollBattery, 30000);

// --- kesim olayları: defter kaydı, devam penceresi ---
attachJobHooks(app);
// --- ekran: makineye bağlıyken ya da kesim sürerken kapanmaz ---
attachKeepAwake(app);
if (BOARD) guardUnload(window, () => app.busy);
if (FAKE) window.fake = app.fake; // tarayıcıda deneme: fake.detach() ile USB kopar

// Ekran makineye bağlıyken ve kesim sürerken uyanık tutulur (keep-awake.js)
app.session.open();
// Bağlantı hiç seçilmediyse önce makineler ekranı (El Terminali'ndeki gibi)
if (!FAKE && !BOARD && !app.store.getSettings().link) layout.showMachines();
checkUnfinishedOnStart(app).catch((e) => console.error(e));
