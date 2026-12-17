// Sac açısı: bütün işi iş sıfırı (0,0) etrafında döndürür. FluidNC'de G68 yok;
// metin -> metin, DOM'suz saf modül.
import { splitLines } from './interp.js';
import { rewriteXY } from './nest.js';

const isXY = (w) => w.letter === 'X' || w.letter === 'Y';
const isProbe = (w) => w.letter === 'G' && w.value >= 38.2 && w.value <= 38.5;

// deg > 0: saat yönünün tersi. deg === 0: metin aynen (aynı dizge).
export function rotateJob(text, program, deg) {
  if (!Number.isFinite(deg)) throw new Error('Geçersiz sac açısı');
  if (!deg) return text;
  const r = deg * Math.PI / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const rotate = (x, y) => [x * c - y * s, x * s + y * c];
  const val = (line, L) => {
    const w = line.words.find((x) => x.letter === L);
    return w ? w.value : 0;
  };

  const { eol } = splitLines(text);
  const out = program.lines.map((line, i) => {
    // yalnız hareket (G0-G3) ve XY'li prob satırları döner; G10 L20 / G92 gibi
    // sıfır belirleyen satırlar olduğu gibi kalır
    const moves = line.motion || line.words.some(isProbe);
    if (!moves || !line.words.some(isXY)) return line.raw + eol[i];
    const [px, py] = line.to;
    if (px === null || py === null) {
      throw new Error('Satır ' + (line.index + 1) + ': konumu bilinmeyen hareket döndürülemez');
    }
    let x, y;
    if (line.relative) {
      // göreli hareket: fark vektörü döner
      [x, y] = rotate(val(line, 'X'), val(line, 'Y'));
    } else {
      [x, y] = rotate(px, py);
    }
    const arcWord = line.arc && line.words.some((w) => w.letter === 'I' || w.letter === 'J');
    if (!arcWord) return rewriteXY(line.raw, line.words, { x, y }) + eol[i];
    const [ci, cj] = rotate(val(line, 'I'), val(line, 'J'));
    return rewriteXY(line.raw, line.words, { x, y, i: ci, j: cj }) + eol[i];
  });
  return out.join('');
}
