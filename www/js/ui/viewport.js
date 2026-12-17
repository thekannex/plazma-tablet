// Çizim alanının yakınlaştırma/kaydırma hesapları (saf; Node'da test edilir).
// Görünüm v = { k, tx, ty }: temel (sığdırılmış) ekran noktası p → k·p + t.
// k = 1, t = 0 "tüm parça" görünümüdür; daha fazla küçülmez, kaydırma çizimin dışına taşmaz.

export const FULL = Object.freeze({ k: 1, tx: 0, ty: 0 });
export const MAX_ZOOM = 50;
const DOUBLE_TAP_ZOOM = 3;

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Kaydırma sınırı: büyütülmüş çizim alanı (k·w × k·h) en fazla yarım ekran dışarı kayar
// (sacın kenarındaki parça da ekranın ortasına getirilebilsin, çizim kaybolmasın)
const EDGE = 0.5;
function bound(v, w, h) {
  if (v.k <= 1 + 1e-9) return { ...FULL };
  return {
    k: v.k,
    tx: clamp(v.tx, w * (1 - v.k) - w * EDGE, w * EDGE),
    ty: clamp(v.ty, h * (1 - v.k) - h * EDGE, h * EDGE),
  };
}

export const isZoomed = (v) => v.k > 1 + 1e-9;

// (px, py) noktası yerinde kalacak şekilde f kat büyüt / küçült
export function zoomAt(v, f, px, py, w, h) {
  const k = clamp(v.k * f, 1, MAX_ZOOM);
  const r = k / v.k;
  return bound({ k, tx: px - (px - v.tx) * r, ty: py - (py - v.ty) * r }, w, h);
}

export function panBy(v, dx, dy, w, h) {
  return bound({ k: v.k, tx: v.tx + dx, ty: v.ty + dy }, w, h);
}

// Çift dokunma: tüm görünümdeyse dokunulan yere yaklaş, yakınsa tüm görünüme dön
export function doubleTap(v, px, py, w, h) {
  return isZoomed(v) ? { ...FULL } : zoomAt(v, DOUBLE_TAP_ZOOM, px, py, w, h);
}

// Temel dönüşüm (fitTransform) + görünüm → çizimde kullanılan dönüşüm
export function applyView(T, v) {
  const scale = T.scale * v.k;
  const ox = T.ox * v.k + v.tx;
  const oy = T.oy * v.k + v.ty;
  return { scale, ox, oy, toScreen: ([x, y]) => [ox + x * scale, oy - y * scale] };
}

// v0 görünümüyle çizilmiş resmi v1 görünümüne taşıyan ekran dönüşümü: p1 = s·p0 + (x, y)
// (hareket sürerken eski resim büyütülüp kaydırılır; parmak kalkınca keskin çizilir)
export function relayer(v0, v1) {
  const s = v1.k / v0.k;
  return { s, x: v1.tx - s * v0.tx, y: v1.ty - s * v0.ty };
}
