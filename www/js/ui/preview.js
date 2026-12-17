// Kesim yolu çizimi (canvas). Saf kısımlar (fitTransform, pathData, overflowEdges) Node'da test edilir;
// createPreview tarayıcıda canvas'ı pencere ve piksel yoğunluğuyla birlikte boyutlandırır.
// Büyük dosyalarda donmamak için: hareketler bir kez parçalara çevrilip önbelleğe alınır, her tür
// (boşta / kesim) tek yol olarak çizilir; program katmanı ayrı tuvalde saklanır, torç üstüne konur.
import { isCutMove } from '../gcode/interp.js';
import { FULL, isZoomed, zoomAt, panBy, doubleTap, applyView, relayer } from './viewport.js';

const TAU = Math.PI * 2;
const ARC_STEP = Math.PI / 24; // yaylar 7,5 derecelik doğrulara bölünür

// İş koordinatını ekrana çevirir: Y yukarı, iki eksende eşit ölçek, alan ortalanır.
// sx = ox + x·scale, sy = oy − y·scale
export function fitTransform(bounds, width, height, pad = 24) {
  const b = bounds ?? { min: [-50, -50], max: [50, 50] };
  const spanX = Math.max(b.max[0] - b.min[0], 1e-6);
  const spanY = Math.max(b.max[1] - b.min[1], 1e-6);
  const availW = Math.max(width - 2 * pad, 1);
  const availH = Math.max(height - 2 * pad, 1);
  let scale = Math.min(availW / spanX, availH / spanY);
  // tek nokta / çizgi: sonsuz büyütme olmasın (1 mm ≈ ekranın küçük kenarının yarısı)
  const cap = Math.min(availW, availH) / 2;
  if (!Number.isFinite(scale) || scale > cap) scale = cap;
  const cx = (b.min[0] + b.max[0]) / 2;
  const cy = (b.min[1] + b.max[1]) / 2;
  const ox = width / 2 - cx * scale;
  const oy = height / 2 + cy * scale;
  return { scale, ox, oy, toScreen: ([x, y]) => [ox + x * scale, oy - y * scale] };
}

// Satırların XY parçaları: dörtlüler halinde düz dizi [x1,y1,x2,y2, ...]
function pushLine(out, line) {
  const f = line.from, t = line.to;
  if (f[0] == null || f[1] == null || t[0] == null || t[1] == null) return;
  if (!line.arc) {
    if (f[0] === t[0] && f[1] === t[1]) return; // yalnız Z hareketi
    out.push(f[0], f[1], t[0], t[1]);
    return;
  }
  const { cx, cy, cw } = line.arc;
  const r = Math.hypot(f[0] - cx, f[1] - cy);
  const a0 = Math.atan2(f[1] - cy, f[0] - cx);
  const a1 = Math.atan2(t[1] - cy, t[0] - cx);
  let sweep = cw ? a0 - a1 : a1 - a0;
  sweep = ((sweep % TAU) + TAU) % TAU;
  if (sweep < 1e-9) sweep = TAU; // başlangıç = bitiş: tam tur
  const n = Math.max(2, Math.ceil(sweep / ARC_STEP));
  const dir = cw ? -1 : 1;
  let px = f[0], py = f[1];
  for (let k = 1; k <= n; k++) {
    let x, y;
    if (k === n) { x = t[0]; y = t[1]; } else {
      const a = a0 + dir * sweep * (k / n);
      x = cx + r * Math.cos(a);
      y = cy + r * Math.sin(a);
    }
    out.push(px, py, x, y);
    px = x; py = y;
  }
}

const cache = new WeakMap();

// → { rapid: [...], cut: [...], pierces: [[x,y], ...] } (program başına bir kez hesaplanır)
export function pathData(program) {
  const hit = cache.get(program);
  if (hit) return hit;
  const rapid = [], cut = [];
  const lines = program.lines;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.motion) continue;
    pushLine(isCutMove(lines, i) ? cut : rapid, l);
  }
  const pierces = [];
  for (const c of program.contours) {
    const p = c.startXY;
    if (p && p[0] != null && p[1] != null) pierces.push([p[0], p[1]]);
  }
  const d = { rapid, cut, pierces };
  cache.set(program, d);
  return d;
}

