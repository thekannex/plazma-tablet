# Reçete tablosu (kısa tasarım)

**Amaç:** Makine başında sac kalınlığı değişince malzemeye bağlı kesim ayarlarını tek dokunuşla ve hatasız doldurmak.

**Kapsam:** Reçete yalnız malzemeye bağlı dört ayarı taşır: delme yüksekliği, delme süresi, kesim yüksekliği, kesim hızı. Ayrıca ad, amper (yalnız hatırlatma) ve not. Güvenli yükseklik, prob hızı, kafa ofseti makine ayarıdır, reçeteye girmez. Kerf dosyada çizime işlidir, tablette değişmez.

**Kullanıcı kararları (2026-12-18):** Reçeteler tabletten eklenir / düzeltilir / silinir. İlk kayıt "4 mm siyah sac (başlangıç)": 58 A, F2500, delme Z2 / 0,5 s, kesim Z1; eski prob ayarı (F300, ofset −2.3) notu ile.

**Davranış**
- Ayarlar sekmesinin üstünde: reçete seçimi, Uygula, Düzenle; seçili reçetenin amperi sarı hatırlatma olarak görünür.
- Uygula: neyin değişeceğini gösteren onay; onayda Ayarlar düzenlemeleri dolar (turuncu, "Dosyadaki haline dön" ile geri alınır).
  - Yükseklik ve süre: dosyadaki tüm değerler reçete değerine eşitlenir.
  - Kesim hızı: en yüksek değer reçete hızına, diğerleri aynı oranda (delik yavaşlaması korunur). Eski "%" oranı kaldırılır.
  - Dosyada bulunmayan ayar atlanır.
- Düzenle: listeden reçete seç ya da "Yeni reçete"; form: ad, amper, dört değer, not; silme onaylı.
- Doğrulama: ad boş olamaz; amper 10–200; hız ve yükseklikler > 0; delme süresi 0–10 s. Delme yüksekliği kesim yüksekliğinden düşükse uyarı (engel değil).
- Uygulanan reçete hatırlanır; kesim başlatma onayında "Güç kaynağı: 58 A" yazar. Dosya açılınca ya da "Dosyadaki haline dön" ile unutulur.

**Yaklaşım:** Yeni saf modül `www/js/ui/recipes.js` (doğrulama, düzenleme üretme, özet, arayüz); kayıt `store.js`'e `recipes()` / `saveRecipes()` (makrolar gibi ilk okumada hazır kayıt). Mevcut `setParamEdit` / `setFeedPercent` kullanılır. Diğer yol (reçeteyi G-code'a doğrudan yazmak) Ayarlar'ın geri alma ve kayıt mantığını atlayacağı için seçilmedi.
