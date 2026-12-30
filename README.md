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

## Kart sürümü (tarayıcıdan, kurulumsuz)

Aynı program FluidNC kartının iç hafızasına yüklenip tarayıcıdan açılabilir: `http://<kartın adresi>/`.

1. `npm run kart` → `release/kart/index.html.gz`
2. Kartın şimdiki arayüzünü yedekleyin: tarayıcıda `http://<kart>/index.html.gz` adresini açıp inen dosyayı saklayın.
3. `http://<kart>/?forcefallback=yes` adresini açın (FluidNC'nin yalın dosya sayfası). Yer açmak için eski
   `index.html.gz` dosyasını silin, yenisini yükleyin. **`config.yaml` dosyasına dokunmayın.**
4. `http://<kart>/` adresini açın; Dosyalar sekmesinin altında "Kart sürümü v…" yazar.

Geri dönmek için aynı sayfadan yedeği geri yükleyin. FluidNC 4.x gerekir (3.x denenmedi).

Tablet uygulamasından farkları: USB, makine arama, batarya göstergesi, ekranı açık tutma ve uygulama içi güncelleme yoktur;
kayıtlar (defter, ayarlar, kalınan yer) açıldığı cihazın tarayıcısında ve o adres altında durur.
FluidNC hareket sırasında arayüzü göndermez; yerine Pause / Stop tuşları olan kendi İngilizce sayfası çıkar (4.1.1'de görüldü, tuşları denenmedi).
Wi-Fi koparsa hiçbir ekran tuşu çalışmaz: **kablolu acil stop şarttır.**

Deneme: `node tools/fake-network.mjs --ip 127.0.0.1 --port 5196 --page release/kart/index.html.gz`
