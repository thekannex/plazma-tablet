// Kesim öncesi kontroller ve Sıfır / Kes / devam ekranlarının saf yardımcıları (DOM yok, Node'da test edilir):
// ön kontrol listesi, "Home yapıldı mı" izleyicisi, sıfır köşesi metni, ayar değişikliği özeti,
// kalan süre tahmini, kesinti nedeni metni.
import { isCutMove } from '../gcode/interp.js';
import { PARAM_KINDS, PARAM_LABELS, formatNumber } from '../gcode/params.js';
import { checkBounds } from '../gcode/limits.js';

export const BATTERY_MIN = 30; // yüzde; altındaysa şarjda olmalı

// ---- kesinti nedenleri ----

export const REASON_TEXT = {
  usb: 'Makineyle bağlantı koptu',
  power: 'Elektrik kesildi, kart yeniden açıldı',
  reset: 'Kart sıfırlandı (THC ya da başka kanal)',
  alarm: 'Makine ALARM verdi',
  error: 'Makine hata bildirdi ve iş durdu',
  pause: 'Duraklatıldı',
  stop: "DUR'a basıldı",
  other: 'Başka cihazdan komut geldi',
  app: 'Program kesim sırasında kapandı',
};

export function reasonText(reason) {
  return REASON_TEXT[reason] ?? 'Kesim yarım kaldı';
}

// Alt şeritteki iş etiketi: { text, cls, tap }. text boşsa etiket gizlenir.
// Yarıda kalan kuru kesimde etiket yoktur (devam edilecek bir şey yok); gerçek kesimde etikete
// dokunmak (tap) devam penceresini açar.
export function jobPill(r, progress = null) {
  const st = r?.state;
  if (st === 'uploading') return { text: progress != null ? `Yükleme %${progress}` : 'Yükleniyor…', cls: 'warn', tap: false };
  if (st === 'starting') return { text: 'Başlatılıyor…', cls: 'warn', tap: false };
  if (st === 'running') return r.linkLost ? { text: 'Bağlantı koptu…', cls: 'err', tap: false } : { text: 'KESİYOR', cls: 'ok', tap: false };
  if (st === 'pausing') return { text: 'Duruyor…', cls: 'warn', tap: false };
  if (st === 'interrupted' && !r.log?.entry?.meta?.dryRun) return { text: 'YARIM KALDI', cls: 'err', tap: true };
  return { text: '', cls: 'warn', tap: false };
}

// ---- ön kontroller ----

const AXIS_SIDE = { min: 'eksi', max: 'artı' };

// checkBounds().over → "X eksi yönde 50 mm taşıyor, Y artı yönde 3 mm taşıyor"
export function boundsText(over) {
  return over.map((o) => `${o.axis.toUpperCase()} ${AXIS_SIDE[o.side]} yönde ${formatNumber(o.by)} mm taşıyor`).join(', ');
}

// Sınır kontrolü: { ok, over, unknown? } ya da null (makine alanı ya da iş sıfırı bilinmiyor).
// Konumu bilinmeyen XY hareketi varsa (ör. dosya G91 ile başlıyor) sınır hesaplanamaz: ok değil.
// Çizilecek XY yoksa ok.
export function boundsCheckFor(program, axes, status) {
  if (!program) return { ok: true, over: [] };
  if (program.xyUnknown) return { ok: false, over: [], unknown: true };
  if (!program.bounds) return { ok: true, over: [] };
  if (!axes || !status?.wcoKnown) return null;
  return checkBounds(program.bounds, status.wco ?? [0, 0, 0], axes);
}

// Derece metni: Türkçe ondalık virgül, 2 ondalık (-0,00 yazılmaz)
export function fmtDeg(deg) {
  const t = Number(deg).toFixed(2);
  return (Number(t) === 0 ? '0.00' : t).replace('.', ',');
}

// Başlat onayı / Kesim özeti: "uc-sekil.nc × 12 · sac açısı 0,80°" (adet 1 ve açı 0 ise o kısımlar yazılmaz)
export function jobSummaryText(fileName, count, deg) {
  let t = String(fileName ?? '');
  if (count >= 2) t += ` × ${count}`;
  if (Number.isFinite(deg) && Number(deg) !== 0) t += ` · sac açısı ${fmtDeg(deg)}°`;
  return t;
}

// Defter satırı: "× 4 · 1,15°" (hiçbiri yoksa boş)
export function jobExtraText(count, deg) {
  const parts = [];
  if (count >= 2) parts.push(`× ${count}`);
  if (Number.isFinite(deg) && Number(deg) !== 0) parts.push(`${fmtDeg(deg)}°`);
  return parts.join(' · ');
}

