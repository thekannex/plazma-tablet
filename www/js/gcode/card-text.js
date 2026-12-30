// Karta gidecek metinden yorumlar atılır: ';' sonrası ve '( ... )'. Satır sayısı değişmez (boşalan satır boş kalır).
// Neden: makinedeki FluidNC v4.0.3 yorum satırını G-code sanıp işi durdurdu (19 Aralık, kare.gcode satır 23:
// "; Plazma rampali giris, dik inis yerine: G1 F300 Z1.5000" → "Bad GCode: erine: G1 F300 Z1.5000", ALARM:17).
// Kartın yorumu neden yanlış okuduğu bilinmiyor; karta hiç yorum gitmezse bu hata oluşamaz.
export function cardText(text) {
  if (text == null) return text;
  return String(text).split(/\r?\n/).map((l) => {
    let out = '';
    let depth = 0;
    for (const ch of l) {
      if (ch === '(') depth++;
      else if (ch === ')') { if (depth > 0) depth--; } // tek kalan ')' de atılır
      else if (depth === 0) {
        if (ch === ';') break;
        out += ch;
      }
    }
    return out.replace(/\s+/g, ' ').trim();
  }).join('\n');
}
