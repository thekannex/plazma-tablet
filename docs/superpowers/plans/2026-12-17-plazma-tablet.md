# Plazma Tablet Yapım Planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Amaç:** Lenovo M8 tablet USB ile FluidNC plazma kartına bağlanır; gönderilen G-code'un kesim ayarlarını tablette değiştirip SD karttan keser, kesim boyunca konumu kaydeder ve kesinti ya da Duraklat sonrası kaldığı yerden devam eder.

**Mimari:** El Terminali'nin yapısı (Capacitor 6, `www/` altında düz ES modülleri, DOM'suz modüller Node'da test edilir) kopyalanır. Yeni saf modüller: G-code yorumlayıcı, ayar bulma/değiştirme, sınır kontrolü, devam dosyası, XMODEM gönderici, kesim yürütücü. Makine bağlantısı El Terminali'nin `FluidConnection` arayüzünü taklit eden `UsbConnection` ile kurulur, böylece kopyalanan `Session` değişmeden çalışır. Android tarafında yerli bir USB seri eklentisi.

**Teknoloji:** Capacitor 6.2.4, JDK 17, Android SDK 36, `usb-serial-for-android` 3.8.x (jitpack), Node `node --test`, düz canvas.

**Tasarım:** `docs/superpowers/specs/2026-12-17-plazma-tablet-design.md` (uygulayıcı ikisini birlikte okur).

## Genel Kısıtlar