// status: { connected, live, state, wcoKnown }; homed: boolean; axesCheck: checkBounds() sonucu ya da null
// (makine alanı okunamadı); status.wcoKnown false: kart iş sıfırını (WCO) bu bağlantıda henüz bildirmedi,
// sınır hesaplanamaz; battery: { level, charging } ya da null (tarayıcı: bilinmiyor, engellemez);
// recognized: { total, bad } ya da null (bilgi maddesi, engellemez); nest: { count, problem } (adet ve iş sorunu);
// angle: { state: none|ok|stale|unknown, deg } (sac açısı durumu);
// cornerMismatch: seçili köşe açı ölçülürkenki köşeden farklı (true ise Başlat kilitlenir).
// Dönüş: [{ id, ok, text, info? }] — Başlat yalnız hepsi ok iken açılır.
export function precheck({ status, homed, axesCheck, battery, recognized, nest = null, angle = null, cornerMismatch = false }) {
  const connected = !!(status?.connected && status?.live);
  const out = [];
  out.push({ id: 'conn', ok: connected, text: 'Makine bağlı' });
  out.push({ id: 'idle', ok: connected && status.state === 'Idle', text: 'Makine hazır (Idle)' });
  out.push({ id: 'homed', ok: connected && !!homed, text: 'Home yapıldı' });

  if (axesCheck?.unknown) out.push({ id: 'bounds', ok: false, text: 'Sınır hesaplanamadı' });
  else if (connected && status.wcoKnown === false) out.push({ id: 'bounds', ok: false, text: 'İş sıfırı okunuyor…' });
  else if (!axesCheck) out.push({ id: 'bounds', ok: false, text: 'Makine alanı okunamadı' });
  else if (axesCheck.ok) out.push({ id: 'bounds', ok: true, text: 'İş, makine alanının içinde' });
  else out.push({ id: 'bounds', ok: false, text: boundsText(axesCheck.over) });

  if (!battery || !Number.isFinite(battery.level)) {
    out.push({ id: 'battery', ok: true, text: "Batarya %30'un üstünde ya da şarjda" });
  } else {
    out.push({ id: 'battery', ok: !!battery.charging || battery.level > BATTERY_MIN, text: "Batarya %30'un üstünde ya da şarjda" });
  }

  if (recognized && recognized.total > 0) {
    out.push({
      id: 'recognized', ok: true, info: true,
      text: recognized.bad ? `${recognized.bad} / ${recognized.total} kontür tanınmadı (ayarları değişmez)` : 'Bütün kontürler tanındı',
    });
  }
  // adet >= 2: kopyalar saca sığmalı; adet 1'de de iş hatalıysa kırmızı (sorun metniyle)
  if (nest && (nest.count >= 2 || nest.problem)) {
    out.push({ id: 'nest', ok: !nest.problem, text: nest.problem || 'Kopyalar saca sığıyor' });
  }
  // sac açısı: iş sıfırı ölçüm noktasından ayrıldıysa yeniden ölçülmeli
  if (angle?.state === 'stale') out.push({ id: 'angle', ok: false, text: 'Sac açısı yeniden ölçülmeli' });
  else if (angle?.state === 'unknown') out.push({ id: 'angle', ok: false, text: connected ? 'Sac açısı: iş sıfırı okunuyor' : 'Sac açısı: bağlantı bekleniyor' });
  else if (angle?.state === 'ok' && angle.deg) {
    out.push({ id: 'angle', ok: true, info: true, text: `Sac açısı ${fmtDeg(angle.deg)}° uygulanıyor` });
  }
  if (cornerMismatch) out.push({ id: 'corner', ok: false, text: 'Köşe seçimi açı ölçümüyle aynı değil' });
  return out;
}

// ---- Home yapıldı mı ----
// homed = bu oturumda $H sonrası Idle görüldü, ya da kart Alarm'da değil ve WCO okundu.
// Yeniden bağlanma ve kart sıfırlaması (karşılama satırı) $H bayrağını siler. Sıfırlamadan sonra
// kart Alarm'a düştüyse (hareket sürerken sıfırlandı: konum kayıp) yeniden Home gerekir; $X yetmez.
export class HomedTracker {
  constructor() {
    this.flag = false;      // $H → Idle görüldü
    this.homing = false;    // Home durumu görüldü, Idle bekleniyor
    this.alarmSeen = false; // Alarm görüldü, sonra Home yapılmadı
    this.wcoOk = false;     // bu bağlantıda kart WCO bildirdi
    this.state = null;
  }

  connection() { this.flag = false; this.homing = false; this.wcoOk = false; this.state = null; }

  reset() { this.flag = false; this.homing = false; }

  status(st) {
    if (!st) return;
    this.state = st.state;
    if (st.wcoKnown) this.wcoOk = true;
    if (st.state === 'Alarm') { this.alarmSeen = true; this.homing = false; this.flag = false; }
    else if (st.state === 'Home') this.homing = true;
    else if (st.state === 'Idle' && this.homing) { this.homing = false; this.flag = true; this.alarmSeen = false; }
  }

