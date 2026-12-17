// Kuru kesim: torç açılmadan, güvenli yükseklikte, kesim yolunu dosyadaki hızlarla gezen G-code.
// Karta gidecek iş metninden (ayarlar + adet + sac açısı uygulanmış) üretilir; metin -> metin, DOM'suz.
//  - Torç (M3/M4/M5, S), delme beklemesi (G4), prob (G38.x) ve Z sıfırı (G10 L20 Z) satırları çıkar.
//  - Bütün hareketler G90 mutlak yazılır, Z sözcüğü yazılmaz: Z en baştaki güvenli yükseklikte kalır.
//  - Kesim hareketleri (G1/G2/G3) o satırdaki gerçek hızla (modal F dahil) yazılır; yaylar I/J ile aynı kalır.
import { formatNumber as f } from './params.js';

const WCS = [54, 55, 56, 57, 58, 59];

export function dryRunText(text, program, safeZ) {
  if (!Number.isFinite(safeZ)) throw new Error('Geçersiz güvenli yükseklik');
  const out = ['G21 G90 ; KURU KESIM: torc kapali, Z sabit', `G0 Z${f(safeZ)}`];
  for (const line of program.lines) {
    const get = (L) => line.words.find((w) => w.letter === L)?.value;
    const gs = line.words.filter((w) => w.letter === 'G').map((w) => w.value);
    const xyWord = get('X') !== undefined || get('Y') !== undefined;
    const n = line.index + 1;

    for (const g of gs) if (WCS.includes(g)) out.push('G' + g);
    if (gs.includes(10) && xyWord) {
      throw new Error(`Satır ${n}: XY sıfırını değiştiren G10 L20 var; kuru kesim yapılamaz`);
    }
    const probe = gs.some((g) => g >= 38.2 && g <= 38.5);
    if (!(line.motion || probe) || !xyWord) continue; // yalnız Z, torç, bekleme, ayar satırları düşer

    const [x, y] = line.to;
    if (x === null || y === null) throw new Error(`Satır ${n}: konumu bilinmeyen hareket; kuru kesim yapılamaz`);
    if (probe || line.motion === 'G0') { out.push(`G0 X${f(x)} Y${f(y)}`); continue; }
    let s = `${line.motion} X${f(x)} Y${f(y)}`;
    if (line.arc) s += ` I${f(get('I') ?? 0)} J${f(get('J') ?? 0)}`;
    if (Number.isFinite(line.feed)) s += ` F${f(line.feed)}`;
    out.push(s);
  }
  out.push(`G0 Z${f(safeZ)}`);
  return out.join('\n') + '\n';
}
