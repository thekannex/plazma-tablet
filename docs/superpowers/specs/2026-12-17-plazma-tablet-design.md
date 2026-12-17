# Plazma Tablet (Android, Lenovo M8) — Tasarım

Tarih: 2026-12-17 · Klasör: `D:\robotik\CNC\plazma-tablet` (yeni, El Terminali'nden ayrı)

## Amaç ve neden

Kullanıcı plazma kesimi bugün bilgisayardaki Plasma Kontrol'den, FluidNC'ye ağ
üzerinden satır satır göndererek yapıyor. İki sorunu var:

1. **Kesinti olunca nerede kalındığı belli değil.** Ağ bağlantısı ya da elektrik
   gittiğinde kesim yarım kalıyor ve hangi adımda kaldığı tam bilinemiyor.
   Kaldığı yerden güvenle devam edebilmek istiyor.
2. **Deneme kesimleri yavaş.** Kesim yüksekliği, hız, delme ayarları gibi bir
   değeri her değiştirmek için bilgisayarda yeniden G-code üretip göndermek
   gerekiyor. Bunu makinenin başında, tabletten anında değiştirip yeni bir sıfır
   noktası belirleyip hemen kesmek istiyor.

Çözüm: Lenovo M8 tablet USB kabloyla FluidNC kartına bağlanır. Kullanıcı
G-code'u tablete gönderir, tablette değerleri değiştirir, sıfırı belirler ve
kesimi başlatır. Kesim makinenin SD kartından yürür, tablet her an konumu
kaydeder.

Başarı: Kullanıcı bilgisayara dönmeden aynı dosyayla art arda farklı ayarlarla
deneme keser. Elektrik giderse geri geldiğinde tablet "şu parçada, şu noktada
kaldı" der ve kesim oradan sürer.

## Hedefler

- USB ile FluidNC'ye bağlanmak (ESP32 kartın USB-seri çipi üzerinden).
- Tablete gönderilen G-code dosyasını açmak (tablet depolaması ya da
  WhatsApp/Drive "Birlikte aç / Paylaş").
- Kesim yolunu çizmek: boşta hareketler soluk, kesimler parlak, torcun o anki
  yeri işaretli, delme noktaları belli.
- Dosyadaki değiştirilebilir değerleri bulup tablette değiştirmek
  (ayrıntı aşağıda): kafa ofseti, prob hızı, delme yüksekliği, delme süresi,
  kesim yüksekliği, kesim hızı, güvenli yükseklik.
- Sıfır noktası: jog ile gidip X/Y sıfırlamak. Jog, makrolar ve DUR El
  Terminali'ndeki gibi.
- Kesimden önce sınır kontrolü: iş, mevcut sıfıra göre makinenin hareket
  alanından taşıyor mu? İsteğe bağlı "çevresini dolaş" (torç kapalı, güvenli
  yükseklikte iş sınırını gezer).
- Kesimi SD karttan çalıştırmak, kesim sürerken ilerleme, kalan süre,
  Duraklat / Devam / DUR ve canlı hız ayarı (%10 adımlarla).
- Kesim boyunca konum kaydı ve kesintiden sonra devam (ayrıntı aşağıda).
- İnternetsiz çalışmak, Türkçe arayüz, tek APK ile kurulum, GitHub'dan kendini
  güncelleme (El Terminali'ndeki gibi).

## Hedef olmayanlar

- **Kerf değiştirmek.** Kerf torç yolunun şeklini değiştirir; tablette yeniden
  hesaplanmaz. Kerf bilgisayarda, CAM'de ayarlanır.
- DXF açmak, çizim yapmak, nesting.
- Tablette deneme parçası üretmek (şimdilik; ileride eklenebilir).
- Wi-Fi ile bağlanmak (şimdilik yalnız USB; bağlantı katmanı ileride Wi-Fi
  eklenebilecek şekilde ayrı tutulur).
- Amper ayarı: güç kaynağındaki düğmeyle yapılır, tablet yalnızca not olarak
  kaydeder.
- FluidNC'nin config.yaml'ına ya da firmware'ine dokunmak.
- El Terminali'ni değiştirmek.

## Olmaması gerekenler (çalışsa bile başarısızlık sayılır)

- Tabletin düzenlediği değerin dosyada yanlış satıra yazılması ya da
  kullanıcının görmediği bir değerin değişmesi.
- Devam dosyasının yanlış noktadan başlaması (örneğin torç kapalıyken kesildi
  sanılması ya da sıfırın kaymış olması fark edilmeden kesime girilmesi).
- Kesim sürerken tabletin yanlışlıkla hareket komutu göndermesi.
- Tabletin bağlı olduğu makineyi yanlış bilmesi: bağlantı durumu her an
  görünmeli.

## Kısıtlar

- Tablet: Lenovo Tab M8, Android. Geniş, yatay ekran düzeni.
- Makine: FluidNC, ESP32 DevKitC-32D, SD kart tanımlı (VSPI, cs gpio.5),
  soft_limits açık, must_home açık. Hareket alanı config'e göre X 1540,
  Y 2000, Z 200 mm (kullanıcı 1750×3150 demişti; uygulama değerleri karttan
  okur, sabit yazmaz).
- Makine tarafında hiçbir ayar değiştirilmez. Yalnız standart komutlar
  kullanılır: `?`, `$SD/Run`, `$SD/List`, gerçek zamanlı karakterler
  (`!`, `~`, 0x18, 0x85, hız ayarı 0x90–0x94), `$J=`, `G10 L20`, `$H`, `$X`.
- G-code'lar iki biçimde geliyor (bkz. Ekler): Plasma Kontrol çıktısı
  (`G10 L20 P1 Z-2.3`, `M3S1000`, `G4 P1.5`, yorum `;`) ve elle yazılmış
  dosyalar (`G10 L20 Z-1.3`, `( ... )` yorumu, delmeden sonra ayrı
  `G1 Z1.5 F500` satırı). Tanıma yorumlara değil komutların sırasına dayanır.
- Bilgisayarda Java 17, Android SDK, Capacitor 6 araç zinciri hazır
  (El Terminali'nden). Capacitor 7 JDK 21 istediği için kullanılmaz.
- Kullanıcı tercihleri: Türkçe; commit ve yayın yalnızca istenince; commit
  mesajında Claude atfı yok.

### Donanım koşulları (kullanıcı makinede kontrol edecek)

- **USB güç hattı karta elektrik vermemeli.** ESP32 kart USB'den de beslenirse
  elektrik gittiğinde motorlar durur ama kart açık kalır, kesimi sürdürdüğünü
  sanıp yanlış konum bildirir ve kayıt bozulur. Yalnız veri taşıyan USB kablosu
  ya da güç hattı kesik bir ara aparat gerekir. Böylece elektrik gidince kart da
  kapanır ve tablet USB'nin koptuğunu hemen görür.
- Tablet USB'ye bağlıyken şarj olmaz. Uzun kesimlerde batarya yeterli olmalı.
  Uygulama batarya düşükse kesime başlamadan uyarır.
- Plazma paraziti USB'yi koparabilir: kısa, ferritli, ekranlı kablo. Kopsa
  bile SD'den yürüyen kesim durmaz.

## Yaklaşımlar

1. **Ayrı Android uygulaması, El Terminali'nin kodundan kopyalanarak —
   SEÇİLEN.** Kullanıcı El Terminali'ni her gün kullanıyor ve sorunsuz
   çalışıyor; USB ve iş çalıştırma eklemek onun bağlantı katmanını
   değiştirirdi. Ayrı uygulama bu riski sıfırlar. Bedeli: ortak parçalarda
   (jog, makro, DUR) yapılan bir düzeltme iki yerde yapılır.
2. El Terminali'ne tablet düzeni ve USB eklemek: tek uygulama, tek güncelleme,
   ama çalışan uygulamaya dokunur. Kullanıcı reddetti.
3. Hazır bir Android GRBL uygulaması: hızlı, ama Türkçe değil, plazma
   parametre düzenleme ve devam etme yok. Hedefleri karşılamıyor.

Kesimin nasıl yürüyeceği için:

- **SD karttan çalıştırma — SEÇİLEN.** Tablet düzenlenmiş dosyayı SD'ye yazar,
  `$SD/Run` ile başlatır. USB koparsa kesim sürer. Bedeli: kesim sürerken USB
  koparsa tablet DUR gönderemez; makinedeki acil stop esastır.
- Tabletten satır satır gönderme: tablet hangi satırın gittiğini birebir bilir,
  ama USB koptuğunda makine son satırlarda torç açık şekilde durabilir. Plazmada
  daha tehlikeli.

## Kullanıcının kararlaştırdıkları

- Hedef makine plazma. Tablet USB ile FluidNC'ye bağlanır.
- G-code bilgisayarda üretilir ve tablete gönderilir.
- Tablette değişenler: sıfır noktası, kesim yüksekliği, hız ve kalite ile
  ilgili diğer değerler. Kerf değişmez.
- Ayrı uygulama; El Terminali'ne dokunulmaz.
- Kesinti sonrası kaldığı yerden devam etmek ana hedef.

## Benim kararlarım (kullanıcı düzeltebilir)

### Ekranlar (yatay)

```
┌──────────────────────────────────────────┬──────────────────────┐
│  Kesim yolu çizimi                        │ [Ayarlar][Sıfır][Kes] │
│   - - - boşta hareket (soluk)             │                      │
│   ━━━ kesim (parlak)   ✕ delme noktası     │  (seçili sekme)      │
│   ● torcun yeri                           │                      │
│  sınır kutusu + makine alanı              │                      │
├──────────────────────────────────────────┴──────────────────────┤
│ USB: bağlı · Idle · X 12.3 Y 45.6 Z 10.0      dosya.nc     [ DUR ] │
└─────────────────────────────────────────────────────────────────┘
```

- **Açılış:** USB'ye bağlı kart otomatik bulunur; Android'in USB izni bir kez
  sorulur. Bağlı değilse "Kabloyu takın" yazar.
- **Dosyalar:** son açılan dosyalar listesi + "Dosya aç". Uygulama Android'in
  "Paylaş / Birlikte aç" menüsünde görünür.
- **Ayarlar sekmesi:** dosyada bulunan değerler (aşağıda). Değişen değer
  vurgulanır, "Dosyadaki haline dön" düğmesi.
- **Sıfır sekmesi:** konum, jog (adım 0.1/1/10/100, basılı tutunca sürekli),
  "X-Y burası sıfır", Home, Kilit aç, makrolar, "Çevresini dolaş".
- **Kes sekmesi:** ön kontrol listesi (homing yapılmış mı, alarm yok mu, sınır
  içinde mi, batarya), Başlat. Kesim sürerken ilerleme, kalan süre, canlı hız
  (−10 / 100% / +10), Duraklat, Devam.
- DUR her ekranda, El Terminali'ndeki gibi (`!` yalnız hareketteyken, 0x85 her
  zaman; uzun basış 0x18).

### Değiştirilebilir değerler

Tablet dosyayı okurken her kontürün başındaki diziyi tanır:

`G0 Z<güvenli>` → `G0 X Y` → (`G91`) `G38.2 Z<…> F<prob hızı>` (`G90`) →
`G10 L20 [P1] Z<kafa ofseti>` → `G0 Z<delme yüksekliği>` → `M3 S…` →
`G4 P<delme süresi>` → ilk kesim hareketlerinde `Z<kesim yüksekliği>` ve
`F<kesim hızı>`.

- Her değer türü için dosyadaki **farklı değerler ayrı satır** olarak listelenir
  ve kaç yerde geçtiği yazılır. Örneğin üç farklı hızla yapılmış delik testi
  "F1500 ×1, F1250 ×1, F1000 ×1" görünür, her biri ayrı değiştirilebilir.
  Tek değer varsa tek satır.
- Hız ayrıca "tüm kesim hızları %…" olarak oranla da değişebilir.
- Kesim yüksekliği kesim hareketlerinin Z'sinde tek tek değişir, giriş
  hareketindeki alçalma (`Z3.8 → 1.5`) da hedef değeri alır.
- Dizi tanınamayan kontürler "tanınmadı, değiştirilmeyecek" diye işaretlenir.
  Hiçbiri tanınmazsa dosya yalnız çalıştırılabilir.
- Değişiklik dosyanın kopyasına yapılır, asıl dosya bozulmaz. Değiştirilen her
  satır kayıtta tutulur ve kullanıcı farkı görebilir.

### Sınır kontrolü

Tablet karttan hareket alanını (`max_travel_mm`, homing yönü/`mpos_mm`) ve
güncel iş sıfırı ofsetini okur, dosyanın kapladığı alanı (yaylar dahil) makine
koordinatına çevirir. Taşıyorsa Başlat kilitlenir ve taşan kenar çizimde
kırmızı gösterilir.

### Kesimi başlatma

1. Ön kontroller geçer.
2. Düzenlenmiş dosya SD'ye `/tablet/is.nc` adıyla yazılır (USB üzerinden,
   FluidNC'nin seri dosya alma özelliğiyle). Yazılan dosya geri okunup boyutu
   ve sağlama toplamı karşılaştırılır.
3. `$SD/Run=/tablet/is.nc`.
4. Kesim sürerken tablet 100 ms'de bir `?` sorar ve her yanıtı
   (zaman, durum, makine konumu, iş konumu, SD yüzdesi, hız ayarı) tabletin
   kalıcı belleğine yazar. Kayıt her kesim için ayrı dosyadır.

### Kesintiden sonra devam

- **Kesintiyi anlama:** USB koptu, kart yeniden başladı (karşılama mesajı
  geldi), ALARM geldi ya da kullanıcı DUR'a bastı. Kesim tamamlanmadan bunlardan
  biri olduysa iş "yarım" sayılır.
- **Nerede kalındı:** tablet dosyayı satır satır çalıştırır gibi hesaplar
  (her satırın başlangıç/bitiş noktası, torç açık mı). Son kayıtlı konum, torcun
  açık olduğu kesim hareketlerinden hangisinin üzerindeyse orası kalınan yerdir.
  SD yüzdesi yalnız kaba aralık için kullanılır (kart dosyayı yürütmeden önce
  okuduğu için ileride olur). Kayıt aralığı 100 ms, F2500'de en çok ≈4 mm
  belirsizlik; devam noktası bu kadar geriden seçilir.
- **Ekranda:** kalınan yer çizimde işaretlenir: "3. kontür, %62". İki seçenek:
  - *Kontürün başından:* o kontürün prob + delme dizisinden itibaren.
  - *Kaldığı noktadan:* güvenli yüksekliğe çık, kalınan noktaya git, prob, delme,
    kontürün kalanını kes. (Yay ortadan bölünürse yeni merkez değerleri
    hesaplanır.) Parçada küçük bir delme izi kalır.
- **Yeniden başlatma:** elektrik kesintisinden sonra makine konumu kaybolur;
  tablet önce Home'u ister. İş sıfırı kartta saklandığı için Home'dan sonra yerine
  gelir; tablet kayıttaki ofsetle karşılaştırır, farklıysa durur ve sorar.
- Devam dosyası: dosyanın başındaki ayar satırları (G21, G90, G54, G94 ve o
  noktadaki etkin değerler) + seçilen noktadan sonrası. SD'ye ayrı adla yazılıp
  aynı yolla çalışır. Çizimde önizlenir, kullanıcı onaylamadan başlamaz.

### Kesim defteri

Her kesimde tarih, dosya, değiştirilen değerler, sıfır noktası, süre ve sonuç
(tamam / yarım) kaydedilir. Kullanıcı amper ve kısa not ekleyebilir. "Bu
ayarlarla tekrar kes" tek dokunuşla aynı değerleri yükler.

### Teknik

- Capacitor 6 + düz ES modülleri (`www/`), El Terminali'nin yapısı. Oradan
  kopyalanacaklar: durum satırı ayrıştırma (`fluidnc/parse.js`), jog ve basılı
  tutma güvenliği, makrolar, DUR, ses/titreşim, kendini güncelleme.
- Bağlantı katmanı tek bir arayüz arkasında (satır gönder, gerçek zamanlı byte
  gönder, satır al, koptu olayı); ilk uygulaması USB seri.
- USB için yerli eklenti: `usb-serial-for-android` kütüphanesi (CP210x ve CH34x
  çiplerini destekler), 115200 baud.
- G-code okuma, değer bulma/değiştirme, hesaplama ve devam dosyası üretimi saf
  JS modülleri; bilgisayarda birim testiyle sınanır.
- Paket adı `com.thekannex.plazmatablet`, GitHub deposu `thekannex/plazma-tablet`,
  ekran yatay kilitli.

### Duraklat (kullanıcının kararı)

Duraklat kesimi tamamen durdurur ve torcu söndürür. Devam'a basınca prob
yapılır ve kesim kaldığı noktadan sürer.

Nasıl (benim kararım): önce `!` (yavaşlayarak dur, konum korunur), durum
`Hold:0` (tam durdu) olunca 0x18 yumuşak sıfırlama: SD işi biter, torç
kapanır. Makine dururken sıfırlandığı için konum kaybolmaz, Home gerekmez.
Torç yalnız yavaşlama süresince (F2500'de ≈0,1 s) açık kalır. Duran nokta
kesin bilindiği için Devam, "kaldığı noktadan" devam akışını bu noktayla
çalıştırır (güvenli yükseklik → prob → delme → kontürün kalanı). Önizleme ve
onay aynı.

### Kontrol okumasından sonra verdiğim kararlar

- **Diğer cihazlar:** Tablet kesim yaparken bilgisayar ya da El Terminali Wi-Fi
  ile bağlı kalabilir ama komut göndermemelidir. Tablet kendi başlatmadığı bir
  hareket ya da iş görürse ekranda "Başka cihazdan komut geldi" uyarısı verir ve
  o kesimi yarım sayar. Tabletin dışında başlatılan işler için devam desteği yok.
- **THC Nano:** Nano FluidNC'nin uart1'ine bağlı. Kendi alarm durumunda
  (`enterAlarm`) karta yumuşak sıfırlama (0x18) gönderir. Bu hem hareketi hem
  torcu durdurur. Tablet bunu kart sıfırlaması olarak görür, kesimi yarım sayar,
  sebebi "Kart sıfırlandı (THC ya da başka kanal)" diye yazar ve devam akışına
  girer. Kesim yüksekliği değeri THC kapalıyken gerçek yüksekliktir. THC açıkken
  yalnız başlangıç yüksekliğidir; tablette bu not olarak yazılır.
- **Sıfır köşesi:** Plasma Kontrol dosyalarındaki `; PLAZMA-SIFIR-KOSE:` satırı
  okunur. Sıfır sekmesinde "Torcu sacın sağ ön köşesine götürün" gibi yazılır ve
  çizimde o köşe işaretlenir. Satır yoksa dosyanın kapladığı alana göre sıfırın
  hangi köşede kaldığı gösterilir. Dosya kaydırılmaz.
- **USB açılırken kart sıfırlanmamalı:** Port DTR/RTS kapalı açılır. Yapımın ilk
  adımında, kart SD'den iş yürütürken tableti çıkarıp takarak işin
  kesilmediği doğrulanır.
- **Devam kesinliği:** Kayıt aralığı 100 ms hedeflenir. Kesim anındaki son
  kayıtlar arasında 300 ms'den büyük boşluk varsa "kaldığı noktadan" seçeneği
  kapatılır, yalnız "kontürün başından" sunulur.

## Kurucuya bırakılanlar

- Çizim kütüphanesi (düz canvas yeterli), renkler, yazı tipi (El Terminali'nin
  görsel dili temel alınabilir).
- Kayıt dosyalarının biçimi ve saklama süresi.
- Kalan süre tahmini yöntemi.

## Doğrulanması gerekenler (yapım başında, kartta)

- FluidNC sürümünün USB üzerinden SD'ye dosya yazmayı desteklediği ve hangi
  komutla (Fluidterm'in kullandığı XModem aktarımı). Desteklemiyorsa yedek yol:
  SD'ye satır satır yazan bir FluidNC komutu yoksa dosya Wi-Fi üzerinden HTTP ile
  yüklenir (yalnız yükleme için).
- SD'den çalışırken durum raporunda `SD:` yüzdesinin geldiği.
- Kartın USB çipi (CP2102 / CH9102 / CH340).
- **Kart tabletten elektrik alıyor mu?** (Kullanıcı deneyecek: makine
  kapalıyken USB takılınca kartın ışığı yanıyor mu.) Yanmıyorsa elektrik
  kesintisi USB kopması olarak görülür, tasarım olduğu gibi. Yanıyorsa sırayla
  denenir: güç hattı kesik kablo/aparat (kart yine de bağlanıyor mu?); olmazsa
  karşı tarafı makinenin 5 V'undan beslenen USB yalıtıcı. Bu karar yapımın ilk
  adımında, kodu etkilemeden verilir; o zamana kadar elektrik kesintisi ancak
  kart yeniden başlayınca anlaşılır.
- Gerçek zamanlı hız ayarı karakterlerinin USB'den çalıştığı.

## Test

- Birim testleri: değer tanıma ve değiştirme (iki örnek dosya biçimiyle),
  sınır hesabı (yaylar dahil), kalınan yeri bulma, devam dosyası üretimi.
- Bilgisayarda sahte FluidNC (seri yerine bellek içi) ile uçtan uca akış.
- Tablette gerçek kartla: motorlar ve plazma kapalıyken bağlantı, SD'ye yazma,
  çalıştırma, USB'yi çekme, kartın elektriğini kesme. Torç yakarak deneme
  kullanıcıyla birlikte, en son.

## Ekler: örnek dosyalar

- Plasma Kontrol çıktısı: `D:\robotik\CNC\cnc_control\delik-testi-7.5mm-4mm.gcode`
- Elle yazılmış: `D:\robotik\CNC\plazma_thc_firmware\uc_sekil_kesim.nc`
- Makine ayarı: `D:\robotik\CNC\plazma_thc_firmware\config.yaml`
- El Terminali: `D:\robotik\CNC\el-terminali` (tasarımı
  `docs/superpowers/specs/2026-11-29-el-terminali-design.md`)