  get homed() {
    if (this.state === 'Alarm' || this.state === null) return false;
    return this.flag || (!this.alarmSeen && this.wcoOk);
  }
}

// ---- iş sıfırı karşılaştırması (devam) ----

export const WCO_TOLERANCE = 0.05; // mm

// recorded: kayıttaki WCO; current: kartın şu anki WCO'su (yalnız wcoKnown iken verin); accepted: kullanıcının
// "bu sıfırla devam" dediği andaki fark ([dx, dy]) ya da null. Z karşılaştırılmaz (her kontürde prob + G10).
// Dönüş: { diff: [dx, dy] | null (fark yok), confirm: kullanıcı onayı gerekiyor mu }
// Onay yalnız o andaki fark için geçerlidir: fark sonradan 0,05 mm'den çok değişirse yeniden sorulur.
export function wcoCheck(recorded, current, accepted = null) {
  if (!Array.isArray(recorded) || !Array.isArray(current)) return { diff: null, confirm: false };
  const d = [current[0] - recorded[0], current[1] - recorded[1]];
  if (!d.some((v) => Math.abs(v) > WCO_TOLERANCE)) return { diff: null, confirm: false };
  const same = Array.isArray(accepted) && d.every((v, i) => Math.abs(v - accepted[i]) <= WCO_TOLERANCE);
  return { diff: d, confirm: !same };
}

// ---- sıfır köşesi ----

const CORNER = {
  fr: { text: 'sağ ön', x: 'max', y: 'min' },
  fl: { text: 'sol ön', x: 'min', y: 'min' },
  rr: { text: 'sağ arka', x: 'max', y: 'max' },
  rl: { text: 'sol arka', x: 'min', y: 'max' },
};
const EDGE_MM = 0.5;

// Dosyada `; PLAZMA-SIFIR-KOSE: fr` varsa torcun götürüleceği köşe; yoksa sıfırın işin neresinde kaldığı.
// Dönüş: { code|null, text, xy } (xy: çizimde işaretlenecek nokta, iş koordinatı) ya da null (çizim yok)
export function zeroCorner(text, bounds) {
  const m = /;\s*PLAZMA-SIFIR-KOSE\s*:\s*([a-z]{2})/i.exec(String(text ?? ''));
  const code = m ? m[1].toLowerCase() : null;
  if (code && CORNER[code]) {
    const c = CORNER[code];
    const xy = bounds
      ? [c.x === 'min' ? bounds.min[0] : bounds.max[0], c.y === 'min' ? bounds.min[1] : bounds.max[1]]
      : [0, 0];
    return { code, text: `Torcu sacın ${c.text} köşesine götürün`, xy };
  }
  if (!bounds) return null;
  const side = (i, lo, hi) => (0 <= bounds.min[i] + EDGE_MM ? lo : 0 >= bounds.max[i] - EDGE_MM ? hi : null);
  const x = side(0, 'sol', 'sağ');
  const y = side(1, 'ön', 'arka');
  let t;
  if (x && y) t = `Sıfır noktası işin ${x} ${y} köşesinde`;
  else if (x || y) t = `Sıfır noktası işin ${x ?? y} kenarında`;
  else t = 'Sıfır noktası işin içinde (köşede değil)';
  return { code: null, text: t, xy: [0, 0] };
}

// Çizimdeki sıfır işareti. Dizilmiş işte (adet >= 2) kopyalar sacın seçili köşesinden dizilir:
// iş sıfırı o köşedir (0,0). Tek adette dosya yerinde kalır: dosyanın köşesi (zeroCorner).
export function zeroMark(text, bounds, nest) {
  const c = CORNER[nest?.corner];
  if (c && nest.count >= 2) return { code: nest.corner, text: `Torcu sacın ${c.text} köşesine götürün`, xy: [0, 0] };
  return zeroCorner(text, bounds);
}

// ---- ayar değişiklikleri ----

// edits (Ayarlar sekmesi) → "Delme süresi (s) 1.5→1.2 · Kesim hızı 1500→1600"
export function editsSummary(edits) {
  const parts = [];
  for (const k of PARAM_KINDS) {
    const e = edits?.[k];
    if (!e || typeof e !== 'object') continue;
    for (const [from, to] of Object.entries(e)) {
      if (Number(from) === Number(to)) continue;
      parts.push(`${PARAM_LABELS[k]} ${formatNumber(Number(from))}→${formatNumber(Number(to))}`);
    }
  }
  if (typeof edits?.cutFeedPercent === 'number') parts.push(`Tüm kesim hızları %${formatNumber(edits.cutFeedPercent)}`);
  return parts.length ? parts.join(' · ') : 'Değişiklik yok';
}

