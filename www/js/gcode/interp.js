// G-code yorumlayıcı: satırları hareketlere, hareketleri kontürlere çevirir.
// DOM'suz saf modül (Node'da test edilir).

export function splitLines(text) {
  const lines = [];
  const eol = [];
  let start = 0;
  const n = text.length;
  let i = 0;
  while (i < n) {
    const ch = text[i];
    if (ch === '\n' || ch === '\r') {
      let e = ch;
      if (ch === '\r' && text[i + 1] === '\n') e = '\r\n';
      lines.push(text.slice(start, i));
      eol.push(e);
      i += e.length;
      start = i;
    } else i++;
  }
  if (start < n) { lines.push(text.slice(start)); eol.push(''); }
  return { lines, eol };
}

const NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)/;

export function words(raw) {
  const out = [];
  let i = 0;
  const n = raw.length;
  while (i < n) {
    const ch = raw[i];
    if (ch === ';') break;
    if (ch === '(') {
      const close = raw.indexOf(')', i);
      if (close < 0) break;
      i = close + 1;
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let j = i + 1;
      while (j < n && (raw[j] === ' ' || raw[j] === '\t')) j++;
      const m = NUM.exec(raw.slice(j));
      if (m) {
        out.push({ letter: ch.toUpperCase(), value: parseFloat(m[0]), start: j, end: j + m[0].length });
        i = j + m[0].length;
        continue;
      }
    }
    i++;
  }
  return out;
}

const AXES = ['X', 'Y', 'Z'];
const TAU = Math.PI * 2;

const snap = (v) => Math.round(v * 1e9) / 1e9;

// Makine koordinatı ya da sıfır/konum değiştiren komutlar: çizim, sınır ve devam dosyası bunları
// iş koordinatında doğru izleyemez (ör. `G53 G0 Z-5` güvenli yükseklik sanılırdı). Dosya reddedilir.
const near = (v, g) => Math.abs(v - g) < 1e-6;
const REJECT_G = [
  [53, 'G53 (makine koordinatı)'],
  [92, 'G92 (konum kaydırma)'], [92.1, 'G92.1'], [92.2, 'G92.2'], [92.3, 'G92.3'],
  [28, 'G28 (park noktasına gitme)'], [28.1, 'G28.1'],
  [30, 'G30 (park noktasına gitme)'], [30.1, 'G30.1'],
];

function arcBounds(from, to, cx, cy, cw, acc) {
  const r = Math.hypot(from[0] - cx, from[1] - cy);
  const a0 = Math.atan2(from[1] - cy, from[0] - cx);
  const a1 = Math.atan2(to[1] - cy, to[0] - cx);
  let sweep = cw ? a0 - a1 : a1 - a0;
  sweep = ((sweep % TAU) + TAU) % TAU;
  if (sweep < 1e-9) sweep = TAU;
  // 0/90/180/270 derece uç noktaları yay içinde mi
  for (let k = 0; k < 4; k++) {
    const ak = (k * Math.PI) / 2;
    let d = cw ? a0 - ak : ak - a0;
    d = ((d % TAU) + TAU) % TAU;
    if (d <= sweep + 1e-9) acc(snap(cx + r * Math.cos(ak)), snap(cy + r * Math.sin(ak)));
  }
}

// Kesim hareketi: G1/G2/G3 ve torç satırdan sonra açık YA DA satırdan önce açıktı
// (Line.torch satır SONRASI durumdur; `G1 X9 F900 M5` son kesim, `M3 G1 X5` ilk kesim sayılır).
export function isCutMove(lines, i) {
  const l = lines[i];
  if (l.motion !== 'G1' && l.motion !== 'G2' && l.motion !== 'G3') return false;
  return l.torch || (i > 0 && lines[i - 1].torch);
}

