// İş hattı: ayar düzenlemeleri uygulanmış metin → dizilim (adet) → sac açısı → karta yüklenecek iş.
// Metin → metin, DOM'suz saf modül; hiçbir koşulda hata fırlatmaz (hata `error` alanına yazılır).
import { interpret } from '../gcode/interp.js';
import { findParams } from '../gcode/params.js';
import { buildNest, nestBlockReason, partBounds, planGrid } from '../gcode/nest.js';
import { rotateJob } from '../gcode/rotate.js';

export const DEFAULT_SAFE_Z = 10; // dosyada güvenli yükseklik yoksa (mm)

// Güvenli yükseklik: dosyadaki değerlerin en büyüğü, yoksa 10
function safeZOf(text, program) {
  try {
    const g = findParams(text, program).groups.safeZ;
    if (g.length) return Math.max(...g.map((x) => x.value));
  } catch { /* varsayılan */ }
  return DEFAULT_SAFE_Z;
}

// text: ayarlar uygulanmış (düzenlenmiş) metin. nest: { count, gap, margin, sheetW, sheetH, corner, orient }.
// deg: sac açısı (derece, sayı; 0 = yok).
// → { text, program, count, max, fits, blocked, error }
//   blocked: dizilim bu dosyada yapılamaz nedeni (yalnız adet >= 2); error: hesap hatası / sığmama.
//   Hata ya da engel varsa text, düzenlenmiş (dizilmemiş, döndürülmemiş) metindir.
export function buildJob({ text, nest, deg = 0 }) {
  const count = Math.max(1, Math.floor(Number(nest?.count) || 1));
  const res = { text, program: null, count, max: null, fits: true, blocked: null, error: null };
  try {
    res.program = interpret(text);
  } catch (e) {
    res.error = e.message;
    return res;
  }
  try {
    let t = text;
    if (count >= 2) {
      const reason = nestBlockReason(text, res.program);
      if (reason) { res.blocked = reason; return res; }
      const { gap, margin, sheetW, sheetH, corner, orient } = nest;
      const b = partBounds(res.program) || res.program.bounds;
      if (!b) { res.error = 'Dosyada kesilecek XY hareketi yok'; return res; }
      const w = b.max[0] - b.min[0];
      const h = b.max[1] - b.min[1];
      const plan = planGrid({
        partW: orient === 90 ? h : w, partH: orient === 90 ? w : h, sheetW, sheetH, gap, margin, count,
      });
      res.max = plan.max;
      res.fits = plan.fits;
      if (!plan.fits) { res.error = 'Saca en çok ' + plan.max + ' adet sığar'; return res; }
      t = buildNest(text, res.program, {
        count, gap, margin, sheetW, sheetH, corner, orient, safeZ: safeZOf(text, res.program),
      }).text;
    }
    if (deg) {
      const p = t === text ? res.program : interpret(t);
      t = rotateJob(t, p, deg);
    }
    const program = t === text ? res.program : interpret(t);
    res.text = t;
    res.program = program;
  } catch (e) {
    res.error = e.message;
    res.text = text;
    try { res.program = interpret(text); } catch { res.program = null; }
  }
  return res;
}

// Karta yüklenmemesi gereken iş sorunu (Türkçe metin) ya da null
export function jobProblem(job) {
  if (!job) return null;
  if (job.error) return job.error;
  if (job.blocked) return job.blocked;
  if (job.fits === false) return `Saca en çok ${job.max} adet sığar`;
  return null;
}
