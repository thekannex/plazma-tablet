# Plazma Tablet

FluidNC plazma kesim kartına **USB** ile bağlanan Android tablet programı (Lenovo M8 için).
Gönderilen G-code'un kesim ayarlarını (yükseklik, hız, vb.) makine başında tabletten değiştirir,
yeni sıfır noktası belirler, SD karttan keser; kesim boyunca konumu kaydeder ve elektrik kesintisi
ya da Duraklat sonrası kaldığı yerden devam eder. Kerf değiştirilmez, Wi-Fi kullanılmaz.

## Kurulum

1. Tabletin USB-C girişine, veri destekli (yalnız şarj değil) bir OTG kablo ile kartın USB girişini bağlayın.
2. APK'yı tablete kurun, ilk açılışta USB izni isteğini onaylayın.

**USB kablo uyarısı:** Yalnız şarj kabloları veri taşımaz; bağlantı kurulmuyorsa kabloyu değiştirin.
Kesim sırasında kabloyu çıkarmayın; takılırsa program çalışan işe yeniden bağlanır.

## Geliştirme

- `npm install`, `npm test` (Node `node --test`)
- `npm run serve` ile `www/` klasörü tarayıcıda denenir.
- Capacitor 6, JDK 17; Android derlemesi ayrı görevdir.
