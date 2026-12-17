// Kesintiden sonra kalınan yeri bulma ve devam dosyası üretme.
// DOM'suz saf modül (Node'da test edilir).
import { splitLines, isCutMove } from './interp.js';
import { formatNumber, isRecognized } from './params.js';

const TAU = Math.PI * 2;
const WINDOW = 300;      // imleçten sonra bakılan satır sayısı
const MAX_DIST = 2;      // örnek bir kesim satırına en çok bu kadar uzaksa (mm) o satırdadır
const GAP_SPAN = 2000;   // boşluk kontrolü son 2 s içindeki örneklere bakar
const ENTRY_MM = 10;     // izlenen kontürden sonrakine yalnız ilk 10 mm'sinden girilir
const DONE_FRACTION = 0.95; // son kesim satırında bu ilerlemeden sonra kontür bitmiş sayılır
const SD_SLACK_PCT = 2;  // SD yüzdesine tanınan pay (yüzde puanı)
const SD_LOOKBEHIND = 8192; // kartın ileri okuduğu en çok bayt (yürüyen satır bundan geride olamaz)
const MIN_REST = 0.01;   // bölünen satırdan bu kadar az kaldıysa (mm) satır yazılmaz

const usable = (s) => Array.isArray(s) && (s[1] === 'Run' || s[1] === 'Hold')
  && Number.isFinite(s[0]) && Number.isFinite(s[2]) && Number.isFinite(s[3]);

const xyKnown = (l) => l.from[0] !== null && l.from[1] !== null && l.to[0] !== null && l.to[1] !== null;

// ---- geometri ----

function arcGeom(l) {
  const { cx, cy, cw } = l.arc;
  const r = Math.hypot(l.from[0] - cx, l.from[1] - cy);
  const a0 = Math.atan2(l.from[1] - cy, l.from[0] - cx);
  const a1 = Math.atan2(l.to[1] - cy, l.to[0] - cx);
  let sweep = cw ? a0 - a1 : a1 - a0;
  sweep = ((sweep % TAU) + TAU) % TAU;
  if (sweep < 1e-9) sweep = TAU; // başlangıç = bitiş: tam daire (yorumlayıcıyla aynı)
  return { cx, cy, cw, r, a0, sweep, dir: cw ? -1 : 1 };
}

// satırın XY uzunluğu (mm)
function lengthOf(l) {
  if (l.arc) { const g = arcGeom(l); return g.r * g.sweep; }
  return Math.hypot(l.to[0] - l.from[0], l.to[1] - l.from[1]);
}

// satır başından s mm sonraki nokta
function pointAt(l, s) {
  if (l.arc) {
    const g = arcGeom(l);
    if (g.r < 1e-12) return [l.from[0], l.from[1]];
    const a = g.a0 + (g.dir * s) / g.r;
    return [g.cx + g.r * Math.cos(a), g.cy + g.r * Math.sin(a)];
  }
  const len = lengthOf(l);
  if (len < 1e-12) return [l.from[0], l.from[1]];
  const t = s / len;
  return [l.from[0] + (l.to[0] - l.from[0]) * t, l.from[1] + (l.to[1] - l.from[1]) * t];
}