// Bir satır aralığının parçaları (vurgu için; küçük aralıklar)
export function segmentsOf(program, from, to) {
  const out = [];
  for (let i = Math.max(0, from); i <= to && i < program.lines.length; i++) {
    if (program.lines[i].motion) pushLine(out, program.lines[i]);
  }
  return out;
}

// checkBounds taşmaları → sınır kutusunun kırmızı çizilecek kenarları [x1,y1,x2,y2]
export function overflowEdges(bounds, over) {
  if (!bounds || !over?.length) return [];
  const [x0, y0] = bounds.min, [x1, y1] = bounds.max;
  const edge = { 'x:min': [x0, y0, x0, y1], 'x:max': [x1, y0, x1, y1], 'y:min': [x0, y0, x1, y0], 'y:max': [x0, y1, x1, y1] };
  return over.map((o) => edge[o.axis + ':' + o.side]).filter(Boolean);
}

export const COLORS = {
  rapid: 'rgba(169,184,192,0.55)',
  cut: '#4cf03a',
  pierce: '#f4c531',
  torch: '#ff4d43',
  box: 'rgba(138,104,210,0.8)',
  machine: 'rgba(109,143,240,0.55)',
  over: '#ff4d43',
  hiContour: '#f4c531',
  hiLine: '#ffffff',
  originX: '#ff6b5e',
  originY: '#4cf03a',
  mark: '#6dd8ff',
  sheet: '#ff8ad8',
};

// Sac çerçevesinin dört köşesi (iş koordinatı): min/max dikdörtgeni (0,0) etrafında deg derece (saat yönünün tersi) döner
export function sheetPolygon({ min, max, deg = 0 }) {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  return [[min[0], min[1]], [max[0], min[1]], [max[0], max[1]], [min[0], max[1]]]
    .map(([x, y]) => [x * c - y * s, x * s + y * c]);
}

// Görünüm sınırı: program sınırı ile (döndürülmüş) sac çerçevesinin birleşimi; sac yoksa program sınırı
export function viewBounds(bounds, sheet) {
  if (!sheet) return bounds;
  const pts = sheetPolygon(sheet);
  if (bounds) pts.push(bounds.min, bounds.max, [bounds.min[0], bounds.max[1]], [bounds.max[0], bounds.min[1]]);
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  return { min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)] };
}

// Sac çerçevesi: düz pembe çizgi (diğer çizgilerden ayrışsın)
function drawSheet(ctx, sheet, T) {
  const q = sheetPolygon(sheet);
  const segs = [];
  for (let i = 0; i < 4; i++) segs.push(q[i][0], q[i][1], q[(i + 1) % 4][0], q[(i + 1) % 4][1]);
  ctx.setLineDash([]);
  ctx.lineWidth = 3;
  ctx.strokeStyle = COLORS.sheet;
  strokeSegs(ctx, segs, T);
}

// Ekran noktalarından çizilecek etiket sıraları: önce ilk ve son, sonra sırayla seçilmişlere en az minDist uzaktakiler
export function pickLabels(pts, minDist = 32) {
  const n = pts.length;
  if (!n) return [];
  const chosen = n === 1 ? [0] : [0, n - 1];
  const far = (i) => chosen.every((j) => Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]) >= minDist);
  for (let i = 1; i < n - 1; i++) if (far(i)) chosen.push(i);
  return chosen.sort((a, b) => a - b);
}

// Kopya numaraları: açık yazı, siyah kontur; üst üste binenler çizilmez (pickLabels)
export function drawLabels(ctx, labels, T) {
  if (!labels?.length) return;
  ctx.setLineDash([]);
  ctx.font = 'bold 20px Pixel, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 5;
  ctx.lineJoin = 'round';
  const valid = labels.filter((l) => l?.xy && l.xy[0] != null && l.xy[1] != null);
  const pts = valid.map((l) => T.toScreen(l.xy));
  for (const i of pickLabels(pts)) {
    const l = valid[i];
    const [x, y] = pts[i];
    ctx.strokeStyle = '#000';
    ctx.strokeText(l.text, x, y - 16);
    ctx.fillStyle = '#fff';
    ctx.fillText(l.text, x, y - 16);
  }
  ctx.textAlign = 'left';
}

