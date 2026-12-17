# Adet ve Sacın Konumu — Uygulama Planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tek parçalık G-code'u tablette N adet olarak saca dizmek ve iki noktayla ölçülen sac açısına göre kesilecek programı döndürmek.

**Architecture:** Saf dönüşüm modülleri (dizilim, döndürme, açı ölçümü) metin → metin çalışır; uygulama işlem sırasını tek yerde kurar: dosya → ayar düzenlemeleri (`applyParams`) → dizilim → döndürme → karta yüklenecek iş. Çizim, sınır ve ön kontroller bu son işin yorumu (`interpret`) üzerinde çalışır. Arayüz: yeni "Adet" sekmesi, Sıfır sekmesinde "Sacın konumu" bölümü, Kesim sekmesinde yeni ön kontroller.

**Tech Stack:** Düz ES modülleri (www/js), Node `node:test` (`npm test`), Capacitor 6 Android.

**Spec:** `docs/superpowers/specs/2026-12-17-adet-ve-sac-konumu-design.md` (ana tasarım: `docs/superpowers/specs/2026-12-17-plazma-tablet-design.md`)

## Global Constraints

- Arayüz metinleri, kod açıklamaları, hata mesajları Türkçe.
- Okunurluk: yeşil/sarı/kırmızı dolguda koyu yazı (kontursuz); açık yazıda siyah kontur; hiçbir yazı 15 px'ten küçük değil. Sekme çubuğu altı sekmeyle 853 px genişliğe sığmalı (gerekirse sekme yazısı 17 px).
- Hedef ekran: Lenovo TB-8505FS, uygulama alanı **853 × 533 CSS px**. Tarayıcı denemeleri bu boyutta.
- Adet 1'de dosya olduğu gibi kalır (kaydırma yok); adet ≥ 2'de ilk kopyanın sınır kutusu sac köşesinden kenar payı kadar içeride başlar.
- Varsayılanlar: parça arası boşluk 10 mm, kenar payı 10 mm, güvenli yükseklik yoksa 10 mm. Kenar noktası köşeye en az 300 mm. |açı| > 5° onay ister. Dönüştürülmüş iş en çok 2 MB (2 097 152 bayt).
- Köşe kodları ve iç yönler: `fl` sol ön (+X, +Y), `fr` sağ ön (−X, +Y), `rl` sol arka (+X, −Y), `rr` sağ arka (−X, −Y). Varsayılan köşe dosyadaki `; PLAZMA-SIFIR-KOSE:` işaretinden, yoksa `fl`.
- Koordinatlar `formatNumber` (4 ondalık) ile yazılır.
- Açının geçerliliği: kaydedilen köşe noktasının makine X/Y'si ile kartın bildirdiği WCO X/Y'si `WCO_TOLERANCE` (0,05 mm) içinde olmalı.
- Asıl dosya (tablette, kartta) hiç değişmez. Firmware'e dokunulmaz. `D:\robotik\CNC\el-terminali` salt okunur.
- Git commit YOK (kullanıcı kuralı). Testler `npm test` ile (çıplak `node --test tests/` bu makinede çalışmaz).
- Kesinti/devam, defter ve DUR davranışı değişmez; karta yüklenen (dönüştürülmüş) iş üzerinde çalışırlar.

## Review Focus

1. **Yay merkezinin döndürülmesi:** 90° parça yönü ve sac açısında I/J yanlış yöne dönerse parça aynalanır ya da yay denetimi patlar. Beklenen: dönüştürülmüş metin `interpret`'ten geçer, her yayın yarıçapı korunur, sınır kutusu döndürülmüş kutuyla aynı (Görev 1 ve 2 testleri).
2. **Eksik eksenli hareket satırları:** yalnız `X` ya da yalnız `Y` yazan satırlar döndürülünce iki eksen de değişir. Beklenen: dönüştürülen her XY satırına iki eksen de yazılır; konumu bilinmeyen satır varsa hata (Görev 2 testi).
3. **İş sıfırı değişince açı:** "X-Y burası sıfır" sonrası eski açı sessizce uygulanmamalı. Beklenen: açı "geçersiz" olur, Başlat ön kontrolde kilitli (Görev 4 ve 6 testleri).
4. **Büyük adet:** 200 adetlik dizilim her tuş basışında yeniden yorumlanırsa ekran donar ve iş 2 MB'ı aşabilir. Beklenen: hesap kısaltılmış (debounce) ve sınır aşılınca açık hata (Görev 3 testi).
5. **Dört köşe:** sağ köşelerde dizilim ve açı işaretinin tersine dönmesi. Beklenen: dört köşe için dizilim ve açı testleri (Görev 1 ve 4).

