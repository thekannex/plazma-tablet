# Plazma Tablet — Adet (tek çeşit dizilim) ve Sacın Konumu — Tasarım

Ana tasarım: `2026-12-17-plazma-tablet-design.md`. Bu belge ona iki özellik ekler.

## Amaç ve neden

Kullanıcı parçayı bilgisayarda (Plazma CONTROL CAM) tek parça olarak hazırlıyor; makine başında
"bundan şu kadar kes" demek istiyor. Ayrıca sac masaya hiçbir zaman tam düz konmuyor; bugün ya
sacı düzeltiyor ya da fire veriyor.

- **Adet:** açılan tek parçalık G-code tablette N kopya olarak sacın üzerine dizilir.
- **Sacın konumu:** torç sacın köşesine ve aynı kenardaki ikinci bir noktaya götürülür; tablet sacın
  açısını hesaplar ve kesilecek programı o açıyla döndürür.

## Hedefler

- Tek çeşit parça, adet girilir; aralık, kenar payı ve sac ölçüsü girilir (son değerler hatırlanır).
- Tablet sığan en çok adedi hesaplar; istenen adet sığmıyorsa açıkça söyler ve Başlat kilitli kalır.
- Parça 90° çevrilince daha çok sığıyorsa tablet bunu önerir (kullanıcı seçer).
- Çizimde sac çerçevesi, kopyalar ve kesim sırası görünür.
- Ayarlar sekmesindeki değişiklikler (yükseklik, hız, delme…) bütün kopyalara uygulanır.
- Sacın açısı iki noktayla ölçülür; program bu açıyla döndürülür. Açı ölçülmemişse 0 kabul edilir.
- Kesintiden sonra devam, defter, ön kontroller (sınır kontrolü dahil) kopyalanmış ve döndürülmüş iş
  üzerinde aynen çalışır.

## Hedef dışı

- Farklı parçaları karışık dizmek, biçime göre gerçek nesting, 90° dışı parça döndürme.
- Kerf, giriş-çıkış, kesim sırası optimizasyonu (CAM bilgisayarda kalır).
- Artık sac takibi (sonraya).

## Anti-hedefler (çalışsa bile başarısızlık sayılır)

- Bilgisayardaki ya da karttaki asıl dosyanın değişmesi.
- Kopyaların çakışması ya da sacın dışına taşması (sınır kontrolü bunu yakalamalı).
- Açı ölçümü yanlış yönde uygulanıp işin sacın dışına dönmesi: açı ekranda derece olarak ve çizimde
  döndürülmüş sac çerçevesiyle gösterilir; ±5°'ten büyük açı uyarı ister.

## Yaklaşımlar

1. **Tablet G-code'u kendisi dönüştürür (seçilen).** Parça programı her kopya için kaydırılır
   (ve gerekirse 90° döndürülür), hepsi sacın açısıyla döndürülür, tek bir iş dosyası olarak karta
   yüklenir. FluidNC'de koordinat döndürme (G68) yok; döndürmeyi tabletin yapması zorunlu.
2. Kopyaları ayrı ayrı çalıştırmak (her kopya için iş sıfırı kaydırıp aynı dosyayı tekrar koşmak):
   kesinti/devam ve sınır kontrolü kopyalar arasında bölünür, açı yine çözülmez. Elendi.
3. Bilgisayarda CAM'e adet eklemek: makine başında adet verme isteğini karşılamaz. Elendi.

## Kullanıcının verdiği kararlar

- Tek çeşit parça yeterli.
- Sacın konumu aynı adımda eklenecek.
- Bilgisayarda parça hazırlanır, makine başında adet verilir.
- Adet 2+ iken tablet saca kendisi yerleştirir (köşeden kenar payı kadar içeri); adet 1 iken dosyadaki yerinde kalır.

## Tasarım

### İşlem sırası (tek yerde, saf fonksiyonlar)

dosya metni → **ayar düzenlemeleri** (mevcut `applyParams`) → **dizilim** (kopyalar) →
**sac açısı** (döndürme) → karta yüklenecek iş metni. Ön kontroller, sınır kontrolü, süre tahmini,
çizim ve kesinti kaydı bu son metnin yorumu üzerinde çalışır (bugün `jobProgram` ne yapıyorsa).

### Dizilim

- Girdiler: adet N (1 = bugünkü davranış), parça arası boşluk (varsayılan 10 mm), kenar payı
  (varsayılan 10 mm), sac ölçüsü G × U (mm), sac köşesi (iş sıfırının olduğu köşe), parça
  yönü (0° ya da 90°).
