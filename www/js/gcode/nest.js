// Dizilim: tek parçalık G-code'u saca N kopya olarak dizer. Metin -> metin, DOM'suz saf modül.
import { interpret, splitLines } from './interp.js';
import { formatNumber } from './params.js';
import { partShape, rotateShape, solveLayout, latticeCells } from './packing.js';

// Köşe kodları ve kopyaların ilerleme yönü (iş sıfırı sac köşesindedir)
export const CORNERS = {
  fl: { sx: 1, sy: 1 },
  fr: { sx: -1, sy: 1 },
  rl: { sx: 1, sy: -1 },
  rr: { sx: -1, sy: -1 },
};

const MAX_BYTES = 2097152; // 2 MB
export const MAX_COUNT = 999; // en çok adet

const isXY = (w) => w.letter === 'X' || w.letter === 'Y';

// Kopyalanan bölümün son satırı: son kontürün torç kapanışı; hemen ardından gelen bitişik
// G1/G2/G3 XY hareketleri (çıkış hareketi) da bölümdendir. İlk G0'da, yalnız Z hareketinde ya da
// açıklama/boş olmayan hareketsiz satırda durur; sonrası (park, M30) kuyruktur.
function sectionEnd(program) {
  const lines = program.lines;
  const last = program.contours[program.contours.length - 1];
  if (last.torchOffLine === null) return lines.length - 1;
  let end = last.torchOffLine;
  for (let i = end + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.words.length) continue; // boş satır ya da açıklama
    const m = l.motion;
    if ((m === 'G1' || m === 'G2' || m === 'G3') && l.words.some(isXY)) end = i;
    else break;
  }
  return end;
}

// Kopyalanan bölümün sınır kutusu (yay uçları dahil); kuyruk hareketleri girmez.
export function partBounds(program) {
  if (!program || !program.contours.length) return null;
  const end = sectionEnd(program);
  const t = program.lines.slice(0, end + 1).map((l) => l.raw).join('\n') + '\n';
  return interpret(t).bounds;
}

// Dizilim yapılamıyorsa Türkçe neden, yapılabiliyorsa null
export function nestBlockReason(text, program) {
  if (!program || !program.contours.length) return 'Dosyada kesim konturu bulunamadı';
  if (!program.bounds) return 'Dosyanın sınırı hesaplanamadı';
  if (program.contours[program.contours.length - 1].torchOffLine === null) {
    return 'Dosyada son kontürden sonra torç kapatma yok';
  }
  if (program.xyUnknown) return 'Dosyada konumu bilinmeyen XY hareketi var';
  if (program.contours.some((c) => c.relativeXY)) return 'Dosyada göreli (G91) XY hareketi var';
  const first = program.contours[0].prepStart;
  const end = sectionEnd(program);
  for (const l of program.lines) {
    if (l.words.some((w) => w.letter === 'G' && (w.value === 92 || w.value === 53 || w.value === 28))
      && l.words.some(isXY)) return 'Dosyada G92/G53/G28 ile konum değiştiren satır var';
    const g10 = l.words.some((w) => w.letter === 'G' && w.value === 10);
    if (g10 && l.words.some(isXY)) return 'Dosyada X/Y sıfırını değiştiren G10 L20 satırı var';
    if (l.index >= first && l.index <= end && l.relative && l.words.some(isXY)) {
      return 'Dosyada göreli (G91) XY hareketi var';
    }
  }
  return null;
}

// Saca kaç parça sığar: ızgara (sütun x satır)
export function planGrid({ partW, partH, sheetW, sheetH, gap, margin, count }) {
  const cols = Math.max(0, Math.floor((sheetW - 2 * margin + gap) / (partW + gap)));
  const rows = Math.max(0, Math.floor((sheetH - 2 * margin + gap) / (partH + gap)));
  const max = cols * rows;
  return { cols, rows, max, fits: count <= max };
}