export function interpret(text) {
  const { lines: rawLines } = splitLines(text);
  const lines = [];
  let pos = [null, null, null];
  let relative = false;
  let modal = null; // 'G0'..'G3'
  let feed = null;
  let torch = false;
  const bmin = [Infinity, Infinity];
  const bmax = [-Infinity, -Infinity];
  let hasBounds = false;
  let xyUnknown = false;
  const addPt = (x, y) => {
    if (x === null || y === null) return;
    hasBounds = true;
    if (x < bmin[0]) bmin[0] = x;
    if (y < bmin[1]) bmin[1] = y;
    if (x > bmax[0]) bmax[0] = x;
    if (y > bmax[1]) bmax[1] = y;
  };
  // satır meta (yorumlayıcı içi)
  const meta = [];

  rawLines.forEach((raw, index) => {
    const ws = words(raw);
    const get = (L) => { const w = ws.find((x) => x.letter === L); return w ? w.value : undefined; };
    let probe = false, g4 = false, g10 = false, torchOn = false, torchOff = false;
    let m3 = false, m5 = false;
    let lineMotion = null;
    for (const w of ws) {
      if (w.letter === 'G') {
        const v = w.value;
        if (v === 20) throw new Error('İnç (G20) dosyası desteklenmiyor');
        const bad = REJECT_G.find(([g]) => near(v, g));
        if (bad) throw new Error('Satır ' + (index + 1) + ': ' + bad[1] + ' desteklenmiyor');
        if (v === 90) relative = false;
        else if (v === 91) relative = true;
        else if (v === 0 || v === 1 || v === 2 || v === 3) { modal = 'G' + v; lineMotion = modal; }
        else if (v >= 38.2 && v <= 38.5) probe = true;
        else if (v === 4) g4 = true;
        else if (v === 10) g10 = true;
      } else if (w.letter === 'M') {
        if (w.value === 3) m3 = true;
        else if (w.value === 5) m5 = true;
      }
    }
    if (g10 && get('L') !== 20) {
      throw new Error('Satır ' + (index + 1) + ': G10 yalnız L20 ile (G10 L20 P1 ...) desteklenir; başka G10 desteklenmiyor');
    }
    const f = get('F');
    if (f !== undefined) feed = f;
    const axisWord = AXES.some((a) => get(a) !== undefined);
    const xyWord = get('X') !== undefined || get('Y') !== undefined;
    // Yalnız I/J ile tam daire: satır hareket sayılmazdı (sessizce atlanırdı)
    if ((modal === 'G2' || modal === 'G3') && !axisWord && !g4 && !g10
      && (get('I') !== undefined || get('J') !== undefined)) {
      throw new Error('Satır ' + (index + 1) + ': X/Y yazılmadan (yalnız I/J ile) tam daire desteklenmiyor; bitiş noktasını yazın');
    }

    if (m3) {
      const s = get('S');
      if (s === undefined || s > 0) torchOn = true; else torchOff = true;
    }
    if (m5) torchOff = true;

    const from = pos.slice();
    let to = pos.slice();
    let motion = null;
    let arc = null;
    const l10 = g10 && get('L') === 20;

    if (l10) {
      AXES.forEach((a, k) => { const v = get(a); if (v !== undefined) to[k] = v; });
    } else if (probe) {
      // prob: XY hareketi varsa uygula, Z artık bilinmez
      AXES.forEach((a, k) => {
        const v = get(a);
        if (v !== undefined && k < 2) to[k] = relative ? (to[k] === null ? null : to[k] + v) : v;
      });
      to[2] = null;
    } else if (axisWord && !g4 && modal) {
      motion = modal;
      AXES.forEach((a, k) => {
        const v = get(a);
        if (v === undefined) return;
        if (relative) to[k] = to[k] === null ? null : to[k] + v;
        else to[k] = v;
      });
      if (motion === 'G2' || motion === 'G3') {
        const I = get('I'), J = get('J');
        if (get('R') !== undefined && I === undefined && J === undefined) {
          throw new Error('Satır ' + (index + 1) + ': R biçimli yay (G2/G3 R...) desteklenmiyor, I/J kullanın');
        }
        if (I === undefined && J === undefined) {
          throw new Error('Satır ' + (index + 1) + ': yay için I/J merkez ofseti yok');
        }
        if (from[0] === null || from[1] === null) {
          throw new Error('Satır ' + (index + 1) + ': yay başlangıç konumu bilinmiyor');
        }
        arc = { cx: from[0] + (I || 0), cy: from[1] + (J || 0), cw: motion === 'G2' };
      }
    }

    // XY sözcüğü var ama konum bilinmiyor (ör. dosya G91 ile başlıyor): sınır hesaplanamaz
    if ((motion || probe) && xyWord && (to[0] === null || to[1] === null)) xyUnknown = true;

    if (motion) {
      if (arc && to[0] !== null && to[1] !== null) {
        addPt(from[0], from[1]);
        addPt(to[0], to[1]);
        arcBounds(from, to, arc.cx, arc.cy, arc.cw, addPt);
      } else {
        addPt(to[0], to[1]);
      }
    }

    pos = to;
    if (torchOn) torch = true;
    else if (torchOff) torch = false;

    lines.push({
      index, raw, motion, from, to: to.slice(), arc, feed, torch, relative,
      contour: null, words: ws,
    });
    const modeWord = ws.some((w) => w.letter === 'G' && (w.value === 90 || w.value === 91));
    meta.push({ probe, g4, l10, torchOff, motion, axisWord, xyWord, modeWord, hasZ: get('Z') !== undefined });
  });

  // torç geçişlerini yeniden hesapla (açılış = kapalıyken açma, kapanış = açıkken kapatma)
  const contours = [];
  let open = null;
  const prevTorch = (i) => (i === 0 ? false : lines[i - 1].torch);
  for (let i = 0; i < lines.length; i++) {
    const was = prevTorch(i);
    const now = lines[i].torch;
    if (!was && now) {
      open = { torchOnLine: i };
    } else if (was && !now && open) {
      open.torchOffLine = i;
      contours.push(open);
      open = null;
    }
  }
  if (open) { open.torchOffLine = null; contours.push(open); }

  // ilk hareket satırı
  let firstMotion = lines.findIndex((l, i) => l.motion !== null || meta[i].probe);
  if (firstMotion < 0) firstMotion = lines.length;

  // önceki kontürün torç kapalı kuyruğunu atlayıp ilk G0 hareketinden başlar
  const nextPrepStart = (off, on) => {
    for (let i = off + 1; i < on; i++) if (lines[i].motion === 'G0') return i;
    return off + 1;
  };

  const result = contours.map((c, idx) => {
    const prepStart = idx === 0
      ? Math.min(firstMotion, c.torchOnLine)
      : nextPrepStart(contours[idx - 1].torchOffLine, c.torchOnLine);
    let probeLine = null, offsetLine = null, pierceZLine = null;
    for (let i = prepStart; i < c.torchOnLine; i++) if (meta[i].probe) probeLine = i;
    const after = probeLine === null ? prepStart : probeLine;
    for (let i = after; i < c.torchOnLine; i++) if (meta[i].l10) offsetLine = i;
    const zFrom = offsetLine !== null ? offsetLine : after;
    for (let i = zFrom; i < c.torchOnLine; i++) {
      if (meta[i].motion && meta[i].hasZ) pierceZLine = i;
    }
    const end = c.torchOffLine === null ? lines.length - 1 : c.torchOffLine;
    let firstCutLine = null, delayLine = null, relativeCut = false;
    for (let i = c.torchOnLine; i <= end; i++) {
      if (firstCutLine === null && meta[i].motion && lines[i].torch) firstCutLine = i;
      if (firstCutLine === null && delayLine === null && meta[i].g4) delayLine = i;
      if (lines[i].relative && meta[i].motion) relativeCut = true;
    }
    // Devam dosyası gövdeyi prepStart'tan G90 başlığıyla çalıştırır. Hazırlıktan bitişe göreli XY
    // hareketi (bilinmeyen yerden kayar) ya da gövdenin ilk G90/G91'inden önce göreli kipte bir
    // hareket (devamda mutlak çalışırdı) varsa bu kontürden devam güvenli değildir.
    let relativeXY = false;
    let modeSet = false;
    for (let i = prepStart; i <= end && !relativeXY; i++) {
      if (meta[i].modeWord) modeSet = true;
      const moves = meta[i].motion || meta[i].probe;
      if (!moves) continue;
      if (lines[i].relative && meta[i].xyWord) relativeXY = true;
      else if (!modeSet && lines[i].relative) relativeXY = true;
    }
    const on = lines[c.torchOnLine];
    return {
      index: idx,
      prepStart,
      probeLine,
      offsetLine,
      pierceZLine,
      torchOnLine: c.torchOnLine,
      delayLine,
      firstCutLine,
      torchOffLine: c.torchOffLine,
      relativeCut,
      relativeXY,
      startXY: [on.to[0], on.to[1]],
    };
  });

  result.forEach((c) => {
    const end = c.torchOffLine === null ? lines.length - 1 : c.torchOffLine;
    for (let i = c.prepStart; i <= end; i++) lines[i].contour = c.index;
  });

  const prelude = [];
  const preEnd = result.length ? result[0].prepStart : firstMotion;
  for (let i = 0; i < preEnd; i++) prelude.push(i);

  return {
    lines,
    contours: result,
    bounds: hasBounds ? { min: bmin, max: bmax } : null,
    xyUnknown,
    prelude,
  };
}