- Sac köşesi varsayılanı dosyadaki `; PLAZMA-SIFIR-KOSE:` işaretinden (bugünkü `zeroCorner`), yoksa
  sol ön. Kopyalar bu köşeden sacın içine doğru dizilir.
- **İlk parçanın yeri (kullanıcı kararı):** adet 2 ve üstünde tablet saca kendisi yerleştirir: ilk
  kopyanın sınır kutusu sac köşesinden kenar payı kadar içeride başlar; dosyadaki konum kullanılmaz.
  **Adet 1'de dosya olduğu gibi kalır** (bugünkü davranış; kaydırma yok, yalnız sac açısı uygulanır,
  "saca sığıyor" denetimi yapılmaz, makine alanı denetimi yapılır).
- Yerleşim: parçanın sınır kutusu (kesim + delme noktaları) kullanılır. Kopyalar köşeden başlayarak
  X yönünde sıra, sonra Y yönünde yeni sıra. Kesim sırası zikzak (bir sıra ileri, sonraki geri).
- Sığan en çok adet her iki yön için hesaplanır; 90° daha çoksa öneri gösterilir.
- Dönüşüm: her kopyanın X/Y koordinatları kaydırılır; 90°'de (X,Y) ve yay merkezleri (I,J) döndürülür.
  Z, F, M, S, G4 vb. değişmez.
- Program yapısı: dosyanın baş kısmı (ilk kontürün hazırlığından önceki satırlar) bir kez, her kopyanın
  kontür bölümü sırayla, dosyanın son kısmı (son torç kapatmadan sonraki satırlar) bir kez.
  Kopyalar arası geçiş güvenli yükseklikten G0 ile (dosyadaki güvenli yükseklik; yoksa 10 mm).
- Dizilim kabul etmediği dosyalar: konumu bilinmeyen göreli (G91) XY hareketi içeren, ya da X/Y
  değeri olan `G10 L20` içeren dosyalar (bugünkü kurallarla zaten reddedilmeyen ama kaydırılınca
  bozulacak olanlar). Bu dosyalarda adet 1'de kilitlenir ve nedeni yazılır. Kontür başındaki
  `G10 L20 P1 Z0` (prob) serbest.
- Ayarlar her dosya için hatırlanır (bugünkü ayar düzenlemeleri gibi, dosya adı + içerik özetiyle);
  sac ölçüsü, boşluk ve kenar payı genel (son girilen) değerdir.

### Sacın konumu

- Sıfır sekmesinde "Sacın konumu" bölümü:
  1. Torcu sacın köşesine götürün → **"Köşe burası"**: bu nokta iş sıfırı olur (bugünkü
     "X-Y burası sıfır" gibi, onaylı).
  2. Torcu aynı köşeden sacın X kenarı boyunca uzağa (en az 300 mm) götürün → **"Kenar noktası"**.
  3. Tablet iki noktanın makine koordinatlarından açıyı hesaplar, derece olarak gösterir.
- Açı, köşe seçimine göre işaretlenir (kenar köşeden +X mi −X mi yönünde gidiyor).
- Döndürme iş sıfırı (köşe) etrafında yapılır. Uygulandığı her yerde açı ekranda görünür;
  "Açıyı sıfırla" ile kaldırılır.
- Açı, ölçüldüğü andaki iş sıfırına bağlıdır: iş sıfırı sonradan değişirse (kartın bildirdiği WCO
  farklıysa) açı geçersiz sayılır ve yeniden ölçmesi istenir. Açı uygulama yeniden açılınca korunur
  ama yalnızca WCO aynıysa geçerli.
- Kenar noktası köşeye 300 mm'den yakınsa ölçüm kabul edilmez (açı hatası büyür).
- |açı| > 5° ise onay istenir ("Sac çok eğik görünüyor").

### Ekran

- Sekmeler: Dosyalar · Ayarlar · **Adet** · Sıfır · Kesim · Defter (altı sekme 853 px genişliğe sığmalı;
  yazı ≥ 15 px kuralı korunur).
- Adet sekmesi: adet (büyük +/− tuşları ve sayı), boşluk, kenar payı, sac ölçüsü, yön (0°/90°),
  "en çok X tane sığar" satırı, açı bilgisi (Sıfır sekmesinde ölçülen). Değişince çizim hemen
  güncellenir.
