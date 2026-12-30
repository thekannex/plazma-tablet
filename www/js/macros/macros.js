// Makro metnini satırlara ayırır: ';' sonrası ve '( ... )' yorumları atılır.
import { alarmLine } from '../fluidnc/alarms.js';
function stripComments(line) {
  return line.replace(/\([^)]*\)/g, '').replace(/;.*$/, '');
}

export function parseMacroLines(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((l) => stripComments(l).trim())
    .filter(Boolean);
}

// Torç / iş mili açan komut (M3, M03, M4, S1000M3...) varsa çalıştırmadan önce onay istenir.
export function needsConfirm(text) {
  // G-code'da sözcük içinde boşluk serbesttir ('M 3'), önce boşluklar atılır
  // 'M3 S0' torcu kapatır (kesim dosyalarındaki "Tool Off"): satırdaki tek S değeri 0 ise açma sayılmaz
  return parseMacroLines(text).some((l) => {
    const u = l.toUpperCase().replace(/\s+/g, '');
    if (/^\$[A-Z]+\/RUN=/.test(u)) return true; // karttaki dosyayı çalıştırır: içinde torç açan satır olabilir
    if (!/(^|[^A-Z])M0*[34](?!\d)/.test(u)) return false;
    const s = u.match(/S[\d.]+/g) ?? [];
    return !(s.length === 1 && Number(s[0].slice(1)) === 0);
  });
}

// Satırları sırayla gönderir; her satırdan sonra 'ok' bekler.
export class MacroRunner {
  constructor({ sendLine }) {
    this.sendLine = sendLine;
    this.running = false;
    this._waiter = null;
  }

  async run(lines) {
    if (this.running) return { ok: false, error: 'Başka bir makro çalışıyor' };
    this.running = true;
    try {
      for (const line of lines) {
        const reply = new Promise((resolve) => { this._waiter = resolve; });
        this.sendLine(line);
        const r = await reply;
        if (r.type === 'cancel') return { ok: false, error: 'İptal edildi' };
        if (r.type === 'error') return { ok: false, error: 'Hata ' + r.code, line };
        if (r.type === 'alarm') return { ok: false, error: alarmLine(r.code), line };
      }
      return { ok: true };
    } finally {
      this._waiter = null;
      this.running = false;
    }
  }

  onLine(c) {
    if (!this._waiter) return;
    if (c.type === 'ok' || c.type === 'error' || c.type === 'alarm') {
      const w = this._waiter;
      this._waiter = null;
      w(c);
    }
  }

  cancel() {
    if (!this._waiter) return;
    const w = this._waiter;
    this._waiter = null;
    w({ type: 'cancel' });
  }
}

// --- makro düzenleme kuralları ---
export const MAX_MACRO_NAME = 24;
export const MAX_MACRO_LINES = 50;
const MAX_LINE = 80;

// Geçerliyse null, değilse kullanıcıya gösterilecek metin.
// Gerçek zamanlı komut karakterleri (?, !, ~, 0x18 ve 0x80 üstü) satıra yazılırsa kart onları anında
// uygular (durum sorgusu, duraklatma, sıfırlama); makroda yasak.
export function validateMacro(m) {
  const name = String(m?.name ?? '').trim();
  if (!name || name.length > MAX_MACRO_NAME) return `Ad boş olamaz, en çok ${MAX_MACRO_NAME} karakter`;
  const lines = parseMacroLines(m?.gcode);
  if (!lines.length) return 'G-code boş: en az bir komut satırı yazın';
  if (lines.length > MAX_MACRO_LINES) return `En çok ${MAX_MACRO_LINES} satır olabilir`;
  for (const l of lines) {
    if (l.length > MAX_LINE) return `Satır en çok ${MAX_LINE} karakter olabilir: ${l.slice(0, 20)}…`;
    // eslint-disable-next-line no-control-regex
    if (/[?!~\x18\x80-￿]/.test(l)) return `Satırda izin verilmeyen karakter var: ${l}`;
  }
  return null;
}

export function upsertMacro(list, m) {
  return list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : [...list, m];
}

export function removeMacro(list, id) {
  return list.filter((x) => x.id !== id);
}
