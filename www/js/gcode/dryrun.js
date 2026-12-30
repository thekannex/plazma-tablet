// Kuru kesim: karta gidecek iş metni (ayarlar + adet + sac açısı uygulanmış) OLDUĞU GİBİ çalışır;
// yalnız torcu açan komutlar çıkar. Prob, Z sıfırı, delme / kesim yüksekliği, giriş yolu (lead-in),
// beklemeler ve hızlar dosyadakiyle aynıdır. Metin -> metin, DOM'suz.
//  - M3 / M4 sözcükleri ve S değerleri satırdan silinir (satırın geri kalanı kalır); M5 kalır.
//  - Başa 'M3 S0' (torç kapalı) eklenir. Sonuçta torcu açan komut kalırsa hata verilir.
import { needsConfirm } from '../macros/macros.js';

const TORCH_ON = /M\s*0*[34](?![\d.])/gi;
const S_WORD = /S\s*[\d.]+/gi;

export function dryRunText(text) {
  const out = ['M3 S0 ; KURU KESIM: torc kapali, gerisi dosyadaki gibi'];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const semi = raw.indexOf(';');
    const code = (semi < 0 ? raw : raw.slice(0, semi)).replace(/\([^)]*\)/g, '');
    const comment = semi < 0 ? '' : raw.slice(semi);
    if (!TORCH_ON.test(code) && !S_WORD.test(code)) { TORCH_ON.lastIndex = 0; S_WORD.lastIndex = 0; out.push(raw); continue; }
    TORCH_ON.lastIndex = 0; S_WORD.lastIndex = 0;
    const rest = code.replace(TORCH_ON, '').replace(S_WORD, '').replace(/\s+/g, ' ').trim();
    // torç satırı tümüyle boşaldıysa yorum olarak kalır (satır sayısı değişmez: kayıt / kontür eşlemesi bozulmaz)
    out.push(rest ? (comment ? `${rest} ${comment}` : rest) : `; (kuru kesim: torc komutu cikarildi) ${comment.replace(/^;\s*/, '')}`.trimEnd());
  }
  const res = out.join('\n').replace(/\n*$/, '\n');
  if (needsConfirm(res)) throw new Error('Kuru kesim hazırlanamadı: dosyada çıkarılamayan torç komutu var');
  return res;
}
