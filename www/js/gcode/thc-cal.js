// THC kalibrasyonu: reçeteden test yolu (düz çizgi / kare) üretir, kesim kaydından Z oynamasını özetler.
// Ark voltajını tablet okuyamaz; onu THC Nano kendi KALİBRE MODU'nda ölçer. Tablet yolu hazırlar,
// Nano'da okunan voltajı reçeteye yazar ve THC açıkken kesilen doğrulama yolunda Z'nin ne kadar oynadığını gösterir.
// Saf modül (Node'da test edilir). Yol sıfır köşesinden kesim alanına (X−, Y+) gider: sıfır köşesi sağ ön (fr).

export const CAL_FILE = 'thc-kalibre.gcode';
export const CAL_SHAPES = { line: 'Düz çizgi', square: 'Kare' };
export const CAL_LENGTH = { line: { def: 200, min: 50, max: 1000 }, square: { def: 50, min: 20, max: 300 } };
export const CAL_MARGIN = 5;      // sac kenarından içeri (mm)
export const CAL_SAFE_Z = 10;
export const CAL_PROBE_FEED = 60; // ölçülmüş değerler: prob F60, yüzer kafa boşluğu 2,0 mm
export const CAL_HEAD_OFFSET = 2;
export const VOLT_MIN = 30;       // THC Nano'nun hedef voltaj aralığı
export const VOLT_MAX = 170;

const n4 = (v) => (Math.round(v * 1e4) / 1e4).toFixed(4);
const n = (v) => String(Math.round(v * 1e3) / 1e3);

// Uzunluk metni → sayı; aralık dışı ya da geçersizse null
export function parseCalLength(shape, text) {
  const lim = CAL_LENGTH[shape];
  const s = String(text ?? '').trim().replace(',', '.');
  if (!lim || !/^\d+(\.\d+)?$/.test(s)) return null;
  const v = Number(s);
  return v >= lim.min && v <= lim.max ? v : null;
}

// Nano'da okunan voltaj: boş → undefined (yazılmadı), geçersiz → null
export function parseVolts(text) {
  const s = String(text ?? '').trim().replace(',', '.');
  if (!s) return undefined;
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const v = Number(s);
  return v >= VOLT_MIN && v <= VOLT_MAX ? v : null;
}

// Yolun köşe noktaları (iş koordinatı); ilki delme noktası
export function calPoints(shape, length) {
  const m = CAL_MARGIN;
  if (shape === 'square') return [[-m, m], [-m - length, m], [-m - length, m + length], [-m, m + length], [-m, m]];
  return [[-m, m], [-m - length, m]];
}

// Plasma Kontrol çıktısıyla aynı biçim: Ayarlar sekmesi değerleri tanır, kuru kesim ve ön kontroller çalışır
export function calText({ recipe, shape = 'line', length }) {
  if (!CAL_SHAPES[shape]) throw new Error('Bilinmeyen yol şekli');
  const pts = calPoints(shape, length);
  const [sx, sy] = pts[0];
  const f = n(recipe.cutFeed);
  const cz = n4(recipe.cutZ);
  const out = [
    '; PLAZMA-SIFIR-KOSE: fr (sag on)',
    `; THC KALIBRASYON: ${shape === 'square' ? 'kare' : 'duz cizgi'} ${n(length)} mm`,
    'G21 ; mm-mode',
    'G54; Work Coordinates',
    'G90; Absolute Positioning',
    '',
    `G0 Z${n(CAL_SAFE_Z)}; move to z-safe height`,
    `G0 X${n4(sx)} Y${n4(sy)}`,
    'G91; Relative',
    `G38.2 Z-50 F${n(CAL_PROBE_FEED)}; Touch off Probe`,
    'G90; Absolute',
    `G10 L20 P1 Z-${n(CAL_HEAD_OFFSET)}; Set Z Zero - switch offset`,
    '',
    `G0 Z${n(recipe.pierceZ)}; Move to Pierce Height`,
    'M3S1000; Tool On',
    `G4 P${n(recipe.pierceDelay)}; Pierce Delay`,
    ...pts.slice(1).map(([x, y]) => `G1 F${f} X${n4(x)} Y${n4(y)} Z${cz} S1000`),
    'M3 S0; Tool Off',
    '; retracting back to z-safe',
    `G0 Z${n(CAL_SAFE_Z)}`,
    '',
  ];
  return out.join('\n');
}

// Kesim kaydındaki örneklerden ([t, durum, x, y, z, sd]) kesim sırasındaki Z özeti.
// Yalnız XY'de ilerlenen ve delme noktasından en az `lead` mm uzaktaki Run örnekleri sayılır
// (prob, delme inişi, THC'nin devreye girişi ve son geri çekilme dışarıda kalır).
// Dönüş: { n, min, max, range, mean } ya da null (yeterli örnek yok)
export function zSwing(samples, { start, lead = 10, minStep = 0.2 } = {}) {
  const zs = [];
  let prev = null;
  for (const s of samples ?? []) {
    if (!Array.isArray(s) || ![s[2], s[3], s[4]].every(Number.isFinite)) continue;
    const moved = prev ? Math.hypot(s[2] - prev[2], s[3] - prev[3]) : 0;
    const far = Math.hypot(s[2] - start[0], s[3] - start[1]) >= lead;
    if (s[1] === 'Run' && moved >= minStep && far) zs.push(s[4]);
    prev = s;
  }
  if (zs.length < 3) return null;
  const min = Math.min(...zs);
  const max = Math.max(...zs);
  const r3 = (v) => Math.round(v * 1e3) / 1e3;
  return { n: zs.length, min, max, range: r3(max - min), mean: r3(zs.reduce((a, b) => a + b, 0) / zs.length) };
}

// Özet metni: kullanıcıya gösterilir
export function swingText(sw, cutZ) {
  if (!sw) return 'Z kaydı yetersiz (yol çok kısa ya da bağlantı koptu): Z oynaması hesaplanamadı.';
  const f = (v) => String(Math.round(v * 100) / 100).replace('.', ',');
  const head = `Kesim boyunca Z: en düşük ${f(sw.min)}, en yüksek ${f(sw.max)} mm (oynama ${f(sw.range)} mm, ortalama ${f(sw.mean)}; yazılan kesim yüksekliği ${f(cutZ)}).`;
  if (sw.range < 0.05) return `${head}\nZ sabit kaldı: THC kapalıydı (KALİBRE MODU) ya da hiç düzeltme yapmadı.`;
  const d = sw.mean - cutZ;
  if (Math.abs(d) <= 0.3) return `${head}\nTHC yüksekliği yazılan değerin çevresinde tuttu: hedef voltaj uygun görünüyor.`;
  return `${head}\nTHC torcu ortalamada ${f(Math.abs(d))} mm ${d > 0 ? 'yukarı çekti: hedef voltaj yüksek' : 'aşağı indirdi: hedef voltaj düşük'} olabilir (sac düz değilse bu normaldir).`;
}
