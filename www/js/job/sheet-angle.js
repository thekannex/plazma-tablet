// Sac açısı ölçümü: köşeden başlayan kenar üzerinde iki makine noktasından sacın eğimi.
// Saf modül (DOM yok). Açı, rotateJob'a verilir: pozitif = saat yönünün tersi (iş sıfırı etrafında).
import { CORNERS } from '../gcode/nest.js';
import { WCO_TOLERANCE, fmtDeg } from './precheck.js';

export const MIN_EDGE_MM = 300; // kenar noktası köşeye en az bu kadar uzak olmalı
export const MAX_DEG = 45; // |açı| bunun üstündeyse ölçüm reddedilir (köşe ya da kenar yanlış seçilmiş)
export const WARN_DEG = 5; // |açı| bunun üstündeyse kullanıcıdan onay istenir

const isPoint = (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

// p1, p2: makine XY. Beklenen kenar yönü [sx, 0]; sonuç, bu yönü (p2 - p1) yönüne çeviren
// işaretli açıdır (derece, (-180, 180]).
export function measureAngle({ corner, p1, p2 } = {}) {
  const c = CORNERS[corner];
  if (!c) return { ok: false, reason: 'Köşe tanınmıyor' };
  if (!isPoint(p1) || !isPoint(p2)) return { ok: false, reason: 'Kenar noktası koordinatları geçersiz' };
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  if (Math.hypot(dx, dy) < MIN_EDGE_MM) {
    return { ok: false, reason: 'Kenar noktası köşeye en az 300 mm uzak olmalı' };
  }
  const dot = c.sx * dx; // [sx,0] · (dx,dy)
  const cross = c.sx * dy; // [sx,0] x (dx,dy)
  const deg = (Math.atan2(cross + 0, dot) * 180) / Math.PI + 0; // +0: -0'ı 0 yapar
  return { ok: true, deg };
}

// saved = { p1:[x,y], deg } ya da null; wco = kartın bildirdiği [x,y,z] ya da bilinmiyor.
// İş sıfırı kaydedilen köşe noktasından ayrıldıysa açı artık geçerli değildir.
// wco bilinmiyorsa (null) kayıtlı açı için 'stale' döner; app, WCO'nun hiç okunmadığını 'unknown' diye ayırır.
export function angleState(saved, wco) {
  if (!saved) return { state: 'none', deg: 0 };
  const deg = saved.deg;
  if (!Array.isArray(wco) || !Array.isArray(saved.p1)) return { state: 'stale', deg };
  const near =
    Math.abs(wco[0] - saved.p1[0]) <= WCO_TOLERANCE && Math.abs(wco[1] - saved.p1[1]) <= WCO_TOLERANCE;
  return { state: near ? 'ok' : 'stale', deg };
}

const finite = (v) => Number.isFinite(v);

// İşaretlenen köşe (p1) hâlâ iş sıfırı mı? wco bilinmiyorsa false
export function cornerStillZero(p1, wco) {
  return isPoint(p1) && Array.isArray(wco)
    && Math.abs(wco[0] - p1[0]) <= WCO_TOLERANCE && Math.abs(wco[1] - p1[1]) <= WCO_TOLERANCE;
}

// Kartın bildirdiği durumdan şu anki makine XY'si: önce MPos, yoksa WPos + WCO; bilinmiyorsa null
export function machineXY(status) {
  const m = status?.mpos;
  if (Array.isArray(m) && finite(m[0]) && finite(m[1])) return [m[0], m[1]];
  const w = status?.wpos;
  const c = status?.wco;
  if (status?.wcoKnown && Array.isArray(w) && Array.isArray(c) && finite(w[0] + c[0]) && finite(w[1] + c[1])) {
    return [w[0] + c[0], w[1] + c[1]];
  }
  return null;
}

// "Kenar noktası" tuşu: pendingP1 = işaretlenen köşenin makine XY'si, p2 = şu anki makine XY'si,
// wco = kartın WCO'su (biliniyorsa; iş sıfırı köşeden ayrıldıysa ölçüm geçersiz).
// → { ok: true, deg, warn } (warn: |deg| > WARN_DEG, onay gerekir) ya da { ok: false, reason }
export function measureEdge({ corner, p1, p2, wco = null } = {}) {
  const lost = Array.isArray(wco) && isPoint(p1)
    && (Math.abs(wco[0] - p1[0]) > WCO_TOLERANCE || Math.abs(wco[1] - p1[1]) > WCO_TOLERANCE);
  if (!isPoint(p1) || lost) return { ok: false, reason: 'Önce köşeyi işaretleyin' };
  if (!isPoint(p2)) return { ok: false, reason: 'Makine konumu okunamadı' };
  const r = measureAngle({ corner, p1, p2 });
  if (!r.ok) return r;
  if (Math.abs(r.deg) > MAX_DEG) {
    return { ok: false, reason: `Ölçülen açı çok büyük (${fmtDeg(r.deg)}°): köşe seçimi ya da kenar yanlış olabilir. Torcu köşeden X yönündeki kenar boyunca götürün.` };
  }
  return { ok: true, deg: r.deg, warn: Math.abs(r.deg) > WARN_DEG };
}
