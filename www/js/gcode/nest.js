// Dizilim: tek parçalık G-code'u saca N kopya olarak dizer. Metin -> metin, DOM'suz saf modül.
import { interpret, splitLines } from './interp.js';
import { formatNumber } from './params.js';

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

// XY sözcüklü hareket satırını döndürüp kaydırır. Yayda I/J yalnız döndürülür.
export function transformLine(line, { rot90, dx, dy }) {
  if (!line.words.some(isXY)) return line.raw;
  if (line.relative) throw new Error('Satır ' + (line.index + 1) + ': göreli XY hareketi dizilemez');
  const [px, py] = line.to;
  if (px === null || py === null) {
    throw new Error('Satır ' + (line.index + 1) + ': XY konumu bilinmiyor');
  }
  const nx = (rot90 ? -py : px) + dx;
  const ny = (rot90 ? px : py) + dy;
  const arcWord = line.arc && line.words.some((w) => w.letter === 'I' || w.letter === 'J');
  if (!arcWord) return rewriteXY(line.raw, line.words, { x: nx, y: ny });
  const I = (line.words.find((w) => w.letter === 'I') || { value: 0 }).value;
  const J = (line.words.find((w) => w.letter === 'J') || { value: 0 }).value;
  return rewriteXY(line.raw, line.words, {
    x: nx, y: ny, i: rot90 ? -J : I, j: rot90 ? I : J,
  });
}

// text/program: asıl dosya ve yorumu. count >= 2 olmalı.
export function buildNest(text, program, opts) {
  const { count, gap, margin, sheetW, sheetH, corner, orient, safeZ } = opts;
  const reason = nestBlockReason(text, program);
  if (reason) throw new Error(reason);
  const cor = CORNERS[corner];
  if (!cor) throw new Error('Bilinmeyen köşe: ' + corner);
  const rot90 = orient === 90;

  const { eol } = splitLines(text);
  const defEol = eol.find((e) => e) || '\n';
  const lines = program.lines;
  const first = program.contours[0].prepStart;
  const end = sectionEnd(program);

  const b = partBounds(program) || program.bounds;
  // döndürülmüş sınır kutusu: (x,y) -> (-y,x)
  const rb = rot90
    ? { minX: -b.max[1], maxX: -b.min[1], minY: b.min[0], maxY: b.max[0] }
    : { minX: b.min[0], maxX: b.max[0], minY: b.min[1], maxY: b.max[1] };
  const w = rb.maxX - rb.minX;
  const h = rb.maxY - rb.minY;
  const plan = planGrid({ partW: w, partH: h, sheetW, sheetH, gap, margin, count });
  if (!plan.fits) throw new Error('Saca en çok ' + plan.max + ' adet sığar');

  const cells = [];
  for (let k = 0; k < count; k++) {
    const r = Math.floor(k / plan.cols);
    const pos = k % plan.cols;
    const c = r % 2 === 0 ? pos : plan.cols - 1 - pos; // zikzak
    const offX = margin + c * (w + gap);
    const offY = margin + r * (h + gap);
    cells.push({
      dx: cor.sx === 1 ? offX - rb.minX : -offX - rb.maxX,
      dy: cor.sy === 1 ? offY - rb.minY : -offY - rb.maxY,
      orient: rot90 ? 90 : 0,
    });
  }

  const parts = [];
  let size = 0;
  const push = (s) => {
    parts.push(s);
    size += s.length; // bayt >= karakter; kesin ölçüm sonda
    if (size > MAX_BYTES) throw new Error('Dizilim 2 MB iş sınırını aşıyor; adedi azaltın');
  };
  for (let i = 0; i < first; i++) push(lines[i].raw + eol[i]);
  const zLine = 'G90 G0 Z' + formatNumber(safeZ) + defEol;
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
      push(transformLine(lines[i], { rot90, dx: cell.dx, dy: cell.dy }) + (lastOfFile ? eol[i] : (eol[i] || defEol)));
    }
  });
  for (let i = end + 1; i < lines.length; i++) push(lines[i].raw + eol[i]);

  const out = parts.join('');
  if (new TextEncoder().encode(out).length > MAX_BYTES) {
    throw new Error('Dizilim 2 MB iş sınırını aşıyor; adedi azaltın');
  }
  return { text: out, cells, max: plan.max, fits: plan.fits };
}
