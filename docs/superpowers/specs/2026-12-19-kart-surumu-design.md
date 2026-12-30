# Kart sürümü (kısa tasarım, kullanıcı onayı 2026-12-19)

**Amaç:** Plazma Tablet arayüzü FluidNC kartının içinden, kurulum yapmadan tarayıcıda açılsın. Tablet uygulaması ana kumanda kalır; kart sürümü yedektir.

**Yollar:** (1) Aynı koddan tek dosya derlemek: seçildi, iki program bakımı gerekmez. (2) FigUI'ye eklenti: plazma özellikleri yeniden yazılır. (3) Plasma Kontrol'ün tamamı: yaklaşık 21 MB, karta sığmaz.

**Nasıl:** `tools/build-kart.mjs` sayfaya PLAZMA_KART yazar; `www/js/board-page.js` bunu görünce sayfanın açıldığı karta bağlanır ve makine seçimini kapatır. Firmware değişmez.

**Sınır:** en çok 150 KB. **Kapsam dışı:** dikey telefon ekranı (uyarı gösterilir), firmware, USB.

**Denenecek:** gerçek kartta Wi-Fi ile yükleme, kesim, DUR ve bağlantı kopması.