// ---- süre tahmini ----

export const RAPID_MM_MIN = 8000; // G0 için varsayılan hız (kart ayarı okunmaz)
export const PROBE_SEC = 2;       // her G38.x için kaba süre
const TAU = Math.PI * 2;

function lineLength(l) {
  const f = l.from, t = l.to;
  if (f[0] == null || f[1] == null || t[0] == null || t[1] == null) {
    // yalnız Z hareketi (XY bilinmiyor)
    return f[2] != null && t[2] != null ? Math.abs(t[2] - f[2]) : 0;
  }
  let xy;
  if (l.arc) {
    const { cx, cy, cw } = l.arc;
    const r = Math.hypot(f[0] - cx, f[1] - cy);
    const a0 = Math.atan2(f[1] - cy, f[0] - cx);
    const a1 = Math.atan2(t[1] - cy, t[0] - cx);
    let sweep = cw ? a0 - a1 : a1 - a0;
    sweep = ((sweep % TAU) + TAU) % TAU;
    if (sweep < 1e-9) sweep = TAU;
    xy = r * sweep;
  } else xy = Math.hypot(t[0] - f[0], t[1] - f[1]);
  const dz = f[2] != null && t[2] != null ? t[2] - f[2] : 0;
  return Math.hypot(xy, dz);
}

// Satır başına tahmini süre ve dosyadaki bayt konumu (SD yüzdesini satıra çevirmek için).
// Dönüş: { total (s), ends: [satır sonu bayt], done: [o satır dahil geçen süre], bytes }
export function estimateTimes(program, text = null) {
  const lines = program.lines;
  const ends = new Array(lines.length);
  const done = new Array(lines.length);
  let bytes = 0;
  let t = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    bytes += l.raw.length + 1;
    ends[i] = bytes;
    const ws = l.words;
    if (ws.some((w) => w.letter === 'G' && w.value >= 38.2 && w.value <= 38.5)) t += PROBE_SEC;
    else if (ws.some((w) => w.letter === 'G' && w.value === 4)) {
      const p = ws.find((w) => w.letter === 'P');
      if (p && Number.isFinite(p.value)) t += p.value;
    } else if (l.motion) {
      const len = lineLength(l);
      const feed = l.motion === 'G0' ? RAPID_MM_MIN : (l.feed || RAPID_MM_MIN);
      if (len > 0 && feed > 0) t += (len / feed) * 60;
    }
    done[i] = t;
  }
  if (text != null && bytes > 0) {
    // CRLF dosyada bayt sayısı satır sonu başına bir fazla: oran korunsun diye ölçeklenir
    const k = text.length / bytes;
    if (Number.isFinite(k) && k > 0) for (let i = 0; i < ends.length; i++) ends[i] *= k;
    bytes = text.length;
  }
  return { total: t, ends, done, bytes };
}

// SD yüzdesine göre kalan süre (s). Geçen süre yeterliyse tahmin gerçek hıza göre ölçeklenir.
// Kart dosyayı ileriden okuduğu için kalan süre biraz az görünebilir. sdPct yoksa null.
export function remainingSec(est, sdPct, elapsedSec = 0) {
  if (!est || !Number.isFinite(sdPct)) return null;
  const pos = (Math.min(100, Math.max(0, sdPct)) / 100) * est.bytes;
  let passed = 0;
  for (let i = 0; i < est.ends.length && est.ends[i] <= pos + 1e-9; i++) passed = est.done[i];
  let rem = Math.max(0, est.total - passed);
  if (elapsedSec > 20 && passed > 5) {
    const scale = Math.min(3, Math.max(0.5, elapsedSec / passed));
    rem *= scale;
  }
  return rem;
}

export function fmtDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} sn`;
  if (s < 3600) return `${Math.floor(s / 60)} dk ${s % 60} sn`;
  return `${Math.floor(s / 3600)} sa ${Math.floor((s % 3600) / 60)} dk`;
}

// ---- kalınan yerin kontür içindeki yüzdesi (yalnız 'cut') ----

export function contourPercent(program, stop) {
  if (!stop || stop.kind !== 'cut' || !Number.isInteger(stop.line)) return null;
  const c = program.contours[stop.contour];
  if (!c || c.firstCutLine == null) return null;
  const lines = program.lines;
  const end = c.torchOffLine ?? lines.length - 1;
  let total = 0, passed = 0;
  for (let i = c.firstCutLine; i <= end; i++) {
    if (!isCutMove(lines, i)) continue;
    const len = lineLength(lines[i]);
    if (i < stop.line) passed += len;
    else if (i === stop.line) passed += len * Math.min(1, Math.max(0, stop.fraction ?? 0));
    total += len;
  }
  return total > 0 ? Math.round((passed / total) * 100) : null;
}
