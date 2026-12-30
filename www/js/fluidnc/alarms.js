// FluidNC alarm kodları: Türkçe adı, nedeni ve ne yapılacağı.
// Kodlar FluidNC v4.1.1 kaynağındaki ExecAlarm sırasındadır (Protocol.cpp).
// reset: kart bu alarmda "Reset to continue" der; Kilit aç ($X) ve Home yok sayılır,
// önce yumuşak sıfırlama (0x18) gerekir.
const A = (title, why, fix, opts = {}) => ({ title, why, fix, reset: false, pins: false, ...opts });

export const ALARMS = {
  1: A('Limit anahtarına çarpıldı',
    'Hareket sürerken bir limit anahtarı basıldı ya da kablosu koptu. Konum kayboldu.',
    'Önce Sıfırla, sonra Home yapın. Torç anahtarın üstündeyse elle uzaklaştırın.', { reset: true, pins: true }),
  2: A('Makine alanının dışına çıkılacaktı',
    'Verilen hareket makine alanını aşıyor; makine hareketi kesti.',
    'Önce Sıfırla. Sonra iş sıfırını ve parçanın yerini kontrol edin.', { reset: true }),
  3: A('Hareket sürerken sıfırlandı',
    'Makine hareket ederken durduruldu ya da kart sıfırlandı. Konum kaymış olabilir.',
    'Home yapın, sonra devam edin.'),
  4: A('Prob daha başlamadan basılı',
    'Torç zaten saca değiyor, prob anahtarı takılı kalmış ya da kablosu kopmuş.',
    'Kilidi açıp torcu yukarı alın. Prob hâlâ basılı görünüyorsa anahtarı ve kablosunu kontrol edin.', { pins: true }),
  5: A('Prob sacı bulamadı',
    'Torç aşağı indi ama prob anahtarı hiç basılmadı.',
    'Torcun altında sac var mı, torç çok mu yukarıda, prob kablosu takılı mı bakın.'),
  6: A('Home yarıda kesildi',
    'Home sürerken kart sıfırlandı (DUR ya da sıfırlama).',
    'Yeniden Home yapın.'),
  7: A('Home sırasında kapı açıldı',
    'Home sürerken güvenlik kapısı girişi açıldı.',
    'Kapıyı kapatıp yeniden Home yapın.'),
  8: A('Limit anahtarı bırakmadı',
    'Home anahtarı buldu, geri çekildi ama anahtar hâlâ basılı. Sıkışmış ya da geri çekilme kısa olabilir.',
    'Anahtarı elle basıp bırakın, kablosuna bakın, sonra yeniden Home yapın.', { pins: true }),
  9: A('Home limit anahtarını bulamadı',
    'Eksen yolun sonuna gitti ama anahtar basılmadı. Eksen takılmış, motor dönmüyor ya da anahtar çalışmıyor olabilir.',
    'Eksenin rahat hareket ettiğine ve anahtara bakın, sonra yeniden Home yapın.'),
  10: A('Torç çıkışı cevap vermedi',
    'Kart torç (spindle) çıkışını denetleyemedi.',
    'Torç rölesi bağlantısını ve kart ayarını kontrol edin.'),
  11: A('Açılışta bir giriş basılı',
    'Kart açılırken bir denetim girişi (acil stop, kapı gibi) basılıydı.',
    'Basılı kalan düğmeyi bırakın, sonra kilidi açın.', { pins: true }),
  12: A('Home başlarken limit anahtarı basılı',
    'Torç bir limitin üstünde duruyor, anahtar sıkışmış ya da kablosu kopmuş. Kart hangi yöne gideceğini bilemediği için Home yapmadı.',
    'Kilidi açıp torcu limitten uzaklaştırın, sonra yeniden Home yapın. Uzaktayken de basılıysa kabloya bakın.', { pins: true }),
  13: A('Acil durdurma',
    'Kart hareketi hemen kesti (acil stop ya da hata girişi). Konum kayboldu.',
    'Nedenini giderin, Sıfırla, sonra Home yapın.', { reset: true }),
  14: A('Home yapılmadı',
    'Kart yeni açıldı ya da konumunu kaybetti; torcun nerede olduğunu bilmiyor.',
    'Home yapın.'),
  15: A('Kart yeni açıldı',
    'Kart açılışta kilitli başlar.',
    'Home yapın.'),
  16: A('Ek kart sıfırlandı',
    'Karta bağlı giriş/çıkış genişletme kartı sıfırlandı.',
    'Makinenin kartını kapatıp açın, sonra Home yapın.'),
  17: A('Kesim dosyasında hata',
    'Kart, dosyadaki bir satırı anlayamadı ve işi durdurdu.',
    'Dosyayı CAM programından yeniden çıkarın; sonra kilidi açıp Home yapın.'),
  18: A('Hareket sırasında prob basıldı',
    'Torç hareket ederken saca ya da bir parçaya çarptı.',
    'Torcu yukarı alıp çarptığı yeri kontrol edin, sonra Home yapın.', { pins: true }),
};

const UNKNOWN = A('Makine kilitli',
  'Alarm, tablet bağlanmadan önce verilmiş; nedeni okunamadı. Kart yeni açıldıysa bu normaldir.',
  'Home yapın. Olmazsa Sıfırla.');

export function alarmInfo(code) {
  if (code == null) return { code: null, ...UNKNOWN };
  const a = ALARMS[code];
  if (a) return { code, ...a };
  return { code, ...UNKNOWN, title: 'Bilinmeyen alarm', why: 'Kart bu programın tanımadığı bir alarm kodu verdi.' };
}

// Kısa tek satır: "ALARM 12: Home başlarken limit anahtarı basılı"
export function alarmLine(code) {
  const i = alarmInfo(code);
  return (i.code == null ? 'ALARM: ' : `ALARM ${i.code}: `) + i.title;
}

// Durum raporundaki 'Pn:PXYZ' → "X, Y, Z, prob"
export function pressedPins(pins) {
  const s = String(pins ?? '');
  const out = ['X', 'Y', 'Z'].filter((a) => s.includes(a));
  if (s.includes('P')) out.push('prob');
  return out.join(', ');
}