---

### Task 1: Dizilim (kopyalar)

**Files:**
- Create: `www/js/gcode/nest.js`
- Test: `tests/nest.test.mjs`

**Interfaces:**
- Consumes: `interpret(text)` → `{ lines, contours, bounds, xyUnknown, prelude }` (interp.js; satır: `{ raw, motion, to, arc, words, relative }`; kontür: `{ prepStart, torchOnLine, torchOffLine, relativeXY }`), `splitLines`, `words` (interp.js), `formatNumber` (params.js).
- Produces:
  - `CORNERS` = `{ fl:{sx:1,sy:1}, fr:{sx:-1,sy:1}, rl:{sx:1,sy:-1}, rr:{sx:-1,sy:-1} }`
  - `nestBlockReason(text, program) → string|null` — dizilim yapılamıyorsa Türkçe neden (kontür yok, sınır yok, `xyUnknown`, herhangi bir kontürde `relativeXY`, X ya da Y sözcüklü `G10 L20`).
  - `planGrid({ partW, partH, sheetW, sheetH, gap, margin, count }) → { cols, rows, max, fits }` — `cols = floor((sheetW − 2·margin + gap) / (partW + gap))`, satırlar benzer; `max = cols·rows`; `fits = count ≤ max`.
  - `bestOrientation({ bounds, sheetW, sheetH, gap, margin }) → { max0, max90, suggest: 0|90 }`
  - `buildNest(text, program, { count, gap, margin, sheetW, sheetH, corner, orient, safeZ }) → { text, cells: [{ dx, dy, orient }], max, fits }` — `count ≥ 2` olmalı (1 için çağrılmaz); sığmazsa `Error('Saca en çok N adet sığar')`; dönüştürülmüş metin 2 MB'ı aşarsa `Error`. Metin yapısı: baş (0 .. ilk kontür `prepStart`−1) bir kez; kopya bölümü (ilk `prepStart` .. son kontürün `torchOffLine`'ı, `null` ise dosya sonu) her hücre için dönüştürülerek; kopyalar arasına `G90 G0 Z<safeZ>`; son kısım bir kez (değiştirilmeden).
  - `rewriteXY(raw, words, { x, y, i, j }) → string` — satırdaki X ve Y sözcüklerini kaldırıp ilk X/Y'nin yerine `X<x> Y<y>` yazar; `i`/`j` verilirse I ve J sözcüklerini de yeniden yazar; diğer sözcükler ve açıklamalar (`;`, `(...)`) korunur. Görev 2 de bunu kullanır.
  - `transformLine(line, { rot90: boolean, dx, dy }) → string` — XY sözcüklü hareket satırında yeni konumu satırın `to`'sundan hesaplayıp `rewriteXY` çağırır; yayda I/J yalnız döndürülür (kaydırma yok). XY sözcüğü olmayan satır değişmez.
  - Dönüşüm sırası: önce 90° (`(x,y) → (−y,x)`, iş sıfırı etrafında), sonra kaydırma. Hücre sırası zikzak: 0. sıra köşeden içeri, 1. sıra geri, …

- [ ] **Step 1: Write the failing tests** (`tests/nest.test.mjs`)