// noktanın satıra uzaklığı, satırdaki en yakın nokta ve ilerleme (0..1)
function measure(l, x, y) {
  if (l.arc) {
    const g = arcGeom(l);
    const a = Math.atan2(y - g.cy, x - g.cx);
    let d = g.cw ? g.a0 - a : a - g.a0;
    d = ((d % TAU) + TAU) % TAU;
    if (d <= g.sweep + 1e-9) {
      const dd = Math.min(d, g.sweep);
      return {
        dist: Math.abs(Math.hypot(x - g.cx, y - g.cy) - g.r),
        point: [g.cx + g.r * Math.cos(a), g.cy + g.r * Math.sin(a)],
        fraction: dd / g.sweep,
      };
    }
    // yayın açısı dışında: yakın uca uzaklık
    const ds = Math.hypot(x - l.from[0], y - l.from[1]);
    const de = Math.hypot(x - l.to[0], y - l.to[1]);
    return ds <= de
      ? { dist: ds, point: [l.from[0], l.from[1]], fraction: 0 }
      : { dist: de, point: [l.to[0], l.to[1]], fraction: 1 };
  }
  const dx = l.to[0] - l.from[0], dy = l.to[1] - l.from[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 < 1e-18 ? 0 : ((x - l.from[0]) * dx + (y - l.from[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const px = l.from[0] + dx * t, py = l.from[1] + dy * t;
  return { dist: Math.hypot(x - px, y - py), point: [px, py], fraction: t };
}

// ---- kalınan yeri bulma ----

export function backoffMm(feedMmMin, gapMs) {
  const v = Math.max(2, (feedMmMin / 60) * (gapMs / 1000));
  return Math.round(v * 10) / 10;
}

function gapCheck(used, stopAt, maxGapMs) {
  if (used.length < 2 || !Number.isFinite(stopAt)) return false;
  const last = used[used.length - 1][0];
  if (stopAt - last > maxGapMs) return false;
  for (let i = used.length - 1; i > 0; i--) {
    if (used[i][0] < last - GAP_SPAN) break;
    if (used[i][0] - used[i - 1][0] > maxGapMs) return false;
  }
  return true;
}

export function locateStop(program, samples, { stopAt, maxGapMs = 300, exact = false } = {}) {
  const lines = program.lines;
  const contours = program.contours;
  const used = (samples || []).filter(usable);
  const base = { exact: !!exact };
  if (!used.length) {
    return { kind: 'unknown', contour: null, line: null, point: null, fraction: null, gapOk: false, ...base };
  }
  const gapOk = gapCheck(used, stopAt, maxGapMs);

  // satırların dosyadaki bayt konumu (SD yüzdesiyle kaba aralık için)
  const offs = new Array(lines.length);
  let total = 0;
  for (let i = 0; i < lines.length; i++) { offs[i] = total; total += lines[i].raw.length + 1; }

  // torç açık kesim satırları (artan sırada) ve satır bilgileri
  const cut = [];
  const info = new Map();
  const lastCut = new Map(); // kontür → son kesim satırı
  const cum = new Map();     // kontür → o ana kadarki yol uzunluğu
  const safe = contours.map((c) => safeZBefore(program, c));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.contour === null || !isCutMove(lines, i) || !xyKnown(l)) continue;
    cut.push(i);
    const len = lengthOf(l);
    const start = cum.get(l.contour) || 0;
    cum.set(l.contour, start + len);
    lastCut.set(l.contour, i);
    // Z koruması kontüre göre: satırın en yüksek Z'si ile güvenli Z'nin ortası.
    // Güvenli Z kesim yüksekliğinden yüksek değilse Z ile ayırt edilemez (koruma yok).
    const zs = [l.from[2], l.to[2]].filter((z) => z !== null && Number.isFinite(z));
    const zt = zs.length ? Math.max(...zs) : null;
    const S = safe[l.contour];
    const guard = zt !== null && S > zt ? (zt + S) / 2 : null;
    info.set(i, { contour: l.contour, start, len, guard, off: offs[i] });
  }

  const sdOk = (inf, sd) => {
    if (!Number.isFinite(sd)) return true;
    const sdBytes = (sd / 100) * total;
    // kart ileriyi okur: yürüyen satır okunan yerden sonra olamaz, çok geride de olamaz
    return inf.off <= sdBytes + SD_SLACK_PCT / 100 * total && inf.off >= sdBytes - SD_LOOKBEHIND;
  };

  let cursor = null;     // son kabul edilen satır
  let cur = null;        // izlenen kontür
  let lost = false;      // kopukluk oldu ve izleme yeniden kurulmadı
  let pending = null;    // doğrulanmayı bekleyen yeni konum
  let hit = null;        // son örneğin kabul edilen satırı
  let lastHit = null;
  let prevT = null;
  let k0 = 0;

  for (const s of used) {
    if (prevT !== null && s[0] - prevT > maxGapMs) lost = true;
    prevT = s[0];
    const lo = cursor === null ? 0 : cursor;
    const hi = lost || cursor === null ? Infinity : cursor + WINDOW;
    while (k0 < cut.length && cut[k0] < lo) k0++;
    let best = null;
    const near = new Set(); // ≤ 2 mm aday kontürler (belirsizlik denetimi)
    for (let k = k0; k < cut.length && cut[k] <= hi; k++) {
      const i = cut[k];
      const inf = info.get(i);
      if (inf.guard !== null && Number.isFinite(s[4]) && s[4] > inf.guard) continue; // boşta geçiş
      if (!sdOk(inf, s[5])) continue;
      const m = measure(lines[i], s[2], s[3]);
      if (m.dist > MAX_DIST) continue;
      const pos = inf.start + m.fraction * inf.len;
      // izleme sürerken başka bir kontüre yalnız girişinden (delme noktası, ilk mm'ler) girilir
      if (!lost && inf.contour !== cur && pos > ENTRY_MM) continue;
      near.add(inf.contour);
      if (!best || m.dist < best.dist - 1e-9) best = { ...m, line: i, contour: inf.contour, pos };
    }
    if (best && lost && near.size > 1) best = null; // kopukluk sonrası iki kontür aynı yerde: karar verilemez

    hit = null;
    if (!best) { pending = null; continue; }
    const expected = cur === null ? 0 : cur + 1;
    const direct = !lost && (best.contour === cur || best.contour === expected);
    const confirmed = pending && pending.contour === best.contour
      && best.line >= pending.line && best.pos >= pending.pos - 0.5;
    if (direct || confirmed) {
      cursor = best.line; cur = best.contour; lost = false; pending = null;
      hit = best; lastHit = best;
    } else {
      pending = best;
    }
  }

  const last = used[used.length - 1];
  if (lost) {
    // izleme güvenilmez: kullanıcı kontürü çizimde seçer, yalnız kontür başından devam
    return { kind: 'unknown', contour: cur, line: null, point: [last[2], last[3]], fraction: null, gapOk: false, ...base };
  }
  if (hit) {
    return {
      kind: 'cut', contour: hit.contour, line: hit.line,
      point: hit.point, fraction: hit.fraction, gapOk, ...base,
    };
  }
  let next = 0;
  if (lastHit) {
    // kontür ancak son kesim satırının sonuna gelinmişse bitmiş sayılır; değilse aynı kontür baştan
    const done = lastHit.line === lastCut.get(lastHit.contour) && lastHit.fraction >= DONE_FRACTION;
    next = done ? lastHit.contour + 1 : lastHit.contour;
  }
  return {
    kind: 'between',
    contour: next < contours.length ? next : null, // null: kesilecek kontür kalmadı
    line: null, point: [last[2], last[3]], fraction: null, gapOk, ...base,
  };
}

// ---- devam dosyası ----

// Bu kontürden (hiçbir kipte) devam edilemiyorsa nedeni, edilebiliyorsa null
export const RELATIVE_BLOCK = 'Bu kontürün hazırlığında ya da kesiminde göreli (G91) XY hareketi var: '
  + 'devam dosyası makineyi bilinmeyen yerden kaydırırdı. Bu kontürden devam edilemez; dosyayı baştan kesin.';
export function resumeBlockReason(program, index) {
  const c = program?.contours?.[index];
  if (!c) return null;
  return c.relativeXY ? RELATIVE_BLOCK : null;
}

export function canResumeAtPoint(program, stop) {
  if (!stop || stop.kind !== 'cut' || stop.gapOk !== true) return false;
  const c = program.contours[stop.contour];
  return !!c && isRecognized(c) && !c.relativeCut && !c.relativeXY;
}

// kontürden önceki son "yalnız Z" boşta G0 satırı (ör. `G0 Z10`), yoksa 10
function safeZBefore(program, c) {
  const lines = program.lines;
  const pierce = new Set(program.contours.map((x) => x.pierceZLine).filter((x) => x !== null));
  const limit = c.probeLine !== null ? c.probeLine : c.torchOnLine;
  for (let i = limit - 1; i >= 0; i--) {
    const l = lines[i];
    if (l.motion !== 'G0' || l.torch || l.relative || pierce.has(i)) continue;
    const ws = l.words;
    if (ws.some((w) => w.letter === 'X' || w.letter === 'Y')) continue;
    const z = ws.find((w) => w.letter === 'Z');
    if (z) return z.value;
  }
  return 10;
}

// satırdaki M ve S sözcükleri (ör. son kesimdeki M5 kaybolmasın)
function extras(l) {
  return l.words.filter((w) => w.letter === 'M' || w.letter === 'S')
    .map((w) => w.letter + formatNumber(w.value));
}

// G10 L20 (iş sıfırı yazma): baştaki satır Home'dan sonra sıfırı kaydırır, devamda çalıştırılmaz.
// (G92 / G28.1 / G30.1 / G53 gibi komutları yorumlayıcı zaten reddeder.)
const setsOrigin = (l) => l.words.some((w) => w.letter === 'G' && w.value === 10);

// Devam satırından önce yeniden gönderilen kalıcı ayar satırları: yalnız M / S / F sözcükleri
// (ör. M64 P1 çıkışı, S değişimi). Torç komutları (M3/M4/M5) ve bekleme yazılmaz.
const MODAL_LETTERS = new Set(['M', 'S', 'F', 'P', 'Q', 'L', 'E', 'N']);
function modalOnly(l) {
  const ws = l.words;
  if (!ws.length || l.motion !== null) return false;
  if (!ws.some((w) => w.letter === 'M' || w.letter === 'S' || w.letter === 'F')) return false;
  if (ws.some((w) => w.letter === 'M' && (w.value === 3 || w.value === 4 || w.value === 5))) return false;
  return ws.every((w) => MODAL_LETTERS.has(w.letter));
}

const isBareG91 = (l) => l.words.length === 1 && l.words[0].letter === 'G' && l.words[0].value === 91;

// noktadan devam gövdesi; güvenli kurulamıyorsa null (çağıran kontür başına düşer)
function pointBody(program, src, c, stop, backoff) {
  const lines = program.lines;
  const L = stop.line;
  if (!Number.isInteger(L) || !lines[L] || !Array.isArray(stop.point)) return null;
  if (c.firstCutLine === null || L < c.firstCutLine) return null;
  if (c.torchOffLine !== null && L > c.torchOffLine) return null;
  if (c.firstCutLine <= c.torchOnLine) return null; // torç açma ile ilk kesim aynı satırda
  const okLine = (i) => {
    const l = lines[i];
    return l.contour === c.index && isCutMove(lines, i) && !l.relative && xyKnown(l)
      && l.to[2] !== null && l.feed !== null;
  };
  if (!okLine(L)) return null;

  // prob bloğu: (yalın G91) + G38.2 .. G4 (yoksa torç açma satırı)
  let bStart = c.probeLine;
  if (bStart - 1 >= c.prepStart && isBareG91(lines[bStart - 1])) bStart--;
  const bEnd = c.delayLine !== null ? c.delayLine : c.torchOnLine;
  let g91 = false;
  for (let i = bStart; i <= bEnd; i++) {
    const l = lines[i];
    // blok içinde XY hareketi olursa devam noktasından uzaklaşılır
    if (l.words.some((w) => w.letter === 'X' || w.letter === 'Y')) return null;
    if (i <= c.probeLine && l.words.some((w) => w.letter === 'G' && w.value === 91)) g91 = true;
  }
  if (lines[c.probeLine].relative && !g91) return null; // göreli prob bloğun dışında açılmış
  if (lines[bEnd].relative) return null;                // blok sonunda mutlak konum gerekli

  // yol boyunca geri alma
  const m = measure(lines[L], stop.point[0], stop.point[1]);
  let cur = L;
  let sCur = m.fraction * lengthOf(lines[L]);
  let remaining = Math.max(0, Number(backoff) || 0);
  while (remaining > sCur + 1e-9) {
    remaining -= sCur;
    let i = cur - 1;
    while (i >= c.firstCutLine && lines[i].motion === null) i--;
    if (i < c.firstCutLine || !okLine(i)) return null; // kontür başı aşıldı
    cur = i;
    sCur = lengthOf(lines[i]);
  }
  const sNew = Math.max(0, sCur - remaining);
  const line = lines[cur];
  const P = pointAt(line, sNew).map((v) => Number(formatNumber(v)));
  const f = formatNumber;
  const cutZ = f(line.to[2]);
  const feed = f(line.feed);

  const out = [];
  out.push('G0 X' + f(P[0]) + ' Y' + f(P[1]));
  for (let i = bStart; i <= bEnd; i++) out.push(src[i]);
  for (let i = bEnd + 1; i < cur; i++) if (modalOnly(lines[i])) out.push(src[i]);
  out.push('G1 Z' + cutZ + ' F' + feed);
  const ex = extras(line);
  if (lengthOf(line) - sNew >= MIN_REST) {
    let s = line.motion === 'G1' ? 'G1' : line.motion;
    s += ' X' + f(line.to[0]) + ' Y' + f(line.to[1]);
    if (line.arc) s += ' I' + f(line.arc.cx - P[0]) + ' J' + f(line.arc.cy - P[1]);
    s += ' Z' + cutZ + ' F' + feed;
    if (ex.length) s += ' ' + ex.join(' ');
    out.push(s);
  } else if (ex.some((e) => e[0] === 'M')) {
    // kalan yol yok sayılacak kadar kısa (yay yazılsa tam daire olurdu); M komutu korunur
    out.push(ex.join(' '));
  }
  for (let i = cur + 1; i < src.length; i++) out.push(src[i]);
  return { body: out, startXY: P };
}

export function buildResume(text, program, stop, mode, { backoff = 0, fileName = '' } = {}) {
  const c = stop ? program.contours[stop.contour] : undefined;
  if (!c) throw new Error('Devam edilecek kontür yok');
  const blocked = resumeBlockReason(program, c.index);
  if (blocked) throw new Error(blocked);
  const { lines: src } = splitLines(text);
  const lineNo = stop && Number.isInteger(stop.line) ? stop.line : c.prepStart;
  const head = [
    '; DEVAM: ' + fileName + ' kontür ' + (c.index + 1) + ', satır ' + (lineNo + 1),
    // Home'dan sonra iş sıfırını kaydıracak ayar satırları yeniden çalıştırılmaz
    ...program.prelude.map((i) => (setsOrigin(program.lines[i]) ? '; DEVAM: atlandı: ' + src[i] : src[i])),
    'G90',
    'G0 Z' + formatNumber(safeZBefore(program, c)),
  ];

  if (mode === 'point' && canResumeAtPoint(program, stop)) {
    const r = pointBody(program, src, c, stop, backoff);
    if (r) return { text: [...head, ...r.body].join('\n') + '\n', startXY: r.startXY };
  }
  const body = src.slice(c.prepStart);
  return { text: [...head, ...body].join('\n') + '\n', startXY: c.startXY.slice() };
}