- Proje klasörü `D:\robotik\CNC\plazma-tablet`. El Terminali (`D:\robotik\CNC\el-terminali`) yalnız okunur, hiçbir dosyası değişmez.
- Capacitor 6 (7 değil: JDK 21 ister, bilgisayarda JDK 17 var).
- Derleme: `GRADLE_OPTS=-Duser.language=en -Duser.country=US -Dfile.encoding=UTF-8` (Türkçe yerel ayarda Gradle bozulur); `android/local.properties` ileri eğik çizgili.
- Android köprüsünde `Capacitor.registerPlugin` yok: eklentilere `Capacitor.Plugins.<Ad>` ile erişilir.
- `appId` `com.thekannex.plazmatablet`, `appName` "Plazma Tablet", ekran yatay kilitli, GitHub deposu `thekannex/plazma-tablet`.
- Arayüz metinleri, README ve kod içi açıklamalar Türkçe. Tanımlayıcılar El Terminali'ndeki gibi İngilizce.
- Okunabilirlik kuralı (El Terminali'nden): açık renk yazıda siyah kontur; yeşil/sarı/kırmızı dolguda koyu yazı, kontursuz; yazı ≥15 px.
- Makine tarafında ayar değiştirilmez. Kullanılan komutlar: `?`, `$SD/Run=`, `$SD/List`, `$Xmodem/Receive=`, `$/axes/...` okuma, `$J=`, `G10 L20`, `$H`, `$X`, gerçek zamanlı `!` `~` 0x18 0x85 0x90 0x91 0x92.
- Kerf değiştirilmez; Wi-Fi bağlantısı yok; DXF yok.
- Durum sorgusu 100 ms'de bir. Devam için kayıt boşluğu sınırı 300 ms.
- **Commit yok:** kullanıcı yalnız kendisi isteyince commit/push yapılır. Her görev "tüm testler geçiyor" ile biter. Commit istenirse mesajda Claude atfı olmaz, kimlik `Kannex <37161560+thekannex@users.noreply.github.com>`.

## İnceleme Odağı

Hiçbir görevin ana testinin kapsamadığı, kullanıcıyı en çok vuracak beş durum. Her birinin testi ilgili göreve eklendi.

1. **Küçük harfli, CRLF satır sonlu, boşluksuz yazılmış dosya** (`g1x10y5f2500\r\n`): tanınmalı; düzenleme satır sonlarını ve dokunulmayan her baytı korumalı. → Görev 2 ve 3.
2. **Aynı sayı farklı görevlerde** (ör. `Z1.5` hem kesim yüksekliği hem başka bir boşta hareket): yalnız seçilen roldeki geçişler değişmeli. → Görev 3.
3. **Kesim sırasında USB çıkarılıp yeniden takılır:** kart sıfırlanmamalı, tablet yürüyen işe yeniden bağlanıp izlemeyi sürdürmeli, işi yarım saymamalı. → Görev 8.
4. **Kontür içinde göreli (G91) kesim ya da inç (G20) dosya:** inç dosyası açılırken açık bir mesajla reddedilmeli; göreli kesimli kontürde "kaldığı noktadan" kapalı olmalı. → Görev 2 ve 5.
5. **Aynı şeklin tekrarlandığı dosya** (yan yana aynı delikler): kalınan yer konuma en yakın *herhangi* bir delik değil, kaydın sırasına göre doğru delik olmalı. → Görev 5.

---

## Dosya Yapısı

```
plazma-tablet/
  package.json, capacitor.config.json, .gitignore, README.md
  tools/build-apk.sh, tools/serve.cjs, tools/kart-dogrula.ps1
  www/index.html, www/css/app.css, www/fonts/, www/img/
  www/js/
    app.js                  uygulama kabuğu, ekran yönetimi
    native.js               Capacitor eklenti sarmalayıcıları (USB, dosya, batarya, uyanık tut)
    store.js                makrolar, ayarlar, son dosyalar (El Terminali'nden uyarlanır)
    feedback.js safety.js update.js session.js        (El Terminali'nden kopya)
    jog/jog.js jog/keypress.js macros/macros.js       (kopya)
    fluidnc/parse.js        (kopya + SD alanı)
    fluidnc/usb-connection.js   FluidConnection arayüzünde USB bağlantısı
    fluidnc/xmodem.js       XMODEM-CRC gönderici
    fluidnc/sdfile.js       SD'ye yükleme + doğrulama + çalıştırma komutları
    fluidnc/axes.js         hareket alanını karttan okuma
    gcode/interp.js         G-code yorumlayıcı (satır → hareket, kontür)
    gcode/params.js         ayar bulma ve değiştirme
    gcode/limits.js         sınır kontrolü
    gcode/resume.js         kalınan yeri bulma, devam dosyası
    job/runner.js           kesim yürütücü (yükle, başlat, izle, duraklat, kesinti)
    job/log.js              kesim kaydı (100 ms örnekler)
    job/journal.js          kesim defteri
    dev/fake-serial.js      sahte FluidNC (Node testleri ve tarayıcıda ?fake=1)
    ui/dom.js ui/common.js  (kopya)
    ui/layout.js            yatay düzen: çizim + sekmeler + alt şerit
    ui/preview.js           canvas çizimi
    ui/tab-params.js ui/tab-zero.js ui/tab-cut.js ui/resume-dialog.js ui/files.js ui/journal.js
  android/app/src/main/java/com/thekannex/plazmatablet/
    MainActivity.java UsbSerialPlugin.java FileIntentPlugin.java DevicePlugin.java UpdatePlugin.java
  tests/*.test.mjs
```

---

### Task 0: Kartta doğrulama (kullanıcıyla)

Hiçbir kod buna bağlı beklemez; ama Görev 6–8'deki sabitler buradan gelir. Makine motorları ve plazma kapalı.

**Dosyalar:** Oluştur `tools/kart-dogrula.ps1`

- [ ] **Adım 1: Kullanıcıdan donanım denemesi iste.** Makinenin elektriği kapalıyken ESP32 kartın USB'sini bilgisayara tak: kartın ışığı yanıyor mu? Sonucu tasarımdaki "Kart tabletten elektrik alıyor mu?" maddesine yaz.
- [ ] **Adım 2: `tools/kart-dogrula.ps1` yaz.** `System.IO.Ports.SerialPort`, parametre `-Port COMx`, 115200, `DtrEnable=$false`, `RtsEnable=$false`. Sırayla gönderip her yanıtı 1,5 s okuyup ekrana yazar: `$I`, `$SD/Status`, `$SD/List`, her eksen için `$/axes/<x|y|z>/max_travel_mm`, `$/axes/<x|y|z>/homing/mpos_mm`, `$/axes/<x|y|z>/homing/positive_direction`, `$File/ShowHash=/sd/` (destek var mı). Sonra `$Xmodem/Receive=/sd/tablet-deneme.nc` gönderir, 3 s içinde `C` (0x43) gelip gelmediğini yazar ve iki CAN (0x18 0x18) ile iptal eder. Port açılışında kartın yeniden başlayıp başlamadığını (karşılama satırı) ayrıca yazar.
- [ ] **Adım 3: Kullanıcının izniyle çalıştır** (kart bilgisayara USB ile bağlı). Ardından hareketsiz SD denemesi: Görev 6 bitince yüklenecek `G4 P3` tek satırlık dosya `$SD/Run` ile çalıştırılıp `?` yanıtında `SD:` alanı görülür. (Alarm'daysa `$X` için kullanıcıya sor.)
- [ ] **Adım 4: Sonuçları kaydet.** Tasarımın "Doğrulanması gerekenler" bölümüne bulguları, `www/js/fluidnc/sdfile.js` sabitlerine yolları yaz: `UPLOAD_CMD` (`$Xmodem/Receive=`), `SD_PREFIX` (`/sd/`), `JOB_FILE` (`tablet-is.nc`), `RESUME_FILE` (`tablet-devam.nc`), `HASH_CMD` (destek yoksa `null`). XMODEM komutu yoksa dur ve kullanıcıya yedek yolu (Wi-Fi HTTP yükleme) sor.

---

### Task 1: Proje iskeleti ve El Terminali'nden kopyalar

**Dosyalar:**
- Oluştur: `package.json` (ad `plazma-tablet`, sürüm `0.1.0`, `type: module`, script `test: node --test "tests/**/*.test.mjs"`, `serve: node tools/serve.cjs`; bağımlılıklar El Terminali'yle aynı sürümler, `pngjs`/`@fontsource` gereksizse çıkar), `capacitor.config.json`, `.gitignore` (El Terminali'ninki), `README.md` (Türkçe, kısa: ne yapar, kurulum, USB kablo uyarısı)
- Kopyala (El Terminali'nden, değiştirmeden): `www/js/{feedback,safety,session,update}.js`, `jog/*`, `macros/macros.js`, `fluidnc/parse.js`, `ui/{dom,common}.js`, `www/fonts/`, karşılık gelen `tests/*.test.mjs`
- Değiştir (kopyadan sonra): `update.js` `LATEST_URL` → `.../thekannex/plazma-tablet/releases/latest`; `fluidnc/parse.js` `parseStatus` çıktısına `sd` (sayı ya da `null`, `SD:45.5,/sd/x.nc` biçiminden yüzde) ve `ov` (`Ov:100,100,100` → `[100,100,100]`, yoksa `null`) alanları; `StatusTracker.update` bunları `last`'a taşır.
- `git init`, dal `main`. (Commit yok.)

**Arayüzler:**
- Üretir: `parseStatus(line) → {state, subState, mpos, wpos, wco, feed, pins, sd, ov}`; diğer kopyalar El Terminali'ndeki imzalarla aynı.

- [ ] **Adım 1: Kopyala, `npm install`, kopyalanan testleri çalıştır.** `npm test` → hepsi PASS.
- [ ] **Adım 2: `parse.test.mjs`'e başarısız test ekle.**

```js
test('SD yüzdesi ve hız ayarı okunur', () => {
  const s = parseStatus('<Run|MPos:1,2,3|FS:2500,0|Ov:110,100,100|SD:45.5,/sd/tablet-is.nc>');
  assert.equal(s.sd, 45.5);
  assert.deepEqual(s.ov, [110, 100, 100]);
  assert.equal(parseStatus('<Idle|MPos:0,0,0>').sd, null);
});
```

- [ ] **Adım 3: Çalıştır → FAIL. `parseStatus`'a alanları ekle. Çalıştır → PASS.**
- [ ] **Adım 4: `update.test.mjs` içindeki depo adı beklentisini güncelle; `npm test` → tümü PASS.**

---

### Task 2: G-code yorumlayıcı

**Dosyalar:** Oluştur `www/js/gcode/interp.js`, `tests/interp.test.mjs`, `tests/fixtures/delik-testi.gcode` (kopya: `D:\robotik\CNC\cnc_control\delik-testi-7.5mm-4mm.gcode`), `tests/fixtures/uc-sekil.nc` (kopya: `D:\robotik\CNC\plazma_thc_firmware\uc_sekil_kesim.nc`)

**Arayüzler:**
- Üretir:
  - `splitLines(text) → {lines: string[], eol: string[]}` (her satırın kendi sonu: `\r\n`, `\n` ya da `''`; birleştirince metin birebir geri gelir)
  - `words(raw) → [{letter, value: number, start, end}]` (yorumlar `;…` ve `(…)` atlanır; büyük/küçük harf duyarsız; `start/end` sayının satırdaki karakter konumu)
  - `interpret(text) → Program`:
    - `Program = { lines: Line[], contours: Contour[], bounds: {min:[x,y], max:[x,y]} | null, prelude: number[] }`
    - `Line = { index, raw, motion: 'G0'|'G1'|'G2'|'G3'|null, from:[x,y,z|null], to:[x,y,z|null], arc: {cx, cy, cw} | null, feed: number|null, torch: boolean, relative: boolean, contour: number|null, words }`
    - `Contour = { index, prepStart, probeLine, offsetLine, pierceZLine, torchOnLine, delayLine, firstCutLine, torchOffLine, relativeCut: boolean, startXY:[x,y] }` (bulunamayan alan `null`)
    - `prelude`: ilk kontürün `prepStart`'ından önceki hareketsiz satırların indeksleri (G21, G54, G90, G94 …)
  - İnç dosyası (`G20`) için `throw new Error('İnç (G20) dosyası desteklenmiyor')`.

Kurallar: torç açık = `M3` ve S yok ya da S>0, kapalı = `M5` ya da `M3 S0`. Kontür = torç açılışından kapanışına. `prepStart` = önceki kontürün `torchOffLine + 1` (ilk kontürde ilk hareket satırı veya `G0 Z` satırı). `G38.2` sonrasında Z bilinmez (`null`); `G10 L20 Z v` Z'yi `v` yapar. Yay sınırı: başlangıç, bitiş ve yayın taradığı eksen uç noktaları (0°/90°/180°/270°). `bounds` yalnız XY, torç açık ve kapalı tüm hareketler.

- [ ] **Adım 1: Başarısız testleri yaz.**

```js
test('delik testi: 3 kontür, roller bulunur', () => {
  const p = interpret(read('delik-testi.gcode'));
  assert.equal(p.contours.length, 3);
  const c = p.contours[0];
  assert.match(p.lines[c.probeLine].raw, /G38\.2/);
  assert.match(p.lines[c.offsetLine].raw, /G10 L20 P1 Z-2\.3/);
  assert.match(p.lines[c.pierceZLine].raw, /G0 Z3\.8/);
  assert.match(p.lines[c.delayLine].raw, /G4 P1\.5/);
  assert.equal(p.lines[c.firstCutLine].torch, true);
  assert.deepEqual(c.startXY, [-15, 15]);
});
test('el yazısı dosya: (yorum), G10 L20 P olmadan, ayrı Z dalışı', () => {
  const p = interpret(read('uc-sekil.nc'));
  assert.equal(p.contours.length, 3);
  assert.match(p.lines[p.contours[0].offsetLine].raw, /G10 L20 Z-1\.3/);
});
test('yay sınırı uç noktaları içerir', () => {
  const p = interpret('G90\nG0 X10 Y0\nM3\nG2 X-10 Y0 I-10 J0\nM5\n');
  assert.deepEqual(p.bounds, { min: [-10, -10], max: [10, 0] });
});
test('küçük harf, CRLF, boşluksuz', () => {
  const t = 'g90\r\ng0x5y5\r\nm3s1000\r\ng1x10y5f2500\r\nm5\r\n';
  const p = interpret(t);
  assert.equal(p.contours.length, 1);
  assert.equal(p.lines[3].feed, 2500);
  const { lines, eol } = splitLines(t);
  assert.equal(lines.map((l, i) => l + eol[i]).join(''), t);
});
test('G20 reddedilir', () => assert.throws(() => interpret('G20\nG0 X1'), /İnç/));
test('kontür içinde G91 relativeCut işaretler', () => {
  const p = interpret('G90\nG0 X0 Y0\nM3\nG91\nG1 X5 F1000\nG90\nM5\n');
  assert.equal(p.contours[0].relativeCut, true);
});
```

- [ ] **Adım 2: Çalıştır → FAIL** (`npm test -- --test-name-pattern=.` ya da `node --test tests/interp.test.mjs`).
- [ ] **Adım 3: `interp.js`'i yaz.** Tek geçişte modal durum (G90/G91, hareket türü, F, torç, konum) tutulur.
- [ ] **Adım 4: Çalıştır → PASS; `npm test` → tümü PASS.**

---

### Task 3: Ayar bulma ve değiştirme

**Dosyalar:** Oluştur `www/js/gcode/params.js`, `tests/params.test.mjs`

**Arayüzler:**
- Tüketir: `interpret`, `splitLines`, `words` (Görev 2)
- Üretir:
  - `PARAM_KINDS = ['safeZ','probeFeed','headOffset','pierceZ','pierceDelay','cutZ','cutFeed']`
  - `PARAM_LABELS` (Türkçe: Güvenli yükseklik, Prob hızı, Kafa ofseti, Delme yüksekliği, Delme süresi (s), Kesim yüksekliği, Kesim hızı)
  - `findParams(text, program) → { groups: {[kind]: [{value, count, refs:[{line, start, end}]}]}, unrecognized: number[] }` (değerler küçükten büyüğe)
  - `applyParams(text, program, edits) → { text, changes: [{line, before, after}] }`; `edits = { [kind]: { [oldValueString]: newValue }, cutFeedPercent?: number }`

Rol kuralları (yalnız tanınan kontürlerde; tanınan = `probeLine`, `offsetLine`, `pierceZLine`, `torchOnLine` hepsi dolu):
- `probeFeed`: `probeLine`'daki F. `headOffset`: `offsetLine`'daki Z. `pierceZ`: `pierceZLine`'daki Z. `pierceDelay`: `delayLine`'daki P.
- `cutZ`: torç açık G1/G2/G3 satırlarındaki Z (XY'li ya da yalnız Z'li).
- `cutFeed`: torç açık G1/G2/G3 satırlarında **XY hareketi olan** satırların F'si. Yalnız Z'li dalış satırının F'si (`G1 Z1.5 F500`) dokunulmaz.
- `safeZ`: torç kapalıyken yalnız Z'li `G0` satırlarının Z'si, `pierceZLine` hariç; kontürler arası ve dosya başı dahil.
- Yeni sayı biçimi: en çok 4 ondalık, sondaki sıfırlar atılır (`1.5`, `2500`, `-2.3`). `cutFeedPercent` sonucu tam sayıya yuvarlanır. Yalnız `start..end` aralığı değişir; satırın geri kalanı ve satır sonu birebir korunur.
- Ondalık değerler `edits` anahtarında `String(value)` ile eşlenir.

- [ ] **Adım 1: Başarısız testleri yaz.**

```js
test('delik testi grupları', () => {
  const t = read('delik-testi.gcode'); const g = findParams(t, interpret(t)).groups;
  assert.deepEqual(g.cutFeed.map((x) => [x.value, x.count]), [[1000, 3], [1250, 3], [1500, 3]]);
  assert.deepEqual(g.pierceDelay.map((x) => x.value), [1.5]);
  assert.deepEqual(g.headOffset.map((x) => x.value), [-2.3]);
  assert.deepEqual(g.cutZ.map((x) => x.value), [1.5]);
});
test('el yazısı dosyada dalış F500 kesim hızı sayılmaz', () => {
  const t = read('uc-sekil.nc'); const g = findParams(t, interpret(t)).groups;
  assert.ok(!g.cutFeed.some((x) => x.value === 500));
  assert.deepEqual(g.cutFeed.map((x) => x.value), [4000]);
});
test('yalnız seçilen rol değişir, aynı sayı başka rolde kalır', () => {
  const t = 'G90\nG0 Z1.5\nG0 X0 Y0\nG38.2 Z-50 F300\nG10 L20 P1 Z-2.3\nG0 Z3.8\nM3 S1000\nG4 P1.5\nG1 X5 Z1.5 F2500\nM5\nG0 Z10\n';
  const { text, changes } = applyParams(t, interpret(t), { cutZ: { '1.5': 1.2 } });
  assert.match(text, /G0 Z1\.5\n/);          // güvenli hareket değişmedi
  assert.match(text, /G1 X5 Z1\.2 F2500/);
  assert.equal(changes.length, 1);
});
test('yüzde ile hız, CRLF ve yorum korunur', () => {
  const t = 'G0 X0 Y0\r\nG38.2 Z-50 F300\r\nG10 L20 Z-2\r\nG0 Z3.8\r\nM3\r\nG4 P1\r\ng1x5f2000 ; giris\r\nM5\r\n';
  const { text } = applyParams(t, interpret(t), { cutFeedPercent: 110 });
  assert.equal(text, t.replace('f2000', 'f2200'));
});
test('tanınmayan kontür listelenir ve değişmez', () => {
  const t = 'G0 X0 Y0\nM3\nG1 X5 F1000\nM5\n';
  const r = findParams(t, interpret(t));
  assert.deepEqual(r.unrecognized, [0]);
  assert.equal(applyParams(t, interpret(t), { cutFeedPercent: 200 }).text, t);
});
```

- [ ] **Adım 2: Çalıştır → FAIL. Adım 3: `params.js`'i yaz. Adım 4: Çalıştır → PASS; `npm test` → tümü PASS.**

---

### Task 4: Hareket alanı ve sınır kontrolü

**Dosyalar:** Oluştur `www/js/fluidnc/axes.js`, `www/js/gcode/limits.js`, `tests/limits.test.mjs`

**Arayüzler:**
- Üretir:
  - `AXIS_QUERIES = ['$/axes/x/max_travel_mm', '$/axes/x/homing/mpos_mm', '$/axes/x/homing/positive_direction', …y, …z]`
  - `parseSettingLine(line) → {key, value} | null` (`$/axes/x/max_travel_mm=1540.000` → `{key:'$/axes/x/max_travel_mm', value:'1540.000'}`)
  - `axesFromSettings(map) → { x: {min, max}, y: {min, max}, z: {min, max} }`; `positive_direction` true ise `[mpos − travel, mpos]`, değilse `[mpos, mpos + travel]`
  - `async readAxes(session) → axes` (sırayla sorar, her yanıtta `ok` bekler; zaman aşımı 1 s/komut, hata halinde `null`)
  - `checkBounds(bounds, wco, axes) → { ok, over: [{axis:'x'|'y', side:'min'|'max', by: number}] }` (iş koordinatı + `wco` = makine koordinatı; `by` mm, 1 ondalık)

- [ ] **Adım 1: Başarısız testleri yaz.**

```js
test('pozitif yönde homing aralığı', () => {
  const a = axesFromSettings({ '$/axes/x/max_travel_mm': '1540', '$/axes/x/homing/mpos_mm': '1540', '$/axes/x/homing/positive_direction': 'true',
    '$/axes/y/max_travel_mm': '2000', '$/axes/y/homing/mpos_mm': '0', '$/axes/y/homing/positive_direction': 'false',
    '$/axes/z/max_travel_mm': '200', '$/axes/z/homing/mpos_mm': '200', '$/axes/z/homing/positive_direction': 'true' });
  assert.deepEqual(a.x, { min: 0, max: 1540 });
  assert.deepEqual(a.y, { min: 0, max: 2000 });
});
test('taşan kenar bildirilir', () => {
  const axes = { x: { min: 0, max: 1540 }, y: { min: 0, max: 2000 }, z: { min: 0, max: 200 } };
  const r = checkBounds({ min: [-100, 0], max: [0, 50] }, [50, 10, 0], axes);
  assert.equal(r.ok, false);
  assert.deepEqual(r.over, [{ axis: 'x', side: 'min', by: 50 }]);
  assert.equal(checkBounds({ min: [-40, 0], max: [0, 50] }, [50, 10, 0], axes).ok, true);
});
```

- [ ] **Adım 2: FAIL. Adım 3: yaz. Adım 4: PASS; `npm test` tümü PASS.**

---

### Task 5: Kalınan yeri bulma ve devam dosyası

**Dosyalar:** Oluştur `www/js/gcode/resume.js`, `tests/resume.test.mjs`

**Arayüzler:**
- Tüketir: `interpret`, `Program`, `Contour`, `Line` (Görev 2)
- Üretir:
  - `Sample = [t, state, x, y, z, sd]` (Görev 8'deki kayıt biçimi; x,y,z iş koordinatı)
  - `locateStop(program, samples, { stopAt, maxGapMs = 300 }) → Stop`
    - `Stop = { kind: 'cut'|'between'|'unknown', contour, line, point:[x,y], fraction, gapOk, exact }`
    - `stopAt`: kesintinin zamanı (ms). `gapOk` = son örnekler arası en büyük boşluk (son 2 s içinde) ve `stopAt − sonÖrnek` ikisi de ≤ `maxGapMs`. `exact` yalnız Duraklat'ta (çağıran verir, bkz. Görev 8).
  - `backoffMm(feedMmMin, gapMs) → max(2, feedMmMin / 60 * gapMs / 1000)`
  - `buildResume(text, program, stop, mode: 'contour'|'point', { backoff = 0, fileName }) → { text, startXY }`
  - `canResumeAtPoint(program, stop) → boolean` (`stop.kind === 'cut' && gapOk && !contour.relativeCut`)

Kalınan yeri bulma (örnek sırası korunarak, aynı şekil tekrarlarında doğru kontürü seçmek için):

```
cursor = 0
her örnek için (torç açık kesim satırları arasında):
  aday satırlar = cursor .. cursor+300 aralığında torç açık G1/G2/G3 satırları
  en yakın satır (noktadan doğru parçasına / yaya uzaklık) ≤ 2 mm ise cursor = o satır
son örnek için kind:
  en yakın kesim satırı ≤ 2 mm → 'cut' (fraction = satırdaki ilerleme 0..1)
  değilse cursor'dan sonraki ilk kontür → 'between' (kontür = o)
  hiç örnek yoksa → 'unknown'
```

Devam dosyası:
- Başlık: `; DEVAM: <fileName> kontür <n+1>, satır <line+1>` ve `program.prelude` satırları aynen, sonra `G90`.
- `mode: 'contour'` (ya da `kind: 'between'`): kontürün `prepStart`'ından dosya sonuna kadar aynen.
- `mode: 'point'`: `stop.point` yol boyunca `backoff` mm geri alınır (kontürün `firstCutLine`'ından öteye gidilmez; gerekirse kontür başına düşer). Sonra: `G0 Z<kontürden önceki safeZ ya da 10>`, `G0 X Y` (devam noktası), kontürün `probeLine..delayLine` satırları aynen (G91/G90 dahil), `G1 Z<o satırdaki cutZ> F<o satırdaki feed>`, bölünen satırın kalanı (G1: aynı hedef; G2/G3: aynı hedef, `I = cx − x`, `J = cy − y`, açık F ve Z ile), ardından dosyanın kalanı aynen.

- [ ] **Adım 1: Başarısız testleri yaz.**

```js
const holes = read('delik-testi.gcode');   // 3 aynı delik, X -15/-45/-75
test('aynı şekil tekrarında sıra korunur', () => {
  const p = interpret(holes);
  // 1. ve 2. deliği gezen örnekler, son örnek 2. deliğin üzerinde
  const s = [...circle(-15, 15, 3, 0, 1000), ...circle(-45, 15, 3, 1100, 1500)];
  const st = locateStop(p, s, { stopAt: s.at(-1)[0] + 100 });
  assert.equal(st.kind, 'cut'); assert.equal(st.contour, 1); assert.equal(st.gapOk, true);
});
test('büyük boşlukta gapOk false', () => {
  const p = interpret(holes); const s = circle(-15, 15, 3, 0, 500);
  assert.equal(locateStop(p, s, { stopAt: s.at(-1)[0] + 800 }).gapOk, false);
});
test('kontür başından devam: hazırlıktan itibaren', () => {
  const p = interpret(holes);
  const r = buildResume(holes, p, { kind: 'cut', contour: 1 }, 'contour', { fileName: 'delik.gcode' });
  assert.match(r.text, /^; DEVAM: delik\.gcode kontür 2/);
  assert.ok(r.text.includes('G0 X-45.0000 Y15.0000'));
  assert.ok(!r.text.includes('X-15.0000 Y15.0000'));
});
test('noktadan devam: prob bloğu, yeni yay merkezi', () => {
  const p = interpret(holes);
  const st = { kind: 'cut', contour: 0, line: lineOf(p, 'G3 F1500 X-15.0000 Y18.0000'), point: [-12, 15], fraction: 0.5, gapOk: true };
  const r = buildResume(holes, p, st, 'point', { backoff: 0, fileName: 'd' });
  const after = r.text.split('\n');
  assert.ok(after.some((l) => /G38\.2/.test(l)));
  assert.ok(after.some((l) => /^G3 .*X-15(\.0+)? Y18(\.0+)? I-3(\.0+)? J0/.test(l)));
});
test('göreli kesimli kontürde noktadan devam kapalı', () => {
  const p = interpret('G90\nG0 X0 Y0\nM3\nG91\nG1 X5 F1000\nG90\nM5\n');
  assert.equal(canResumeAtPoint(p, { kind: 'cut', contour: 0, gapOk: true }), false);
});
test('backoff', () => { assert.equal(backoffMm(2500, 100), 4.2); assert.equal(backoffMm(600, 100), 2); });
```

(`circle(cx, cy, r, t0, t1)` ve `lineOf(p, prefix)` test içi yardımcılar: 50 ms aralıklı `[t,'Run',x,y,1.5,null]` örnekleri; `backoffMm` sonucu 1 ondalığa yuvarlanır.)

- [ ] **Adım 2: FAIL. Adım 3: yaz. Adım 4: PASS; `npm test` tümü PASS.**

---

### Task 6: XMODEM gönderici ve SD dosya işlemleri

**Dosyalar:** Oluştur `www/js/fluidnc/xmodem.js`, `www/js/fluidnc/sdfile.js`, `www/js/dev/fake-serial.js` (bu görevde yalnız XMODEM alıcı + `$SD/List` + `$SD/Run`), `tests/xmodem.test.mjs`, `tests/sdfile.test.mjs`

**Arayüzler:**
- Üretir:
  - `crc16(bytes) → number` (XMODEM-CRC, poly 0x1021, başlangıç 0)
  - `async xmodemSend(bytes: Uint8Array, io: { write(Uint8Array), readByte(timeoutMs) → Promise<number|null> }, { onProgress }) → void`; 128 bayt blok (SOH), dolgu `0x0A` (yeni satır; G-code'a zararsız), başlangıçta `C` bekler (10 s), blok başına 10 deneme, NAK'ta yeniden, CAN'da `throw`, sonda EOT → ACK
  - `sdfile.js`: sabitler (Görev 0'dan), `async uploadFile(session, name, text, onProgress) → { size }` (yükler, `$SD/List` ile boyutu doğrular; boyut `ceil(size/128)*128` dolgulu ya da birebir kabul; `HASH_CMD` null değilse kartın verdiği SHA-256 ile tabletin hesapladığı (dolgu dahil) karşılaştırılır; uyuşmazsa `throw new Error('SD dosyası doğrulanamadı')`), `runCommand(name) → '$SD/Run=' + SD_PREFIX + name`, `parseSdList(lines) → [{name, size}]`
  - `FakeSerial` (`dev/fake-serial.js`): `write(Uint8Array)`, `onData(cb)`; XMODEM alıcısı, dosyaları bellekte tutar
- `Session`/`UsbConnection` henüz yok; `uploadFile` için gerekli olan `session.conn.rawMode(handler)` arayüzü Görev 7'de tanımlanır. Bu görevin testleri `xmodemSend`'i doğrudan `FakeSerial` ile sınar; `uploadFile` testi Görev 7'ye bırakılır.

- [ ] **Adım 1: Başarısız testler.**

```js
test('crc16 bilinen değer', () => assert.equal(crc16(new TextEncoder().encode('123456789')), 0x31c3));
test('300 baytlık dosya 3 blokta gider, alıcıda aynı içerik + 0x0A dolgu', async () => {
  const fake = new FakeSerial(); const text = 'G1 X1\n'.repeat(50);
  fake.startReceive('tablet-is.nc');
  await xmodemSend(enc(text), ioFor(fake));
  const got = fake.files.get('tablet-is.nc');
  assert.equal(got.length, 384);
  assert.equal(dec(got).replace(/\n+$/, '\n'), text);
});
test('bozuk blokta yeniden gönderir', async () => { /* fake.corruptBlock(2) → yine aynı içerik */ });
test('alıcı CAN gönderirse hata', async () => { /* fake.cancelAfter(1) → rejects */ });
test('$SD/List ayrıştırma', () => assert.deepEqual(parseSdList(['[FILE:/sd/tablet-is.nc|SIZE:384]', 'ok']), [{ name: 'tablet-is.nc', size: 384 }]));
```

(`$SD/List` satır biçimi Görev 0'da görülen biçime göre düzeltilir.)

- [ ] **Adım 2: FAIL. Adım 3: yaz. Adım 4: PASS; `npm test` tümü PASS.**

---

### Task 7: USB bağlantısı (JS + Android eklentisi)

**Dosyalar:**
- Oluştur: `www/js/fluidnc/usb-connection.js`, `www/js/native.js` (El Terminali'ninkinden yalnız `isNative`, `setKeepAwake`, `getAppVersion`, `installUpdate`, `vibrate` + yeni sarmalayıcılar), `tests/usb-connection.test.mjs`
- Genişlet: `www/js/dev/fake-serial.js` (durum raporu, `ok`, `$J`, `$H`, `$X`, `G10`, gerçek zamanlı baytlar, SD çalıştırma simülasyonu: satır başına 20 ms, `SD:` yüzdesi, `!` → `Hold:1` sonra `Hold:0`, 0x18 → karşılama satırı `Grbl 3.7 [FluidNC v3.7.x (usb) '$' for help]` ve SD işi biter)
- Android: `npx cap add android`; `UsbSerialPlugin.java`, `DevicePlugin.java` (batarya `{level, charging}`, ekranı açık tut), `UpdatePlugin.java` (El Terminali'nden, paket adı değişir), `MainActivity.java` (eklentileri kaydeder), `res/xml/usb_device_filter.xml` (vendor 0x10C4, 0x1A86, 0x303A), `AndroidManifest.xml` (USB_DEVICE_ATTACHED intent, `screenOrientation="sensorLandscape"`), `app/build.gradle` + kök `build.gradle` (jitpack, `com.github.mik3y:usb-serial-for-android:3.8.1`)

**Arayüzler:**
- Tüketir: `classifyLine`, `StatusTracker` (Görev 1)
- Üretir:
  - `UsbConnection extends EventTarget` — El Terminali `FluidConnection` ile aynı yüzey: `constructor({ transport, pollMs = 100, now })`, `async connect()`, `sendLine(line)`, `sendRealtime(code)`, `statusAge()`, `close()`, alanlar `connected`, `status`; olaylar `open`, `close`, `status`, `line`. Ek: `rawMode(handler | null)` (handler varken gelen baytlar satır ayrıştırıcıya değil handler'a gider, durum sorgusu durur) ve olay `reset` (karşılama satırı görüldü).
  - `transport` arayüzü: `{ open() → Promise, write(Uint8Array), close(), onData(cb(Uint8Array)), onDetach(cb) }`. Uygulamaları: `nativeUsbTransport()` (`native.js`, `Capacitor.Plugins.UsbSerial`), `FakeSerial` (dev).
  - Java `UsbSerialPlugin`: `list() → {devices:[{deviceId, vendorId, productId, name}]}`, `open({deviceId, baud:115200})` (izin yoksa ister; açınca `setDTR(false)`, `setRTS(false)`), `write({data: base64})`, `close()`, olaylar `data {data: base64}`, `detached {}`.
  - `DevicePlugin`: `battery() → {level: 0..100, charging}`, `keepAwake({on})`.
- `Session` (kopya) `connectionFactory: () => new UsbConnection({ transport })` ile kullanılır; makine kaydı tek: `{ id: 'usb', name: 'Plazma (USB)' }`.

- [ ] **Adım 1: Başarısız testler** (`FakeSerial` ile): bağlanınca 100 ms aralıkla `?`; durum olayı; `sendRealtime(0x85)` tek bayt yazar (UTF-8 değil); `rawMode` sırasında `?` gitmez ve baytlar handler'a gelir; transport `detach` → `close` olayı; karşılama satırı → `reset` olayı; `Session` bu bağlantıyla açılıp `allowedActions` Idle'da jog'a izin verir.
- [ ] **Adım 2: FAIL. Adım 3: `UsbConnection`'ı yaz. Adım 4: PASS.**
- [ ] **Adım 5: Görev 6'nın `uploadFile` testini ekle** (`Session` + `UsbConnection` + `FakeSerial`): yükleme sırasında durum sorgusu durur, sonra devam eder, `size` doğru. PASS.
- [ ] **Adım 6: Android eklentilerini yaz; `bash tools/build-apk.sh` (Görev 12'deki betik, El Terminali'ninkinin adlarla uyarlanmışı) ile derle.** Beklenen: `release/plazma-tablet-v0.1.0.apk` oluşur. Tablette deneme Görev 12'de.

---

### Task 8: Kesim yürütücü ve kesim kaydı

**Dosyalar:** Oluştur `www/js/job/runner.js`, `www/js/job/log.js`, `tests/runner.test.mjs`, `tests/log.test.mjs`

**Arayüzler:**
- Tüketir: `Session` (`sendLine`, `conn.sendRealtime`, `conn.rawMode`, olaylar), `uploadFile`, `runCommand`, `JOB_FILE`, `RESUME_FILE` (Görev 6), `locateStop` (Görev 5)
- Üretir:
  - `JobLog`: `constructor({ storage = localStorage, now })`, `start(meta) → id`, `add(sample: Sample)` (bellekte biriktirir, 1 s'de bir `log:<id>` anahtarına yazar), `finish(result)`, `static load(id, storage)`, `static list(storage)` (son 20; fazlası silinir), `lastUnfinished(storage) → id|null`
  - `JobRunner extends EventTarget`: `constructor({ session, log, now })`
    - `state`: `'idle'|'uploading'|'starting'|'running'|'pausing'|'done'|'interrupted'`
    - `async start({ fileName, text, program, meta })` — `uploadFile(JOB_FILE)` → `sendLine(runCommand(JOB_FILE))` → `running`
    - `async startResume({ text, program, meta })` — aynı, `RESUME_FILE` ile
    - `async pause()` — `!`; `Hold:0` ya da 3 s zaman aşımı; `0x18`; `interrupted` (`reason: 'pause'`, `exact: true`)
    - `stop()` — DUR: `0x18` dahil `stopCommands` (El Terminali `safety.js`); `interrupted` (`reason: 'stop'`)
    - `feedOverride(delta: -10|0|+10)` — 0x92 / 0x90 / 0x91
    - `interruption: { reason, at, exact } | null`; olaylar `change`, `sample`
  - Kesinti nedenleri: `'usb'` (bağlantı `close`), `'reset'` (`reset` olayı, kullanıcı tetiklemediyse; THC dahil), `'alarm'`, `'error'` (`error:` satırı), `'pause'`, `'stop'`, `'other'` (tablet iş yürütmüyorken `Run` durumu görülürse yalnız uyarı olayı `foreign`, kesinti değil; iş yürütürken `SD:` alanı başka dosya adı gösterirse `'other'`).
  - Bitiş: `running` iken art arda 2 raporda `state === 'Idle'` ve `sd === null` ve hata yok → `done`.
  - Yeniden bağlanma: `running` iken `close` gelirse `interrupted('usb')` hemen yazılmaz; 5 s içinde bağlantı geri gelir ve durum `Run` + `SD:` bizim dosya ise `running` sürer (kayıt devam eder, kesinti yok). 5 s sonra hâlâ yoksa `interrupted('usb')`, `at` = son örnek zamanı.
  - Her `status` olayında `running`/`pausing` iken `log.add([t, state, wx, wy, wz, sd])`.
  - Uygulama açılışında `JobLog.lastUnfinished()` varsa kesinti olarak sunulur (Görev 11).

- [ ] **Adım 1: Başarısız testler** (`FakeSerial` + sahte saat):
  - tam iş: `start` → yükleme → `$SD/Run=/sd/tablet-is.nc` gönderildi → `running` → bitişte `done`, kayıt `finish('done')`
  - Duraklat: `!` sonra `Hold:0` sonra 0x18 sırası; `interruption.exact === true`
  - USB çıkıp 2 s'de geri gelir, fake işi sürdürüyor → `running`, kesinti yok (İnceleme Odağı 3)
  - USB çıkıp gelmez → 5 s sonra `interrupted('usb')`
  - karşılama satırı (THC sıfırlaması) → `interrupted('reset')`
  - iş yokken `Run` → `foreign` olayı
  - `log.test`: 1 s'de bir yazılır, 21. iş eklenince en eski silinir, `lastUnfinished` bitmemiş olanı döner
- [ ] **Adım 2: FAIL. Adım 3: yaz. Adım 4: PASS; `npm test` tümü PASS.**

---

### Task 9: Kesim defteri ve dosya deposu

**Dosyalar:** Oluştur `www/js/job/journal.js`, `tests/journal.test.mjs`; değiştir `www/js/store.js` (El Terminali'ndeki `createStore`'dan makine listesi çıkar, tek makine; ekle: son dosyalar)

**Arayüzler:**
- Üretir:
  - `createJournal(storage) → { add(entry) → id, list() → entry[], update(id, patch), get(id) }`; `entry = { id, date, fileName, edits, changes: number, wco: [x,y,z], durationSec, result: 'done'|'interrupted'|'resumed', reason, amp: number|null, note: '' }`; en çok 500 kayıt
  - `store.recentFiles()` → `[{name, size, openedAt}]`, `store.saveFile(name, text)`, `store.loadFile(name)`; en çok 10 dosya ve toplam 2 MB, en eski önce silinir
  - `store.macros()` / `saveMacros()` (El Terminali'ndeki gibi, tek makine)

- [ ] **Adım 1: Başarısız testler:** kayıt ekle/güncelle/sırala (yeni üstte); 501. kayıtta en eski silinir; 11. dosyada en eski silinir; 2 MB aşılınca en eski silinir; aynı adla kaydetme üzerine yazar.
- [ ] **Adım 2: FAIL. Adım 3: yaz. Adım 4: PASS.**

---

### Task 10: Arayüz — düzen, çizim, Dosyalar, Ayarlar sekmesi

**Dosyalar:** Oluştur `www/index.html`, `www/css/app.css`, `www/js/app.js`, `www/js/ui/{layout,preview,files,tab-params}.js`, `tests/preview.test.mjs`; `tools/serve.cjs` (El Terminali'nden)

**Arayüzler:**
- Tüketir: `interpret`, `findParams`, `applyParams`, `PARAM_LABELS`, `store`, `Session`, `UsbConnection`, `FakeSerial`
- Üretir:
  - `fitTransform(bounds, width, height, pad = 24) → { scale, ox, oy, toScreen([x,y]) → [sx,sy] }` (Y yukarı, eşit ölçek)
  - `drawProgram(ctx, program, { transform, torchPos, highlight: {contour, line}|null, overflow: [...] })` — boşta hareket soluk kesikli, kesim parlak, delme noktası ✕, torç ●, taşma kırmızı kenar
  - `renderParamsTab(root, app)` — her `PARAM_KINDS` için gruplar: etiket, `değer ×adet`, sayı kutusu; değişen kutu vurgulu; "Tüm kesim hızları %" kutusu; "Dosyadaki haline dön"; tanınmayan kontür sayısı uyarısı; THC notu ("THC açıkken kesim yüksekliği yalnız başlangıç yüksekliğidir"). Her değişiklikte `app.edits` güncellenir, `applyParams` yeniden çalışır, çizim tazelenir.
  - `app.js`: `?fake=1` ise `FakeSerial` transport, değilse `nativeUsbTransport()`; alt şerit: USB durumu, makine durumu, X/Y/Z, dosya adı, DUR (her ekranda; `pressable` uzun basış = 0x18).
  - Güncelleme şeridi: El Terminali'ndeki gibi (`update.js` + `UpdatePlugin`), Dosyalar ekranının üstünde "Yeni sürüm … hazır — Güncelle"; kurulu sürüm ekranın altında.
  - Dosyalar ekranı: son dosyalar, "Dosya aç" (`<input type=file accept=".nc,.gcode,.ngc,.tap,.txt">`), açılan dosya `store.saveFile`.
- Görünüm El Terminali'nin görsel diline yakın (Jersey 15 yazı tipi, koyu zemin); ayrıntı uygulayıcının.

- [ ] **Adım 1: Başarısız test:** `fitTransform` — `{min:[-100,0], max:[0,50]}` 400×200 alana sığar, en-boy oranı korunur, `toScreen([-100,0])` sol alt köşede.
- [ ] **Adım 2: FAIL. Adım 3: yaz. Adım 4: PASS.**
- [ ] **Adım 5: Tarayıcıda dene:** `npm run serve`, `http://localhost:<port>/?fake=1`, pencere 1280×800. `tests/fixtures/delik-testi.gcode` aç: 3 delik çizilir; Ayarlar'da kesim hızı üç satır (1000/1250/1500); 1500'ü 1600 yap → vurgulanır, "Dosyadaki haline dön" geri alır. Konsolda hata yok. Okunabilirlik denetimi: tüm yazılar ≥15 px, açık yazıda kontur.

---

### Task 11: Arayüz — Sıfır ve Kes sekmeleri, devam penceresi, defter

**Dosyalar:** Oluştur `www/js/ui/{tab-zero,tab-cut,resume-dialog,journal}.js`, `tests/precheck.test.mjs`

**Arayüzler:**
- Tüketir: `JobRunner`, `JobLog`, `createJournal`, `readAxes`, `checkBounds`, `locateStop`, `buildResume`, `canResumeAtPoint`, `backoffMm`, jog/makro modülleri (El Terminali), `DevicePlugin.battery`
- Üretir:
  - `precheck({ status, homed, axesCheck, battery, recognized }) → [{ id, ok, text }]`; maddeler ve metinler:
    - `conn`: "Makine bağlı"; `idle`: "Makine hazır (Idle)"; `homed`: "Home yapıldı"; `bounds`: "İş, makine alanının içinde" (taşarsa "X eksi yönde 50 mm taşıyor"); `battery`: "Batarya %30'un üstünde ya da şarjda"
    - `homed` = bu oturumda `$H` sonrası `Idle` görüldü ya da kart Alarm'da değil ve `wco` okundu (uygulayıcı El Terminali `Session` olaylarından izler)
  - Sıfır sekmesi: El Terminali jog paneli (adım 0.1/1/10/100, basılı tutunca sürekli), "X-Y burası sıfır" (`G10 L20 P1 X0 Y0`), "Z burası sıfır", Home, Kilit aç, makrolar ızgarası, "Çevresini dolaş" (`G90 G0 Z<safeZ ya da 10>`, sonra `bounds` köşelerine G0, başlangıca dönüş; torç komutu yok; El Terminali `MacroRunner` ile). Dosyada `; PLAZMA-SIFIR-KOSE: fr` varsa üstte "Torcu sacın sağ ön köşesine götürün" (fr/fl/rr/rl → sağ ön/sol ön/sağ arka/sol arka); yoksa sıfırın iş alanının hangi köşesinde kaldığı yazılır. Çizimde sıfır köşesi işaretli.
  - Kes sekmesi: ön kontrol listesi, Başlat (hepsi `ok` değilse kilitli), çalışırken ilerleme (`sd`%), kalan süre (uygulayıcının yöntemi), hız −10/100%/+10, Duraklat, alt şeritte DUR. Başlarken `keepAwake(true)`, bitince `false`.
  - Devam penceresi: `runner.interruption` ya da açılışta `JobLog.lastUnfinished()` varsa açılır. Neden metni (`usb`: "USB bağlantısı koptu", `reset`: "Kart sıfırlandı (THC ya da başka kanal)", `alarm`, `error`, `pause`: "Duraklatıldı", `stop`: "DUR'a basıldı", `other`: "Başka cihazdan komut geldi"). Çizimde kalınan yer; "Kontürün başından" ve (yalnız `canResumeAtPoint` true ise) "Kaldığı noktadan" düğmeleri. Önce Home gerekiyorsa (Alarm) "Önce Home" adımı. Home sonrası `wco` kayıttaki `wco` ile 0,05 mm'den farklıysa "Sıfır noktası değişmiş" uyarısı ve onay. Devam dosyası çizimde önizlenir, "Başlat" onayıyla `runner.startResume`. Duraklat'tan gelindiyse `exact: true`, `backoff: 0`; diğerlerinde `backoffMm(feed, gap)`.
  - Defter ekranı: liste (tarih, dosya, sonuç, değişen değerler özeti), amper ve not düzenleme, "Bu ayarlarla tekrar kes" (aynı ad dosya depoda varsa açar ve `edits`'i uygular).

- [ ] **Adım 1: Başarısız testler (`precheck`):** Alarm → `idle` false; taşma → `bounds` metni "X eksi yönde 50 mm taşıyor"; batarya %20 şarjda değil → false, şarjda → true.
- [ ] **Adım 2: FAIL. Adım 3: yaz. Adım 4: PASS; `npm test` tümü PASS.**
- [ ] **Adım 5: Tarayıcıda uçtan uca (`?fake=1`):** dosya aç → Ayarlar'da delme süresini 1.5→1.2 yap → Sıfır'da jog + "X-Y burası sıfır" → Kes'te ön kontroller yeşil → Başlat → ilerleme artar → Duraklat → devam penceresi "Duraklatıldı", iki seçenek → "Kaldığı noktadan" → önizlemede prob bloğu → Başlat → iş biter → defterde iki kayıt. Ayrıca fake'te USB kopar (geliştirici düğmesi `fake.detach()`): 5 s sonra "USB bağlantısı koptu" penceresi. Konsolda hata yok; okunabilirlik denetimi.

---

### Task 12: Android paketleme, dosya paylaşımı, tablette duman testi

**Dosyalar:** Oluştur `tools/build-apk.sh` (El Terminali'nin betiği; çıktı `release/plazma-tablet-v<sürüm>.apk`), `FileIntentPlugin.java`; değiştir `AndroidManifest.xml` (ACTION_VIEW ve ACTION_SEND, `text/plain` ve `application/octet-stream`, uzantılar .nc .gcode .ngc .tap), `www/js/native.js` (`onFileShared(cb)`), simge (`resources/` — El Terminali'nin plazma çizimi ya da düz geçici simge; kullanıcı sonra ChatGPT ile çizdirebilir)

**Arayüzler:**
- Üretir: `FileIntentPlugin.getPending() → {name, text} | {}`, olay `fileOpened {name, text}`; `app.js` açılışta ve olayda dosyayı `store.saveFile` + açar.
- Yeni imza anahtarı `keystore/plazma-tablet.jks` + `keystore.properties` (gitignore'da; kullanıcıya yedeklemesi söylenir).

- [ ] **Adım 1: Derle:** `bash tools/build-apk.sh` → `release/plazma-tablet-v0.1.0.apk`.
- [ ] **Adım 2: Tablete kur** (kullanıcı tableti USB hata ayıklama açık bilgisayara bağlar; `adb install -r`).
- [ ] **Adım 3: Kartla duman testi (motorlar ve plazma kapalı, kullanıcıyla):** tablet → kart USB; izin penceresi; bağlantı, durum, konum görünür; port açılışında kart yeniden başlamadı (karşılama satırı yok); WhatsApp/dosya yöneticisinden G-code "Plazma Tablet ile aç" → açılır; `G4 P3` + birkaç `G4` satırlık hareketsiz dosyayla Başlat → SD'ye yüklenir, `SD:` ilerlemesi görünür, biter; tekrar başlat, sırasında USB'yi çek-tak → iş sürer, tablet izlemeye döner; tekrar başlat, Duraklat → devam penceresi; kartın elektriğini kes → kesinti penceresi (neden `usb` ya da, kart tabletten besleniyorsa, uygulama kesintiyi görmez: Görev 0 bulgusuna göre not et).
- [ ] **Adım 4: Hareketli deneme (kullanıcının onayı ve gözetimiyle, plazma kapalı, torç havada):** küçük bir kare dosya; hız değişikliği, Duraklat → Kaldığı noktadan devam; makine konumu çizimle uyuşuyor mu.
- [ ] **Adım 5: Özet ver; commit, GitHub deposu ve sürüm yayını için kullanıcıya sor.** Torçla gerçek kesim kullanıcıyla ayrıca, en son.