```js
// planGrid
assert.deepEqual(planGrid({ partW: 100, partH: 50, sheetW: 1000, sheetH: 500, gap: 10, margin: 10, count: 20 }),
  { cols: 9, rows: 8, max: 72, fits: true });
assert.equal(planGrid({ partW: 600, partH: 50, sheetW: 1000, sheetH: 500, gap: 10, margin: 10, count: 2 }).fits, false);

// buildNest: uc-sekil.nc (fixtures), 3 adet, köşe fl
const text = readFixture('uc-sekil.nc'); const p = interpret(text);
const out = buildNest(text, p, { count: 3, gap: 10, margin: 10, sheetW: 1000, sheetH: 1000, corner: 'fl', orient: 0, safeZ: 10 });
const q = interpret(out.text);
assert.equal(q.contours.length, 3 * p.contours.length);
assert.ok(Math.abs(q.bounds.min[0] - 10) < 1e-3 && Math.abs(q.bounds.min[1] - 10) < 1e-3);  // ilk kopya kenar payında
// köşe fr: kopyalar −X yönüne, sağ kenar −10'da
const r = interpret(buildNest(text, p, { ...opts, corner: 'fr' }).text);
assert.ok(Math.abs(r.bounds.max[0] + 10) < 1e-3 && r.bounds.min[1] > 9.99);
// zikzak: 2. sıranın ilk kopyası 1. sıranın son kopyasının üstünde
// 90°: parça sınır kutusu en/boy yer değiştirir, yarıçaplar korunur (her yay satırında |from−c| ≈ |to−c|)
// delik-testi.gcode ile aynı kontür sayısı ve interpret'ten geçme
// başta/sonda kopyalanmayan satırlar: G21/G90 bir kez, M30 bir kez
// nestBlockReason: G91 XY içeren dosya → metin döner; 'G10 L20 P1 X0 Y0' içeren → metin döner; 'G10 L20 P1 Z0' → null
// 2 MB sınırı: büyük adet → assert.throws(/2 MB/)
// transformLine: 'G1 X10 ; not' rot90 ile, satırın to'su (10, 5) iken → 'G1 X-5 Y10 ; not'
```

- [ ] **Step 2: Run** `npm test` — Expected: nest testleri FAIL (modül yok).
- [ ] **Step 3: Implement `www/js/gcode/nest.js`** — yukarıdaki imzalar; yeniden yazım `words()`'ün `start/end` konumlarıyla (applyParams gibi) yapılır; sınır kutusu 90°'de döndürülmüş köşelerden hesaplanır.
- [ ] **Step 4: Run** `npm test` — Expected: hepsi PASS.

### Task 2: Sac açısıyla döndürme

**Files:**
- Create: `www/js/gcode/rotate.js`
- Test: `tests/rotate.test.mjs`

**Interfaces:**
- Consumes: `interpret`, `words`, `splitLines`, `formatNumber`; Görev 1'deki `rewriteXY(raw, words, { x, y, i, j })` (nest.js).
- Produces: `rotateJob(text, program, deg) → string` — `deg === 0` ise metni aynen döndürür. Aksi halde XY sözcüklü bütün satırlar (baş ve son dahil) iş sıfırı etrafında `deg` derece (saat yönünün tersi pozitif) döndürülür; yaylarda I/J de döner. XY sözcüklü bir satırın konumu bilinmiyorsa (`to` içinde `null`) `Error('Satır N: konumu bilinmeyen hareket döndürülemez')`.

- [ ] **Step 1: Write the failing tests** (`tests/rotate.test.mjs`)

```js
assert.equal(rotateJob(text, p, 0), text);
// 90°: 'G0 X10 Y0' → X0 Y10
// 0,8°: uc-sekil.nc döndürülür; interpret geçer; kontür sayısı aynı; her noktanın sıfıra uzaklığı korunur (1e-3)
// yalnız X yazan satır: 'G1 X20' (önceki Y 5) 30° → hem X hem Y yazılmış
// yay: G2 satırında döndürülmüş I/J ile merkez = döndürülmüş merkez
// 'G91 G0 X5' (konum bilinmiyor) → throws /konumu bilinmeyen/
```

- [ ] **Step 2: Run** `npm test` — Expected: FAIL.
- [ ] **Step 3: Implement `www/js/gcode/rotate.js`.**
- [ ] **Step 4: Run** `npm test` — Expected: PASS.

### Task 3: İş hattı (uygulama durumu ve kalıcılık)

**Files:**
- Create: `www/js/job/pipeline.js`
- Modify: `www/js/app.js`, `www/js/ui/tab-cut.js` (`jobProgram`), `www/js/store.js` (gerekirse yardımcı)
- Test: `tests/pipeline.test.mjs`