function strokeSegs(ctx, segs, T) {
  if (!segs.length) return;
  const { scale: s, ox, oy } = T;
  ctx.beginPath();
  let lx = NaN, ly = NaN;
  for (let i = 0; i < segs.length; i += 4) {
    const x1 = ox + segs[i] * s, y1 = oy - segs[i + 1] * s;
    // ardışık parçalar birleşikse moveTo atlanır (kesikli çizgi akışı bozulmasın)
    if (x1 !== lx || y1 !== ly) ctx.moveTo(x1, y1);
    lx = ox + segs[i + 2] * s; ly = oy - segs[i + 3] * s;
    ctx.lineTo(lx, ly);
  }
  ctx.stroke();
}

function rectSegs(min, max) {
  const [x0, y0] = min, [x1, y1] = max;
  return [x0, y0, x1, y0, x1, y0, x1, y1, x1, y1, x0, y1, x0, y1, x0, y0];
}

export function drawTorch(ctx, torchPos, T) {
  if (!torchPos || torchPos[0] == null || torchPos[1] == null) return;
  const [x, y] = T.toScreen(torchPos);
  ctx.beginPath();
  ctx.arc(x, y, 8, 0, TAU);
  ctx.fillStyle = COLORS.torch;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#000';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 11, 0, TAU);
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
}