- Çizim: sac çerçevesi (açıyla döndürülmüş), kopyalar, kopya sırası numarası.
- Kesim sekmesi ve Başlat onayı: "uc-sekil.nc × 12 · sac açısı 0,8°" gibi özet; ön kontrollere
  "Kopyalar saca sığıyor" maddesi eklenir.
- Defter: adet ve açı kaydedilir.

### Kesintiden sonra devam

Değişmez: kayıt, karta yüklenen (dönüştürülmüş) iş metni üzerindendir. Devam penceresi kopyaları ayrı
kontürler olarak görür; yarım kalan kopyanın yarım kontüründen sürer.

## Kısıtlar

- Ana tasarımın bütün kuralları (Türkçe arayüz, okunurluk, DUR her zaman, firmware'e dokunmama).
- Ekran: Lenovo TB-8505FS, uygulama alanı 853 × 533 CSS px.
- Sayısal doğruluk: dönüşümlerde koordinatlar 4 ondalıkla yazılır; dönüştürülmüş yayın başlangıç-bitiş
  yarıçap farkı yorumlayıcının yay kontrolünden geçmeli.

## Benim kararlarım (kurucu kontrolünden; kullanıcı okurken denetleyebilir)

- **Eksen yönleri:** iş koordinatı makine koordinatıyla aynı yönde (G10 L20 yalnız kaydırır).
  Sac köşesinden içeri yön köşe koduna göre: sol (x min) → +X, sağ (x max) → −X, ön (y min) → +Y,
  arka (y max) → −Y. Kopyalar bu yönlerde dizilir.
- **Açının işareti:** "kenar" her zaman köşeden sacın içine doğru giden X kenarıdır. Beklenen yön
  (+X ya da −X) ile ölçülen yön (köşe → kenar noktası, makine koordinatında) arasındaki işaretli açı
  kullanılır; program iş sıfırı etrafında bu açıyla döndürülür. Testler dört köşe için yazılır.
- **Sığma denetimi** döndürülmemiş dizilim ile döndürülmemiş sac arasında yapılır (ikisi birlikte döner).
  Makine alanı (sınır) denetimi ise döndürülmüş son iş üzerinde, bugünkü gibi.
- **Yay doğruluğu:** döndürme yarıçapı korur; koordinatlar 4 ondalıkla yazılır. Yorumlayıcının yay
  denetimi dönüştürülmüş metinde geçmezse dizilim reddedilir (gevşetilmez) ve nedeni yazılır.
- **Baş / kopya / son bölümleri:** baş = ilk kontürün hazırlığından (`prepStart`) önceki satırlar;
  kopya = ilk kontürün hazırlığından son kontürün torç kapatma satırına (ve ona bağlı satırlara)
  kadar; son = sonrası (park, M30 vb.). Baş ve son kopyalanmaz; son kısımdaki XY hareketleri yalnız
  sac açısıyla döndürülür (G0 X0 Y0 gibi park yine sıfıra gider).
- **Prob:** her kopyanın her kontürü dosyada ne yazıyorsa onu yapar (prob dahil); tablet ekleme yapmaz.
- **Güvenli yükseklik:** Ayarlar sekmesinin bulduğu güvenli yükseklik değerlerinin en büyüğü (bugünkü
  "Çevresini dolaş" ile aynı kural), yoksa 10 mm. Kopyalar arası geçiş: `G0 Z<güvenli>` sonra `G0 X Y`.
- **Büyüklük sınırı:** dönüştürülmüş iş 2 MB'ı geçerse dizilim reddedilir (karta yükleme ve kesim
  kaydı için). Kesinti kaydı bugünkü gibi karta yüklenen metne bağlıdır; sonradan adet ya da açı
  değişse de devam penceresi kayıttaki işi kullanır.
- **Açının geçerliliği:** açı, ölçüldüğü andaki iş sıfırının X/Y'sine bağlıdır (0,05 mm tolerans).
  "Köşe burası" açıyı da yeniden ölçtürür; "X-Y burası sıfır" ile iş sıfırı değişirse açı geçersiz
  olur, ekranda "Sacın açısı yeniden ölçülmeli" yazar ve açı 0 kabul edilmez: ölçün ya da
  "Açısız devam"ı seçin.
- **Ölçüm sınırı:** kenar noktası köşeye 300 mm'den yakınsa reddedilir; üst sınır yok.

## Kurucuya bırakılanlar

- Modül sınırları (dizilim ve döndürme ayrı saf modüller olarak önerilir), sayı biçimi ayrıntıları,
  Adet sekmesinin tam yerleşimi (853 × 533'te kaydırmadan sığması şartıyla).