**Interfaces:**
- Consumes: `applyParams` çıktısı (`app.output.text`), Görev 1 `buildNest`, `nestBlockReason`; Görev 2 `rotateJob`; `findParams(text, program).groups.safeZ` (güvenli yükseklik: değerlerin en büyüğü, yoksa 10); Görev 4'ün `angleState(saved, wco)` (bu görevde `deg` sayısı olarak alınır).
- Produces:
  - `buildJob({ text, nest, deg }) → { text, program, count, max, fits, blocked, error }` — `nest = { count, gap, margin, sheetW, sheetH, corner, orient }`; `count ≤ 1` ise dizilim yapılmaz; `blocked` = `nestBlockReason` (adet ≥ 2 iken); hata olursa `error` dolu ve `text` asıl (düzenlenmiş) metin.
  - `app.nest` (geçerli dizilim ayarı), `app.setNest(partial)`, `app.job` (`buildJob` sonucu), `app.jobText()` → `app.job.text`; `app.emit('job')`.
  - `jobProgram(app)` (tab-cut.js) `app.job.program`'ı döndürür; çizim (`app.js` createPreview `program`), `overflow()`, `drawInfo` iş programını kullanır (devam önizlemesi değişmez).
  - Kalıcılık: genel değerler `settings.nestDefaults = { gap, margin, sheetW, sheetH }`; dosyaya özgü `{ count, corner, orient }` `settings.lastNest = { key: editsKey(name, text), ... }` (ayar düzenlemeleri gibi).
  - Yeniden hesaplama: ayar/dizilim/açı değişince 150 ms debounce ile `buildJob`; kesim sürerken (`app.busy`) değişmez.

