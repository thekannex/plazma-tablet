// Sayfaların paylaştığı parçalar: simgeler, durum metni, üst çubuk.
import { h } from './dom.js';

// Simgeler: satır içi SVG (resim dosyası yok, ağ isteği yok). 24×24 alan, renk currentColor.
const PATHS = {
  back: 'M15 4 7 12l8 8 2-2-6-6 6-6z',
  up: 'M12 5 20 17H4z',
  down: 'M12 19 4 7h16z',
  left: 'M5 12 17 4v16z',
  right: 'M19 12 7 20V4z',
  cross: 'M6 4 12 10 18 4 20 6 14 12 20 18 18 20 12 14 6 20 4 18 10 12 4 6z',
  pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
  play: 'M7 4 19 12 7 20z',
  home: 'M12 3 2 12h3v8h5v-5h4v5h5v-8h3z',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0h-2.5a1.5 1.5 0 0 0-3 0v4z',
  move: 'M12 2 16 6h-3v5h5V8l4 4-4 4v-3h-5v5h3l-4 4-4-4h3v-5H6v3l-4-4 4-4v3h5V6H8z',
  term: 'M3 5h18v14H3zM5 8l4 3-4 3 1 1 5-4-5-4zm6 7v2h6v-2z',
  layers: 'M12 3 22 8 12 13 2 8zM4 12l8 4 8-4 2 1-10 5-10-5zm0 4 8 4 8-4 2 1-10 5-10-5z',
  gear: 'M10 2h4l.6 3 2.2 1.3 2.9-1 2 3.4-2.3 2v2.6l2.3 2-2 3.4-2.9-1L14.6 19 14 22h-4l-.6-3-2.2-1.3-2.9 1-2-3.4 2.3-2v-2.6l-2.3-2 2-3.4 2.9 1L9.4 5zm2 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  refresh: 'M12 4a8 8 0 0 1 7.4 5H22l-3.5 5L15 9h2.2A6 6 0 1 0 18 14h2.1A8 8 0 1 1 12 4z',
};
const SVG_NS = 'http://www.w3.org/2000/svg';
const icon = (name) => () => {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ic');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', PATHS[name]);
  svg.append(p);
  return svg;
};

export const ICON = Object.fromEntries(Object.keys(PATHS).map((k) => [k, icon(k)]));

const STATE_TR = {
  Idle: 'HAZIR', Jog: 'JOG', Run: 'ÇALIŞIYOR', Hold: 'DURAKLATILDI', Alarm: 'ALARM',
  Home: 'SIFIRLANIYOR', Door: 'KAPI', Check: 'KONTROL', Sleep: 'UYKU',
};

export function stateLabel(session) {
  if (!session.connected) return session.connecting ? 'BAĞLANIYOR…' : 'BAĞLI DEĞİL';
  if (!session.live) return 'CEVAP YOK';
  const st = session.status?.state;
  if (st === 'Alarm' && session.alarmCode != null) return 'ALARM ' + session.alarmCode;
  return STATE_TR[st] ?? (st ? st.toUpperCase() : '…');
}

export function stateClass(session) {
  if (!session.live) return 'err';
  const st = session.status?.state;
  if (st === 'Alarm') return 'err';
  if (st === 'Idle' || st === 'Jog') return 'ok';
  return 'warn';
}

// Oturum sayfalarının üst çubuğu: geri, "MAKİNE – Sayfa" plakası, bağlantı etiketi, uyarı şeridi
export function sessionTopBar(app, page) {
  const s = app.session;
  const conn = h('span', { class: 'conn' }, h('i'), 'BAĞLANIYOR');
  const banner = h('div', { class: 'banner' });
  const el = [
    h('header', { class: 'bar' },
      h('button', { class: 'bbtn', 'aria-label': 'Makineler', onclick: () => { app.fb.press(); app.back(); } }, ICON.back()),
      h('div', { class: 'plate' }, h('span', {}, `${s.machine.name.toUpperCase()} – ${page}`)),
      conn),
    banner,
  ];
  function update() {
    const live = s.live;
    conn.className = 'conn' + (live ? '' : s.connected ? ' warn' : ' err');
    conn.lastChild.textContent = live ? 'ÇEVRİMİÇİ' : s.connected ? 'CEVAP YOK' : (s.connecting ? 'BAĞLANIYOR' : 'KOPUK');
    let msg = '';
    if (!s.connected) msg = s.error ? `${s.error} — yeniden bağlanıyor…` : 'Bağlanıyor…';
    else if (!live) msg = 'Makine cevap vermiyor';
    else if (s.status?.state === 'Alarm') msg = 'ALARM: önce "Kilit aç" ya da "Home"';
    banner.textContent = msg;
    banner.className = 'banner' + (msg ? ' show' : '');
  }
  return { el, update };
}

// Kayıt satırı: [12:34:56.789] ▸ metin
export function logLine(e) {
  const d = new Date(e.time);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const t = `[${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}]`;
  return h('div', {}, h('span', { class: 'tm' }, t + ' '), h('span', { class: 'k-' + e.kind }, '▸ ' + e.text));
}
