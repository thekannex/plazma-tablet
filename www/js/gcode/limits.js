// Sınır kontrolü: iş koordinatındaki sınırlar + wco = makine koordinatı; hareket alanına sığmalı.
const r1 = (v) => Math.round(v * 10) / 10;

// bounds: {min:[x,y], max:[x,y]} (iş koordinatı); wco: [x,y,z]; axes: {x:{min,max}, y:{min,max}, ...}
// Sıra: x-min, x-max, y-min, y-max.
export function checkBounds(bounds, wco, axes) {
  const over = [];
  ['x', 'y'].forEach((axis, i) => {
    const lim = axes?.[axis];
    if (!lim) return;
    const lo = bounds.min[i] + (wco?.[i] ?? 0);
    const hi = bounds.max[i] + (wco?.[i] ?? 0);
    if (lo < lim.min) over.push({ axis, side: 'min', by: r1(lim.min - lo) });
    if (hi > lim.max) over.push({ axis, side: 'max', by: r1(hi - lim.max) });
  });
  return { ok: over.length === 0, over };
}