// Programı çizer: boşta hareket soluk kesikli, kesim parlak, delme noktası ✕, torç ●, taşma kırmızı kenar.
// opts: { transform, torchPos, highlight: {contour, line}|null, overflow: checkBounds().over, machineRect: {min,max}|null, sheet: {min,max,deg}|null, labels: [{xy,text}] }
export function drawProgram(ctx, program, { transform: T, torchPos = null, highlight = null, overflow = [], machineRect = null, marks = [], sheet = null, labels = [] } = {}) {
  const d = pathData(program);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (sheet) drawSheet(ctx, sheet, T);

  if (machineRect) {
    ctx.setLineDash([10, 6]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = COLORS.machine;
    strokeSegs(ctx, rectSegs(machineRect.min, machineRect.max), T);
  }

  if (program.bounds) {
    ctx.setLineDash([4, 6]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = COLORS.box;
    strokeSegs(ctx, rectSegs(program.bounds.min, program.bounds.max), T);
  }

  // iş sıfırı: kısa X (kırmızı) ve Y (yeşil) okları
  const [zx, zy] = T.toScreen([0, 0]);
  ctx.setLineDash([]);
  ctx.lineWidth = 3;
  ctx.strokeStyle = COLORS.originX;
  ctx.beginPath(); ctx.moveTo(zx, zy); ctx.lineTo(zx + 26, zy); ctx.stroke();
  ctx.strokeStyle = COLORS.originY;
  ctx.beginPath(); ctx.moveTo(zx, zy); ctx.lineTo(zx, zy - 26); ctx.stroke();

  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = COLORS.rapid;
  strokeSegs(ctx, d.rapid, T);

  ctx.setLineDash([]);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = COLORS.cut;
  strokeSegs(ctx, d.cut, T);

  if (highlight) {
    const c = highlight.contour != null ? program.contours[highlight.contour] : null;
    if (c) {
      const end = c.torchOffLine ?? program.lines.length - 1;
      ctx.lineWidth = 5;
      ctx.strokeStyle = COLORS.hiContour;
      strokeSegs(ctx, segmentsOf(program, c.torchOnLine, end), T);
    }
    if (highlight.line != null) {
      const segs = segmentsOf(program, highlight.line, highlight.line);
      ctx.lineWidth = 6;
      ctx.strokeStyle = COLORS.hiLine;
      strokeSegs(ctx, segs, T);
      const l = program.lines[highlight.line];
      if (l && l.to[0] != null && l.to[1] != null) {
        const [x, y] = T.toScreen(l.to);
        ctx.beginPath(); ctx.arc(x, y, 6, 0, TAU); ctx.fillStyle = COLORS.hiLine; ctx.fill();
      }
    }
  }

  // delme noktaları ✕
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = COLORS.pierce;
  ctx.beginPath();
  for (const p of d.pierces) {
    const [x, y] = T.toScreen(p);
    ctx.moveTo(x - 6, y - 6); ctx.lineTo(x + 6, y + 6);
    ctx.moveTo(x + 6, y - 6); ctx.lineTo(x - 6, y + 6);
  }
  ctx.stroke();

  const edges = overflowEdges(program.bounds, overflow);
  if (edges.length) {
    ctx.lineWidth = 5;
    ctx.strokeStyle = COLORS.over;
    strokeSegs(ctx, edges.flat(), T);
  }

  drawLabels(ctx, labels, T);
  drawMarks(ctx, marks, T);
  drawTorch(ctx, torchPos, T);
  ctx.restore();
}

// İşaretler (sıfır köşesi, kalınan yer, devam başlangıcı): halka + kısa yazı.
// marks: [{ xy:[x,y], color, label }]
export function drawMarks(ctx, marks, T) {
  for (const m of marks || []) {
    if (!m?.xy || m.xy[0] == null || m.xy[1] == null) continue;
    const [x, y] = T.toScreen(m.xy);
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(x, y, 13, 0, TAU);
    ctx.lineWidth = 6; ctx.strokeStyle = '#000'; ctx.stroke();
    ctx.lineWidth = 3; ctx.strokeStyle = m.color || COLORS.mark; ctx.stroke();
    if (m.label) {
      ctx.font = '18px Pixel, sans-serif';
      ctx.textBaseline = 'middle';
      // sağ yarıdaysa yazı halkanın soluna (tuvalden taşmasın)
      const cssW = ctx.canvas.width / (ctx.getTransform?.().a || 1);
      const left = x > cssW / 2;
      ctx.textAlign = left ? 'right' : 'left';
      const tx = left ? x - 18 : x + 18;
      const ty = y < 30 ? y + 26 : y - 18;
      ctx.lineWidth = 4; ctx.strokeStyle = '#000';
      ctx.strokeText(m.label, tx, ty);
      ctx.fillStyle = m.color || COLORS.mark;
      ctx.fillText(m.label, tx, ty);
      ctx.textAlign = 'left';
    }
  }
}

// --- tarayıcı tarafı: canvas denetleyicisi ---

// host: canvas'ı içeren kutu. get(): { program, highlight, overflow, machineRect, torchPos, marks, sheet, labels }
// Dönüş: { invalidate() (program katmanı yeniden), torch() (yalnız torç), resetView(), view, destroy() }
// Yakınlaştırma: iki parmakla aç/kapat, tek parmakla kaydır, çift dokunuşla 3× / tüm görünüm,
// fare tekerleği; büyükken sağ üstte "Tümü ×N" düğmesi. Çizilen alan (dosya, adet, sac) değişince tüm görünüme döner.
export function createPreview(host, canvas, get) {
  const layer = document.createElement('canvas');
  let w = 0, h = 0, dpr = 1;
  let T = null;       // çizimde kullanılan dönüşüm (görünüm uygulanmış)
  let base = null;    // sığdırılmış temel dönüşüm
  let baseKey = '';
  let view = { ...FULL };
  let layerView = view; // program katmanının çizildiği görünüm
  let layerDirty = true;
  let frame = 0;
  let crispTimer = 0;

  const fitBtn = document.createElement('button');
  fitBtn.type = 'button';
  fitBtn.className = 'btn pv-fit';
  fitBtn.hidden = true;
  fitBtn.addEventListener('click', () => setView({ ...FULL }, true));
  host.append(fitBtn);

  function setView(v, crisp) {
    view = v;
    fitBtn.hidden = !isZoomed(view);
    if (!fitBtn.hidden) fitBtn.textContent = `Tümü ×${view.k < 10 ? view.k.toFixed(1).replace('.0', '') : Math.round(view.k)}`;
    if (crisp) layerDirty = true;
    schedule();
  }

  function size() {
    const r = host.getBoundingClientRect();
    dpr = globalThis.devicePixelRatio || 1;
    w = Math.max(1, Math.floor(r.width));
    h = Math.max(1, Math.floor(r.height));
    for (const c of [canvas, layer]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    layerDirty = true;
  }

  function paintLayer(s) {
    const ctx = layer.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, layer.width, layer.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const vb = s.program ? viewBounds(s.program.bounds, s.sheet) : null;
    // çizilen alan ya da pencere değişti → tüm parça görünümü
    const key = JSON.stringify([vb, s.program?.bounds ?? null, w, h]);
    if (key !== baseKey) { baseKey = key; setView({ ...FULL }); }
    base = s.program ? fitTransform(vb, w, h) : null;
    T = base ? applyView(base, view) : null;
    if (s.program) drawProgram(ctx, s.program, { transform: T, highlight: s.highlight, overflow: s.overflow, machineRect: s.machineRect, marks: s.marks, sheet: s.sheet, labels: s.labels });
    layerView = view;
    layerDirty = false;
  }

  function paint() {
    frame = 0;
    const s = get();
    if (layerDirty) paintLayer(s);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (layerView !== view) {
      // hareket sürerken: hazır resmi yeni görünüme büyüt/kaydır (keskin çizim parmak kalkınca)
      const r = relayer(layerView, view);
      ctx.setTransform(r.s, 0, 0, r.s, r.x * dpr, r.y * dpr);
    }
    ctx.drawImage(layer, 0, 0);
    T = base ? applyView(base, view) : null;
    if (T && s.torchPos) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawTorch(ctx, s.torchPos, T);
    }
  }

  const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };

  // --- dokunma hareketleri ---
  const pts = new Map(); // pointerId → [x, y] (çizim kutusuna göre)
  let pinch = null;      // { d, mx, my }
  let start = null;      // hareketin ilk dokunuşu [x, y]
  let moved = false;
  let lastTap = null;    // { t, x, y }

  const local = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const pair = () => {
    const [a, b] = [...pts.values()];
    return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 };
  };

  function onDown(e) {
    if (!base) return;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* yok say */ }
    const p = local(e);
    if (!pts.size) { start = p; moved = false; }
    pts.set(e.pointerId, p);
    if (pts.size === 2) { pinch = pair(); moved = true; }
  }

  function onMove(e) {
    const prev = pts.get(e.pointerId);
    if (!prev) return;
    const p = local(e);
    pts.set(e.pointerId, p);
    if (pts.size === 1) {
      if (!moved && Math.hypot(p[0] - start[0], p[1] - start[1]) > 10) moved = true;
      if (moved && isZoomed(view)) setView(panBy(view, p[0] - prev[0], p[1] - prev[1], w, h));
    } else if (pts.size >= 2 && pinch) {
      const q = pair();
      let v = zoomAt(view, q.d / pinch.d, q.mx, q.my, w, h);
      v = panBy(v, q.mx - pinch.mx, q.my - pinch.my, w, h);
      pinch = q;
      setView(v);
    }
  }

  function onUp(e) {
    if (!pts.delete(e.pointerId)) return;
    if (pts.size < 2) pinch = null;
    if (pts.size) return;
    if (!moved && e.type === 'pointerup') {
      const now = performance.now();
      const p = local(e);
      if (lastTap && now - lastTap.t < 350 && Math.hypot(p[0] - lastTap.x, p[1] - lastTap.y) < 40) {
        lastTap = null;
        setView(doubleTap(view, p[0], p[1], w, h), true);
        return;
      }
      lastTap = { t: now, x: p[0], y: p[1] };
    }
    if (layerView !== view) { layerDirty = true; schedule(); }
  }

  function onWheel(e) {
    if (!base) return;
    e.preventDefault();
    const p = local(e);
    setView(zoomAt(view, e.deltaY < 0 ? 1.25 : 0.8, p[0], p[1], w, h));
    clearTimeout(crispTimer);
    crispTimer = setTimeout(() => { if (layerView !== view) { layerDirty = true; schedule(); } }, 150);
  }

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  const ro = new ResizeObserver(() => { size(); schedule(); });
  ro.observe(host);
  size();
  schedule();

  return {
    invalidate() { layerDirty = true; schedule(); },
    torch() { schedule(); },
    resetView() { setView({ ...FULL }, true); },
    get view() { return view; },
    get transform() { return T; },
    destroy() { ro.disconnect(); clearTimeout(crispTimer); if (frame) cancelAnimationFrame(frame); },
  };
}