// 0° ve 90° yerleşimin sığdırdığı adet; fazlasını sığdıran yön önerilir (eşitse 0)
export function bestOrientation({ bounds, sheetW, sheetH, gap, margin }) {
  const w = bounds.max[0] - bounds.min[0];
  const h = bounds.max[1] - bounds.min[1];
  const max0 = planGrid({ partW: w, partH: h, sheetW, sheetH, gap, margin, count: 1 }).max;
  const max90 = planGrid({ partW: h, partH: w, sheetW, sheetH, gap, margin, count: 1 }).max;
  return { max0, max90, suggest: max90 > max0 ? 90 : 0 };
}

export const LAYOUTS = ['grid', 'flip', 'stagger']; // düz / ters çevirmeli / kaydırmalı

// Kutu k*90° döndürülünce: {minX,maxX,minY,maxY}
function rotBox(b, deg) {
  const ps = [[b.min[0], b.min[1]], [b.max[0], b.min[1]], [b.min[0], b.max[1]], [b.max[0], b.max[1]]].map(([x, y]) => rotPt(x, y, deg));
  const xs = ps.map((p) => p[0]); const ys = ps.map((p) => p[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

// Şekle göre düzen hesabı pahalıdır; aynı parça + yön + boşluk + düzen için saklanır (son 8)
const layoutCache = new Map();
function shapeKey(shape) {
  let hsh = 0x811c9dc5;
  for (const sg of shape.segs) {
    for (const v of sg) {
      const t = Math.round(v * 1000);
      hsh ^= t & 0xffff; hsh = Math.imul(hsh, 0x01000193) >>> 0;
      hsh ^= (t >>> 16) & 0xffff; hsh = Math.imul(hsh, 0x01000193) >>> 0;
    }
  }
  return shape.segs.length + ':' + hsh.toString(16);
}
function cachedLayout(program, end, orient, layout, gap) {
  const base = partShape(program, end);
  if (!base) return null;
  const key = [shapeKey(base), orient, gap, layout].join('|');
  if (layoutCache.has(key)) {
    const v = layoutCache.get(key);
    layoutCache.delete(key); layoutCache.set(key, v); // en yeni sona
    return v;
  }
  const v = solveLayout(rotateShape(base, orient), layout, gap);
  layoutCache.set(key, v);
  if (layoutCache.size > 8) layoutCache.delete(layoutCache.keys().next().value);
  return v;
}

// Saca yerleşecek kopyalar (kesim sırasıyla): [{ rot, dx, dy, r, c }]. Izgarada (grid) parça kutusu,
// öbür düzenlerde parçanın şekli kullanılır. Sığanların hepsi döner (adetle kesilmez).
export function layoutCells(program, { gap, margin, sheetW, sheetH, corner, orient, layout = 'grid' }) {
  const cor = CORNERS[corner];
  if (!cor) throw new Error('Bilinmeyen köşe: ' + corner);
  const b = partBounds(program) || program.bounds;
  if (!b) throw new Error('Dosyada kesilecek XY hareketi yok');
  const o = orient === 90 ? 90 : 0;
  if (layout === 'flip' || layout === 'stagger') {
    const L = cachedLayout(program, sectionEnd(program), o, layout, gap);
    if (L) {
      const boxes = { 0: rotBox(b, o), 180: rotBox(b, o + 180) };
      return latticeCells(L, boxes, { sheetW, sheetH, margin, corner: cor })
        .map((p) => ({ rot: o + p.rot, dx: p.tx, dy: p.ty, r: p.r, c: p.c }));
    }
  }
  const rb = rotBox(b, o);
  const w = rb.maxX - rb.minX;
  const h = rb.maxY - rb.minY;
  const plan = planGrid({ partW: w, partH: h, sheetW, sheetH, gap, margin, count: 1 });
  const cells = [];
  for (let k = 0; k < plan.max; k++) {
    const r = Math.floor(k / plan.cols);
    const pos = k % plan.cols;
    const c = r % 2 === 0 ? pos : plan.cols - 1 - pos; // zikzak
    const offX = margin + c * (w + gap);
    const offY = margin + r * (h + gap);
    cells.push({
      rot: o,
      dx: cor.sx === 1 ? offX - rb.minX : -offX - rb.maxX,
      dy: cor.sy === 1 ? offY - rb.minY : -offY - rb.maxY,
      r, c,
    });
  }
  return cells;
}

// Satırdaki X/Y (ve verilirse I/J) sözcüklerini yeniden yazar; diğer sözcükler ve açıklamalar kalır.
export function rewriteXY(raw, ws, { x, y, i, j }) {
  const rangeOf = (w) => {
    let p = w.start - 1;
    while (p > 0 && (raw[p] === ' ' || raw[p] === '\t')) p--; // harfe kadar geri
    return { from: p, to: w.end };
  };
  const edits = [];
  const plan = (pred, str) => {
    const list = ws.filter(pred);
    list.forEach((w, k) => {
      const r = rangeOf(w);
      if (k === 0) edits.push({ from: r.from, to: r.to, str });
      else {
        // sonraki sözcüğü önündeki boşluklarla birlikte sil
        let f = r.from;
        while (f > 0 && (raw[f - 1] === ' ' || raw[f - 1] === '\t')) f--;
        edits.push({ from: f, to: r.to, str: '' });
      }
    });
    return list.length > 0;
  };
  if (!plan(isXY, 'X' + formatNumber(x) + ' Y' + formatNumber(y))) {
    throw new Error('Satırda X/Y sözcüğü yok');
  }
  if (i !== undefined && j !== undefined) {
    plan((w) => w.letter === 'I' || w.letter === 'J', 'I' + formatNumber(i) + ' J' + formatNumber(j));
  }
  edits.sort((a, b) => b.from - a.from);
  let out = raw;
  for (const e of edits) out = out.slice(0, e.from) + e.str + out.slice(e.to);
  return out;
}

// (x, y) noktasını k*90° döndürür
function rotPt(x, y, deg) {
  const k = (((Math.round(deg / 90) % 4) + 4) % 4);
  return k === 0 ? [x, y] : k === 1 ? [-y, x] : k === 2 ? [-x, -y] : [y, -x];
}

// XY sözcüklü hareket satırını döndürüp kaydırır. Yayda I/J yalnız döndürülür (dönme yay yönünü değiştirmez).
// rot: 0/90/180/270 (verilmezse rot90 ? 90 : 0)
export function transformLine(line, { rot90, rot, dx, dy }) {
  const deg = rot ?? (rot90 ? 90 : 0);
  if (!line.words.some(isXY)) return line.raw;
  if (line.relative) throw new Error('Satır ' + (line.index + 1) + ': göreli XY hareketi dizilemez');
  const [px, py] = line.to;
  if (px === null || py === null) {
    throw new Error('Satır ' + (line.index + 1) + ': XY konumu bilinmiyor');
  }
  const [rx, ry] = rotPt(px, py, deg);
  const nx = rx + dx;
  const ny = ry + dy;
  const arcWord = line.arc && line.words.some((w) => w.letter === 'I' || w.letter === 'J');
  if (!arcWord) return rewriteXY(line.raw, line.words, { x: nx, y: ny });
  const I = (line.words.find((w) => w.letter === 'I') || { value: 0 }).value;
  const J = (line.words.find((w) => w.letter === 'J') || { value: 0 }).value;
  const [ri, rj] = rotPt(I, J, deg);
  return rewriteXY(line.raw, line.words, { x: nx, y: ny, i: ri, j: rj });
}

// Soğutmalı kesim sırası (satranç tahtası): hücreler ({ r, c, ... }) zikzak sırasında gelir.
// Önce satır+sütunu çift olanlar (aralarında birer kopya atlanır), sonra kalanlar; böylece arka arkaya
// kesilen iki kopya yan yana olmaz, ikinci turda komşular soğumuş olur. İkinci tur, ilk turun son
// kopyasına uzak olan uçtan başlar. Yalnız kopyaların sırası değişir, parçanın içi değil.
export function skipOrder(cells) {
  const first = cells.filter((x) => (x.r + x.c) % 2 === 0);
  let second = cells.filter((x) => (x.r + x.c) % 2 !== 0);
  const last = first[first.length - 1];
  if (last && second.length > 1) {
    const d = (x) => (x.r - last.r) ** 2 + (x.c - last.c) ** 2;
    if (d(second[second.length - 1]) > d(second[0])) second = second.slice().reverse();
  }
  return first.concat(second);
}

// text/program: asıl dosya ve yorumu. count >= 2 olmalı.
// order: 'skip' ise kopyalar satranç tahtası sırasıyla kesilir; waitSec > 0 ise her kopyadan sonra
// (sonuncu hariç) güvenli yükseklikte, torç kapalıyken o kadar saniye beklenir (G4).
export function buildNest(text, program, opts) {
  const { count, gap, margin, sheetW, sheetH, corner, orient, safeZ, order, waitSec, layout = 'grid' } = opts;
  const reason = nestBlockReason(text, program);
  if (reason) throw new Error(reason);
  const cor = CORNERS[corner];
  if (!cor) throw new Error('Bilinmeyen köşe: ' + corner);

  const { eol } = splitLines(text);
  const defEol = eol.find((e) => e) || '\n';
  const lines = program.lines;
  const first = program.contours[0].prepStart;
  const end = sectionEnd(program);

  const all = layoutCells(program, { gap, margin, sheetW, sheetH, corner, orient, layout });
  if (count > all.length) throw new Error('Saca en çok ' + all.length + ' adet sığar');
  // ilk 'count' kopya köşeden başlayarak alınır (zikzak); soğutmalı sıra yalnız bunların arasında
  let cells = all.slice(0, count);
  if (order === 'skip') cells = skipOrder(cells);

  const parts = [];
  let size = 0;
  const push = (s) => {
    parts.push(s);
    size += s.length; // bayt >= karakter; kesin ölçüm sonda
    if (size > MAX_BYTES) throw new Error('Dizilim 2 MB iş sınırını aşıyor; adedi azaltın');
  };
  for (let i = 0; i < first; i++) push(lines[i].raw + eol[i]);
  const zLine = 'G90 G0 Z' + formatNumber(safeZ) + defEol
    + (Number.isFinite(waitSec) && waitSec > 0 ? 'G4 P' + formatNumber(waitSec) + ' ; SOGUTMA BEKLEMESI' + defEol : '');
  // başlıkta (ilk kopyadan önce) son verilen ilerleme hızı: 2. ve sonraki kopyalar da aynı hızla başlasın
  let headFeed = null;
  for (let i = 0; i < first; i++) {
    for (const w of lines[i].words) if (w.letter === 'F') headFeed = w.value;
  }
  const feedLine = headFeed === null ? '' : 'F' + formatNumber(headFeed) + defEol;
  cells.forEach((cell, n) => {
    if (n > 0) push(zLine + feedLine);
    for (let i = first; i <= end; i++) {
      const lastOfFile = n === cells.length - 1 && i === lines.length - 1;
      push(transformLine(lines[i], { rot: cell.rot, dx: cell.dx, dy: cell.dy }) + (lastOfFile ? eol[i] : (eol[i] || defEol)));
    }
  });
  for (let i = end + 1; i < lines.length; i++) push(lines[i].raw + eol[i]);

  const out = parts.join('');
  if (new TextEncoder().encode(out).length > MAX_BYTES) {
    throw new Error('Dizilim 2 MB iş sınırını aşıyor; adedi azaltın');
  }
  return { text: out, cells, max: all.length, fits: true };
}
