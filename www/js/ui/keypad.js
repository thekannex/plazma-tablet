// Tablet klavyesi yerine program içi giriş.
// Sayı alanları: ekranın bir yanında küçük tuş takımı (sistem klavyesi hiç açılmaz; alan ve DUR görünür kalır).
// Yazı alanları: ekranın üstünde tek büyük kutu; sistem klavyesi altta açılır, yazılanı kapatmaz.
// Alan salt okunur olur; her tuşta alana 'input', Tamam'da 'change' olayı gönderilir (alanın kendi
// doğrulaması ve canlı önizlemesi aynen çalışır). Saf kısımlar (padStart, padKey) Node'da test edilir.
import { h } from './dom.js';

const MAX_LEN = 9;
const MAX_IP = 15; // 192.168.100.100

// Açılışta gösterilecek durum: ilk tuş değeri tümden değiştirir (fresh)
export function padStart(value, opts = {}) {
  if (opts.ip) return { text: String(value ?? '').trim(), fresh: true };
  return { text: String(value ?? '').trim().replace('.', ','), fresh: true };
}

// key: '0'..'9' | ',' | '.' | 'back' | 'clear' | 'sign'. opts: { decimal, negative, ip }
export function padKey(state, key, opts = {}) {
  let { text, fresh } = state;
  if (key === 'clear') return { text: '', fresh: false };
  if (key === 'back') return { text: text.slice(0, -1), fresh: false };
  if (key === 'sign') {
    if (!opts.negative) return { text, fresh };
    return { text: text.startsWith('-') ? text.slice(1) : '-' + text, fresh: false };
  }
  if (opts.ip) { // ağ adresi: rakam ve nokta olduğu gibi eklenir
    const out = (fresh ? '' : text) + key;
    return /^[\d.]$/.test(key) && out.length <= MAX_IP ? { text: out, fresh: false } : { text, fresh };
  }
  if (fresh) text = '';
  fresh = false;
  const neg = text.startsWith('-') ? '-' : '';
  let body = text.slice(neg.length);
  if (key === ',') {
    if (!opts.decimal || body.includes(',')) return { text, fresh };
    body = (body || '0') + ',';
  } else if (/^\d$/.test(key)) {
    body = body === '0' ? key : body + key;
  } else return { text, fresh };
  const out = neg + body;
  return { text: out.length > MAX_LEN ? text : out, fresh };
}

// --- arayüz ---

let current = null; // açık panelin kapatıcısı

export function closeKeypad() { current?.(false); }

const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));

// DUR şeridinin üstünde kalan alan (panel şeridi örtmez)
function stripHeight() {
  return document.getElementById('strip')?.offsetHeight ?? 0;
}

function shell(el, side) {
  const bottom = stripHeight();
  const catcher = h('div', { class: 'kp-catch' });
  catcher.style.bottom = bottom + 'px';
  const panel = h('div', { class: 'kp ' + side });
  panel.style.bottom = (bottom + 6) + 'px';
  document.body.append(catcher, panel);
  el.classList.add('editing');
  return { catcher, panel };
}

function opposite(el) {
  const r = el.getBoundingClientRect();
  return r.left + r.width / 2 > window.innerWidth / 2 ? 'left' : 'right';
}

// opts: { label, decimal = true, negative = false }
export function openNumpad(el, opts = {}) {
  closeKeypad();
  const o = { decimal: opts.decimal !== false, negative: !!opts.negative, ip: !!opts.ip };
  const original = el.value;
  let st = padStart(original, o);
  const { catcher, panel } = shell(el, opposite(el));
  const shown = h('div', { class: 'kp-val' });

  const show = () => {
    shown.textContent = st.text || ' ';
    shown.classList.toggle('fresh', st.fresh);
    shown.classList.toggle('bad', el.classList.contains('bad'));
  };
  const press = (k) => {
    if (!el.isConnected || el.disabled) { close(false); return; }
    navigator.vibrate?.(8);
    st = padKey(st, k, o);
    el.value = st.text;
    fire(el, 'input');
    show();
  };
  function close(ok) {
    if (current !== close) return;
    current = null;
    catcher.remove(); panel.remove(); el.classList.remove('editing');
    if (!el.isConnected) return;
    if (!ok) { el.value = original; fire(el, 'input'); }
    fire(el, 'change');
  }
  current = close;

  const key = (k, label = k, cls = '') => h('button', {
    type: 'button', class: 'kp-k ' + cls, onclick: () => press(k), 'aria-label': label,
  }, label);
  catcher.addEventListener('click', () => close(true));
  panel.append(
    h('div', { class: 'kp-lbl' }, opts.label ?? ''),
    shown,
    h('div', { class: 'kp-grid' },
      key('7'), key('8'), key('9'), key('back', '⌫', 'fn'),
      key('4'), key('5'), key('6'), key('clear', 'Sil', 'fn'),
      key('1'), key('2'), key('3'), o.negative ? key('sign', '±', 'fn') : h('span'),
      key('0', '0', 'wide'), o.ip ? key('.') : o.decimal ? key(',') : h('span'),
      h('button', { type: 'button', class: 'btn kp-no', onclick: () => close(false) }, 'Vazgeç'),
      h('button', { type: 'button', class: 'btn primary kp-ok', onclick: () => close(true) }, 'Tamam')),
  );
  show();
}

// Yazı: üstte tek kutu, sistem klavyesi altta
export function openTextEdit(el, opts = {}) {
  closeKeypad();
  const bottom = stripHeight();
  const catcher = h('div', { class: 'kp-catch dim' });
  catcher.style.bottom = bottom + 'px';
  // multiline: G-code gibi çok satırlı yazı; Enter yeni satır açar, kayıt Tamam ile
  const input = opts.multiline
    ? h('textarea', { class: 'kt-in multi', rows: 4, spellcheck: 'false', autocapitalize: 'characters', autocomplete: 'off' })
    : h('input', { class: 'kt-in', type: 'text', autocomplete: 'off', spellcheck: 'false' });
  input.value = el.value;
  const panel = h('div', { class: 'kt' });
  function close(ok) {
    if (current !== close) return;
    current = null;
    input.blur();
    catcher.remove(); panel.remove(); el.classList.remove('editing');
    if (!ok || !el.isConnected) return;
    el.value = input.value;
    fire(el, 'input');
    fire(el, 'change');
  }
  current = close;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !opts.multiline) { e.preventDefault(); close(true); } });
  catcher.addEventListener('click', () => close(false));
  panel.append(
    h('div', { class: 'kp-lbl' }, opts.label ?? ''),
    h('div', { class: 'kt-row' }, input,
      h('button', { type: 'button', class: 'btn', onclick: () => close(false) }, 'Vazgeç'),
      h('button', { type: 'button', class: 'btn primary', onclick: () => close(true) }, 'Tamam')),
  );
  el.classList.add('editing');
  document.body.append(catcher, panel);
  input.focus();
  try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* yok say */ }
}

// Alanı salt okunur yapar ve dokununca uygun girişi açar.
// opts: { kind: 'number' | 'text', label, decimal, negative }
export function attachKeypad(el, opts = {}) {
  el.readOnly = true;
  el.setAttribute('inputmode', 'none');
  el.classList.add('kp-field');
  el.addEventListener('click', () => {
    if (el.disabled) return;
    if (opts.kind === 'text') openTextEdit(el, opts); else openNumpad(el, opts);
  });
  return el;
}