- [ ] **Step 1: Write the failing tests** (`tests/pipeline.test.mjs`): adet 1 + açı 0 → `text` = girdi; adet 3 → kontür ×3; adet 3 + G91 dosya → `blocked` dolu, `text` = girdi; açı 1° → `rotateJob` uygulanmış; sığmayan adet → `fits:false`, `error` dolu.
- [ ] **Step 2: Run** `npm test` — Expected: FAIL.
- [ ] **Step 3: Implement** `pipeline.js`, sonra `app.js` bağlantısı (openFile/setEdits sonrası `_rebuildJob()`; restore'da `lastNest` geri yüklenir).
- [ ] **Step 4: Run** `npm test` — Expected: PASS (eski 291 test dahil).

### Task 4: Açı ölçümü (saf)

**Files:**
- Create: `www/js/job/sheet-angle.js`
- Test: `tests/sheet-angle.test.mjs`

**Interfaces:**
- Consumes: `CORNERS` (Görev 1), `WCO_TOLERANCE` (precheck.js).
- Produces:
  - `MIN_EDGE_MM = 300`, `WARN_DEG = 5`
  - `measureAngle({ corner, p1, p2 }) → { ok: true, deg } | { ok: false, reason }` — p1, p2 makine XY; beklenen yön `[sx, 0]`; `deg` = beklenen yönü (p2 − p1) yönüne çeviren işaretli açı, (−180, 180]; uzaklık < 300 → `{ ok:false, reason:'Kenar noktası köşeye en az 300 mm uzak olmalı' }`.
  - `angleState(saved, wco) → { state: 'none' | 'ok' | 'stale', deg }` — `saved = { p1:[x,y], deg }` ya da null; `ok` yalnız `|wco[0]−p1[0]|` ve `|wco[1]−p1[1]|` ≤ `WCO_TOLERANCE`; `wco` bilinmiyorsa `stale`.

- [ ] **Step 1: Write the failing tests:** `fl`, p2 = p1 + (1000, 10) → deg ≈ +0,573; `fr`, p2 = p1 + (−1000, 10) → ≈ −0,573; `rl` ve `rr` aynı mantık; uzaklık 200 → ok:false; `angleState` üç durum.
- [ ] **Step 2: Run** `npm test` — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.

### Task 5: Adet sekmesi

**Files:**
- Create: `www/js/ui/tab-nest.js`
- Modify: `www/js/app.js` (sekme kaydı: Dosyalar · Ayarlar · **Adet** · Sıfır · Kesim · Defter), `www/css/app.css`

**Interfaces:**
- Consumes: `app.nest`, `app.setNest`, `app.job` (Görev 3), `bestOrientation` (Görev 1), `zeroCorner` köşe kodu (precheck.js), `angleState` (Görev 4).
- Produces: `renderNestTab(root, app) → cleanup`.
- İçerik (853 × 533'te kaydırmadan): adet (büyük −/+ ve sayı girişi), boşluk, kenar payı, sac G × U, köşe seçimi (4 tuş), yön 0°/90° (90° daha çok sığıyorsa "90° çevirince N tane sığar" önerisi), "Bu saca en çok N tane sığar" satırı, engel nedeni (`blocked`), sac açısı bilgisi (ölçülmedi / 0,8° / yeniden ölçülmeli). Kesim sürerken bütün girişler kilitli.
- Çizim: `drawProgram`'a `sheet: { min, max, deg } | null` seçeneği — sac çerçevesi iş sıfırı etrafında `deg` döndürülmüş dikdörtgen; adet ≥ 2'de kopya numaraları her kopyanın ilk delme noktasında.

- [ ] **Step 1:** Sekme ve çizim seçeneği. **Step 2:** Tarayıcıda `?fake=1`, 853 × 533: uc-sekil.nc aç → adet 6 → çizimde 6 kopya, numaralar zikzak; adet 500 → "en çok N" ve Başlat kilitli; köşe fr → kopyalar sola; 90° önerisi; altı sekme sığıyor, yazılar ≥ 15 px; konsolda hata yok. **Step 3:** `npm test` PASS.

### Task 6: Sacın konumu (Sıfır sekmesi), ön kontroller, Başlat özeti, defter

**Files:**
- Modify: `www/js/ui/tab-zero.js`, `www/js/job/precheck.js`, `www/js/ui/tab-cut.js`, `www/js/ui/resume-dialog.js` (yalnız `precheckFor` çağrısı uyumu), `www/js/ui/journal.js`, `www/js/app.js`
- Test: `tests/precheck.test.mjs` (ek)

**Interfaces:**
- Consumes: `measureAngle`, `angleState`, `WARN_DEG` (Görev 4); `app.job` (Görev 3); kartın `status.mpos` (yoksa `wpos + wco`).
- Produces:
  - Sıfır sekmesi "Sacın konumu" bölümü (jog panelinin altında): **Köşe burası** (onaylı; `G10 L20 P1 X0 Y0` gönderir, p1 = o anki makine XY, açı silinir), **Kenar noktası** (p2; `measureAngle`; |deg| > 5 onay; `settings.sheetAngle = { p1, deg }`), **Açıyı sıfırla**, **Açısız devam** (yalnız `stale`'de: `{ p1: geçerli WCO XY, deg: 0 }`). Açı derece olarak (2 ondalık) gösterilir.
  - `precheck({..., nest, angle })` yeni maddeler: adet ≥ 2 iken `Kopyalar saca sığıyor` (fits ve blocked yok); açı `stale` iken `Sac açısı yeniden ölçülmeli` (ok:false); `ok` iken bilgi satırı `Sac açısı 0,80° uygulanıyor`.
  - Başlat onayı ve Kesim özeti: `uc-sekil.nc × 12 · sac açısı 0,80°`; `runner.start` meta'sına `nest: { count }`, `angle: deg` eklenir; Defter bunları gösterir.
  - Kopya ve açı değişiklikleri kesim sürerken kilitli; açı uygulanmış iş, karta yüklenen iştir (devam bunu kullanır).

- [ ] **Step 1: Write the failing tests** (precheck): adet 3 sığmıyor → madde kırmızı; açı stale → kırmızı; açı ok → bilgi satırı.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4:** `npm test` PASS.
- [ ] **Step 5: Tarayıcı (853 × 533, `?fake=1`):** Sıfır'da köşe burası → jog X+ 500 → kenar noktası → açı ~0,00° (sahte kart düz); sahte makinede Y'yi 10 mm oynatıp ölç → ~1,1°; çizimde sac çerçevesi dönmüş; "X-Y burası sıfır" → "yeniden ölçülmeli" ve Başlat kilitli; adet 4 + açı ile kesimi başlat, sahte iş biter, Defter'de "× 4 · 1,15°"; duraklat → devam penceresi kopyaları kontür olarak gösterir.

### Task 7: Tablet derlemesi

- [ ] `bash tools/build-apk.sh --debug` → `release/plazma-tablet-v0.1.0-debug.apk` oluşur. Tablet bağlıysa `adb install -r` ve Adet sekmesinin ekran görüntüsü; değilse kayıt defterine "tablette denenmedi" yazılır.
