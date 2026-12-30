// Parmakla sürüklenen geniş kaydırma çubuğu (▲▼ yerine tek sürgü). Android'in kendi çubuğu
// tutulamadığı için: Sıfır sekmesinde jog tuşlarına değmeden aşağıdaki bölümlere inmek için.
import { h } from './dom.js';

const MIN_THUMB = 60; // px: parmakla tutulabilsin

// Sayfa sığıyorsa null
export function thumbGeom({ viewH, contentH, scrollTop, trackH }) {
  const max = contentH - viewH;
  if (max <= 0 || trackH <= 0) return null;
  const height = Math.min(trackH, Math.max(MIN_THUMB, Math.round((trackH * viewH) / contentH)));
  const top = Math.round((trackH - height) * Math.min(1, Math.max(0, scrollTop / max)));
  return { height, top };
}

export function scrollForThumb({ viewH, contentH, trackH, top }) {
  const g = thumbGeom({ viewH, contentH, trackH, scrollTop: 0 });
  if (!g || trackH === g.height) return 0;
  return Math.round((contentH - viewH) * Math.min(1, Math.max(0, top / (trackH - g.height))));
}

export function createScrollbar(body) {
  const thumb = h('div', { class: 'sb-thumb' });
  const el = h('div', { class: 'sbar', 'aria-label': 'Sayfayı kaydır', hidden: true }, thumb);
  let pointer = null;
  let grab = 0; // parmağın tutamak içindeki yeri

  const size = () => ({ viewH: body.clientHeight, contentH: body.scrollHeight, trackH: el.clientHeight });

  function update() {
    const g = thumbGeom({ ...size(), scrollTop: body.scrollTop });
    thumb.hidden = !g;
    if (!g) return;
    thumb.style.height = g.height + 'px';
    thumb.style.transform = `translateY(${g.top}px)`;
  }

  const drag = (e) => {
    body.scrollTop = scrollForThumb({ ...size(), top: e.clientY - el.getBoundingClientRect().top - el.clientTop - grab });
    update();
  };
  el.addEventListener('pointerdown', (e) => {
    const g = thumbGeom({ ...size(), scrollTop: body.scrollTop });
    if (pointer !== null || !g) return;
    pointer = e.pointerId;
    const y = e.clientY - el.getBoundingClientRect().top - el.clientTop;
    // tutamaktan tutulduysa olduğu yerden; yola dokunulduysa tutamak parmağın altına gelir
    grab = y >= g.top && y <= g.top + g.height ? y - g.top : g.height / 2;
    try { el.setPointerCapture?.(e.pointerId); } catch { /* yok */ }
    drag(e);
  });
  el.addEventListener('pointermove', (e) => { if (e.pointerId === pointer) drag(e); });
  const end = (e) => { if (e.pointerId === pointer) pointer = null; };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
  el.addEventListener('contextmenu', (e) => e.preventDefault());

  body.addEventListener('scroll', update, { passive: true });
  new ResizeObserver(update).observe(body);
  // içerik sonradan uzayıp kısalabilir (makrolar, uyarı satırları)
  new MutationObserver(update).observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });

  return { el, update, show(on) { el.hidden = !on; if (on) update(); } };
}
