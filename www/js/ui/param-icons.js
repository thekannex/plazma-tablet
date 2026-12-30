// Ayarlar sekmesindeki her kesim ayarının küçük resmi: torç, sac ve ayarın neyi değiştirdiği.
// Satır içi SVG metni (resim dosyası yok, ağ isteği yok); yazı yok. 64×48 alan.
// Renkler: torç gri, meme bakır, sac mavi-gri, ölçü oku sarı, ark mavi, kıvılcım turuncu.

const C = {
  body: '#c9d3dc', nozzle: '#d9893f', sheet: '#7d93ab', arrow: '#f4c531', arc: '#6dd8ff', spark: '#ff8a3d', line: '#0b1418',
};
const SHEET_Y = 38;

// Torç: meme ucu (32, tip)
function torch(tip) {
  const t = tip;
  return `<path d="M32 ${t - 22}V${t - 17}" stroke="${C.body}" stroke-width="3"/>`
    + `<rect x="26.5" y="${t - 17}" width="11" height="10" rx="2" fill="${C.body}" stroke="${C.line}" stroke-width="1.5"/>`
    + `<path d="M27 ${t - 7}H37L34.5 ${t}H29.5Z" fill="${C.nozzle}" stroke="${C.line}" stroke-width="1.5"/>`;
}
const sheet = () => `<rect x="3" y="${SHEET_Y}" width="58" height="7" rx="1" fill="${C.sheet}" stroke="${C.line}" stroke-width="1.5"/>`;

// Dikey ölçü oku (iki uçlu): x, y1 → y2
function gauge(x, y1, y2) {
  const k = Math.min(5, (y2 - y1) / 2.5); // kısa okta uçlar küçülür
  return `<path d="M${x} ${y1 + 1}V${y2 - 1}" stroke="${C.arrow}" stroke-width="2.5"/>`
    + `<path d="M${x - 4} ${y1 + k}L${x} ${y1}L${x + 4} ${y1 + k}Z M${x - 4} ${y2 - k}L${x} ${y2}L${x + 4} ${y2 - k}Z" fill="${C.arrow}"/>`
    + `<path d="M${x - 6} ${y1}H${x + 6}" stroke="${C.arrow}" stroke-width="1.5" stroke-dasharray="2 2"/>`;
}
// Tek yönlü ok
function arrow(x1, y1, x2, y2, color = C.arrow) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const p = (d, s) => [x2 - 6 * Math.cos(a) + s * 4 * Math.sin(a), y2 - 6 * Math.sin(a) - s * 4 * Math.cos(a)].map((v) => v.toFixed(1)).join(' ');
  return `<path d="M${x1} ${y1}L${(x2 - 4 * Math.cos(a)).toFixed(1)} ${(y2 - 4 * Math.sin(a)).toFixed(1)}" stroke="${color}" stroke-width="2.5"/>`
    + `<path d="M${x2} ${y2}L${p(0, 1)}L${p(0, -1)}Z" fill="${color}"/>`;
}
// Ark: memeden saca (through: sacın altına kadar)
function arc(tip, through = false) {
  const end = through ? SHEET_Y + 9 : SHEET_Y;
  return `<path d="M32 ${tip}L30.5 ${(tip + end) / 2}L33.5 ${(tip + end) / 2 + 2}L32 ${end}" stroke="${C.arc}" stroke-width="2.5" fill="none" stroke-linejoin="round"/>`;
}
const sparks = (tip) => [[22, SHEET_Y - 6], [18, SHEET_Y - 12], [42, SHEET_Y - 7], [46, SHEET_Y - 13], [25, SHEET_Y - 15]]
  .map(([x, y]) => `<circle cx="${x}" cy="${Math.min(y, SHEET_Y - 3)}" r="1.8" fill="${C.spark}"/>`).join('')
  + `<path d="M29 ${SHEET_Y - 1}L21 ${tip + 4}M35 ${SHEET_Y - 1}L43 ${tip + 4}" stroke="${C.spark}" stroke-width="1.5" stroke-dasharray="2 3"/>`;

const svg = (body) => `<svg viewBox="0 0 64 48" xmlns="http://www.w3.org/2000/svg" fill="none" stroke-linecap="round">${body}</svg>`;

export const PARAM_ICONS = {
  // Güvenli yükseklik: torç sacın çok üstünde, aradaki boşluk ölçülü
  safeZ: svg(sheet() + torch(23) + gauge(48, 23, SHEET_Y) + arrow(14, 32, 14, 6)),
  // Prob hızı: torç saca doğru iniyor, değdiği yerde temas
  probeFeed: svg(sheet() + torch(SHEET_Y) + arrow(14, 8, 14, 30)
    + `<path d="M24 ${SHEET_Y - 2}L20 ${SHEET_Y - 6}M40 ${SHEET_Y - 2}L44 ${SHEET_Y - 6}" stroke="${C.arrow}" stroke-width="2"/>`
    + `<circle cx="32" cy="${SHEET_Y}" r="2.5" fill="${C.arrow}"/>`),
  // Kafa ofseti: sacta duran torcun üstündeki yaylı kafa ve anahtarın kayma payı
  headOffset: svg(sheet() + torch(SHEET_Y)
    + `<path d="M32 2V4L27 6.5L37 9.5L27 12.5L32 15" stroke="${C.spark}" stroke-width="2" stroke-linejoin="round"/>`
    + `<path d="M22 2H42" stroke="${C.body}" stroke-width="3"/>` + gauge(48, 4, 15)),
  // Delme yüksekliği: ark açılırken torç yukarıda, kıvılcımlar sıçrıyor
  pierceZ: svg(sheet() + sparks(22) + torch(22) + arc(22) + gauge(54, 22, SHEET_Y)),
  // Delme süresi: delme yüksekliğinde bekleyen torç ve kronometre
  pierceDelay: svg(sheet() + sparks(22) + torch(22) + arc(22)
    + `<circle cx="51" cy="15" r="10" fill="#0d1c20" stroke="${C.arrow}" stroke-width="2.5"/>`
    + `<path d="M51 3V5M48 3H54M51 15V9M51 15L56 17" stroke="${C.arrow}" stroke-width="2.5"/>`),
  // Kesim yüksekliği: torç saca yakın, ark sacı delip geçiyor
  cutZ: svg(sheet() + torch(28) + arc(28, true) + gauge(48, 28, SHEET_Y)),
  // Kesim hızı: ark sacı keserken torç yana ilerliyor
  cutFeed: svg(sheet() + `<path d="M5 ${SHEET_Y + 3.5}H32" stroke="${C.line}" stroke-width="3"/>`
    + torch(28) + arc(28, true) + arrow(40, 16, 60, 16)
    + `<path d="M8 12H20M4 18H18M8 24H20" stroke="${C.body}" stroke-width="2"/>`),
};

// Ayarın resim öğesi (span içinde svg) ya da null
export function paramIcon(kind) {
  const s = PARAM_ICONS[kind];
  if (!s) return null;
  const el = document.createElement('span');
  el.className = 'picon';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = s; // sabit metin, kullanıcı verisi yok
  return el;
}
