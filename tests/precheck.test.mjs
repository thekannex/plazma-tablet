import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  precheck, HomedTracker, zeroCorner, zeroMark, editsSummary, estimateTimes, remainingSec, reasonText, fmtDuration,
  boundsText, contourPercent,
} from '../www/js/job/precheck.js';
import { interpret } from '../www/js/gcode/interp.js';
import { readFileSync } from 'node:fs';

const okInput = () => ({
  status: { connected: true, live: true, state: 'Idle' },
  homed: true,
  axesCheck: { ok: true, over: [] },
  battery: { level: 80, charging: false },
  recognized: null,
});
const item = (list, id) => list.find((x) => x.id === id);

test('precheck: hepsi uygun → beş madde ok, metinler', () => {
  const r = precheck(okInput());
  assert.deepEqual(r.map((x) => x.id), ['conn', 'idle', 'homed', 'bounds', 'battery']);
  assert.ok(r.every((x) => x.ok));
  assert.equal(item(r, 'conn').text, 'Makine bağlı');
  assert.equal(item(r, 'idle').text, 'Makine hazır (Idle)');
  assert.equal(item(r, 'homed').text, 'Home yapıldı');
  assert.equal(item(r, 'bounds').text, 'İş, makine alanının içinde');
  assert.equal(item(r, 'battery').text, "Batarya %30'un üstünde ya da şarjda");
});

test('precheck: Alarm → idle false', () => {
  const r = precheck({ ...okInput(), status: { connected: true, live: true, state: 'Alarm' } });
  assert.equal(item(r, 'idle').ok, false);
  assert.equal(item(r, 'conn').ok, true);
});

test('precheck: bağlı değil → conn ve idle false', () => {
  const r = precheck({ ...okInput(), status: { connected: false, live: false, state: null } });
  assert.equal(item(r, 'conn').ok, false);
  assert.equal(item(r, 'idle').ok, false);
});

test('precheck: taşma → bounds metni "X eksi yönde 50 mm taşıyor"', () => {
  const r = precheck({ ...okInput(), axesCheck: { ok: false, over: [{ axis: 'x', side: 'min', by: 50 }] } });
  assert.equal(item(r, 'bounds').ok, false);
  assert.equal(item(r, 'bounds').text, 'X eksi yönde 50 mm taşıyor');
});

test('precheck: iki taşma birlikte yazılır; alan okunamadıysa bounds false', () => {
  const r = precheck({ ...okInput(), axesCheck: { ok: false, over: [{ axis: 'x', side: 'max', by: 12.5 }, { axis: 'y', side: 'min', by: 3 }] } });
  assert.equal(item(r, 'bounds').text, 'X artı yönde 12.5 mm taşıyor, Y eksi yönde 3 mm taşıyor');
  const n = precheck({ ...okInput(), axesCheck: null });
  assert.equal(item(n, 'bounds').ok, false);
  assert.equal(item(n, 'bounds').text, 'Makine alanı okunamadı');
});

test('precheck: batarya %20 şarjda değil → false, şarjda → true; bilinmiyorsa (tarayıcı) engellemez', () => {
  const low = precheck({ ...okInput(), battery: { level: 20, charging: false } });
  assert.equal(item(low, 'battery').ok, false);
  const chg = precheck({ ...okInput(), battery: { level: 20, charging: true } });
  assert.equal(item(chg, 'battery').ok, true);
  const unk = precheck({ ...okInput(), battery: null });
  assert.equal(item(unk, 'battery').ok, true);
});

test('precheck: homed false → madde false; tanınmayan kontür bilgi maddesi engellemez', () => {
  const r = precheck({ ...okInput(), homed: false, recognized: { total: 5, bad: 2 } });
  assert.equal(item(r, 'homed').ok, false);
  const rec = item(r, 'recognized');
  assert.equal(rec.ok, true);
  assert.equal(rec.info, true);
  assert.equal(rec.text, '2 / 5 kontür tanınmadı (ayarları değişmez)');
});

test('boundsText: tek taşma', () => {
  assert.equal(boundsText([{ axis: 'y', side: 'max', by: 0.4 }]), 'Y artı yönde 0.4 mm taşıyor');
});

test('HomedTracker: $H sonrası Idle → homed; 0x18 ve yeniden bağlanma bayrağı siler', () => {
  const t = new HomedTracker();
  t.status({ state: 'Alarm', wcoKnown: true }); // açılışta Alarm (homing kilidi)
  assert.equal(t.homed, false);
  t.status({ state: 'Home', wcoKnown: true });
  t.status({ state: 'Idle', wcoKnown: true });
  assert.equal(t.homed, true);
  // Duraklat: Hold:0'da 0x18 → karşılama, alarm yok → konum korunur
  t.reset();
  t.status({ state: 'Idle', wcoKnown: true });
  assert.equal(t.homed, true);
  // hareket sürerken sıfırlama → Alarm → konum kaybı; $X ile kilit açmak yetmez
  t.reset();
  t.status({ state: 'Alarm', wcoKnown: true });
  assert.equal(t.homed, false);
  t.status({ state: 'Idle', wcoKnown: true });
  assert.equal(t.homed, false);
  t.status({ state: 'Home', wcoKnown: true });
  t.status({ state: 'Idle', wcoKnown: true });
  assert.equal(t.homed, true);
});

test('HomedTracker: tablet sonradan açıldı, kart Alarm değil ve WCO okundu → homed', () => {
  const t = new HomedTracker();
  t.status({ state: 'Idle', wcoKnown: false });
  assert.equal(t.homed, false);
  t.status({ state: 'Idle', wcoKnown: true });
  assert.equal(t.homed, true);
  t.connection(); // yeni bağlantı: WCO yeniden okunmalı
  assert.equal(t.homed, false);
});

test('zeroCorner: dosyadaki köşe satırı', () => {
  const b = { min: [-80, 10], max: [-10, 20] };
  const z = zeroCorner('; PLAZMA-SIFIR-KOSE: fr (sag on)\nG21\n', b);
  assert.equal(z.code, 'fr');
  assert.equal(z.text, 'Torcu sacın sağ ön köşesine götürün');
  assert.deepEqual(z.xy, [-10, 10]);
  assert.equal(zeroCorner('; plazma-sifir-kose: RL\n', b).text, 'Torcu sacın sol arka köşesine götürün');
});

test('zeroMark: dizilmiş işte sıfır sacın seçili köşesinde (0,0)', () => {
  const b = { min: [-80, 10], max: [-10, 20] };
  const z = zeroMark('; PLAZMA-SIFIR-KOSE: fl\nG21\n', b, { count: 21, corner: 'fr' });
  assert.deepEqual(z, { code: 'fr', text: 'Torcu sacın sağ ön köşesine götürün', xy: [0, 0] });
  // tek adet: dosyadaki yerinde kalır, dosyanın köşesi gösterilir
  assert.deepEqual(zeroMark('; PLAZMA-SIFIR-KOSE: fr\nG21\n', b, { count: 1, corner: 'fl' }).xy, [-10, 10]);
  assert.equal(zeroMark('G21\n', null, null), null);
});

test('zeroCorner: satır yoksa sıfırın işe göre yeri', () => {
  assert.equal(zeroCorner('G21\n', { min: [0, 0], max: [100, 50] }).text, 'Sıfır noktası işin sol ön köşesinde');
  assert.equal(zeroCorner('G21\n', { min: [-100, -50], max: [0, 0] }).text, 'Sıfır noktası işin sağ arka köşesinde');
  assert.equal(zeroCorner('G21\n', { min: [-50, -50], max: [50, 50] }).text, 'Sıfır noktası işin içinde (köşede değil)');
  assert.equal(zeroCorner('G21\n', null), null);
});

test('editsSummary: değişen değerler özeti', () => {
  assert.equal(editsSummary({}), 'Değişiklik yok');
  assert.equal(editsSummary({ pierceDelay: { '1.5': 1.2 }, cutFeed: { 1500: 1600 } }),
    'Delme süresi (s) 1.5→1.2 · Kesim hızı 1500→1600');
  assert.equal(editsSummary({ cutFeedPercent: 90 }), 'Tüm kesim hızları %90');
});

test('estimateTimes / remainingSec: süre tahmini', () => {
  const text = 'G21\nG90\nG0 X0 Y0\nM3 S1000\nG4 P1.5\nG1 X100 F6000\nM5\n';
  const p = interpret(text);
  const est = estimateTimes(p, text);
  // G0 0 mm, G4 1.5 s, G1 100 mm @ 6000 = 1 s
  assert.ok(Math.abs(est.total - 2.5) < 1e-6, String(est.total));
  assert.ok(Math.abs(remainingSec(est, 0, 0) - 2.5) < 1e-6);
  assert.equal(remainingSec(est, 100, 10), 0);
  assert.equal(remainingSec(est, null, 0), null);
});

test('estimateTimes: delik testi dosyasında makul toplam süre', () => {
  const text = readFileSync(new URL('./fixtures/delik-testi.gcode', import.meta.url), 'utf8');
  const est = estimateTimes(interpret(text), text);
  assert.ok(est.total > 4.5 && est.total < 60, String(est.total)); // 3 × 1.5 s delme + prob + kesim
});

test('reasonText ve fmtDuration', () => {
  assert.equal(reasonText('usb'), 'Makineyle bağlantı koptu');
  assert.equal(reasonText('power'), 'Elektrik kesildi, kart yeniden açıldı');
  assert.equal(reasonText('reset'), 'Kart sıfırlandı (THC ya da başka kanal)');
  assert.equal(reasonText('pause'), 'Duraklatıldı');
  assert.equal(reasonText('stop'), "DUR'a basıldı");
  assert.equal(reasonText('other'), 'Başka cihazdan komut geldi');
  assert.equal(fmtDuration(0), '0 sn');
  assert.equal(fmtDuration(75), '1 dk 15 sn');
  assert.equal(fmtDuration(3725), '1 sa 2 dk');
});

test('contourPercent: kalınan yerin kontür içindeki yüzdesi', () => {
  const text = readFileSync(new URL('./fixtures/delik-testi.gcode', import.meta.url), 'utf8');
  const p = interpret(text);
  const c = p.contours[0];
  assert.equal(contourPercent(p, { kind: 'cut', contour: 0, line: c.firstCutLine, fraction: 0 }), 0);
  const pc = contourPercent(p, { kind: 'cut', contour: 0, line: c.firstCutLine + 1, fraction: 0.5 });
  assert.ok(pc > 20 && pc < 80, String(pc));
  assert.equal(contourPercent(p, { kind: 'unknown', contour: 0, line: null }), null);
});

// ---- Düzeltme turu 1 ----

test('precheck: iş sıfırı (WCO) henüz okunmadı → bounds false "İş sıfırı okunuyor…"', () => {
  const r = precheck({ ...okInput(), status: { connected: true, live: true, state: 'Idle', wcoKnown: false } });
  const b = item(r, 'bounds');
  assert.equal(b.ok, false);
  assert.equal(b.text, 'İş sıfırı okunuyor…');
  const k = precheck({ ...okInput(), status: { connected: true, live: true, state: 'Idle', wcoKnown: true } });
  assert.equal(item(k, 'bounds').ok, true);
});

test('HomedTracker: Alarm $H bayrağını siler (reset olmadan da)', () => {
  const t = new HomedTracker();
  t.status({ state: 'Home', wcoKnown: true });
  t.status({ state: 'Idle', wcoKnown: true });
  assert.equal(t.homed, true);
  t.status({ state: 'Alarm', wcoKnown: true }); // ör. sınır anahtarı
  t.status({ state: 'Idle', wcoKnown: true });   // $X
  assert.equal(t.homed, false);
});

test('wcoCheck: fark yok / fark var / onaylanan fark / fark sonradan değişti', async () => {
  const { wcoCheck } = await import('../www/js/job/precheck.js');
  assert.deepEqual(wcoCheck([-900, -650, -40], [-900.03, -650, -10]), { diff: null, confirm: false });
  const a = wcoCheck([-900, -650, 0], [-850, -620, 0]);
  assert.equal(a.confirm, true);
  assert.deepEqual(a.diff, [50, 30]);
  assert.equal(wcoCheck([-900, -650, 0], [-850.02, -620, 0], [50, 30]).confirm, false);
  assert.equal(wcoCheck([-900, -650, 0], [-840, -620, 0], [50, 30]).confirm, true);
  assert.deepEqual(wcoCheck(null, [0, 0, 0]), { diff: null, confirm: false });
});

// ---- Son düzeltme dalgası: konumu bilinmeyen XY ----
import { boundsCheckFor } from '../www/js/job/precheck.js';

test('boundsCheckFor: göreli başlayan dosyada sınır hesaplanamaz, madde ok değil', () => {
  const axes = { x: { min: -1750, max: 0 }, y: { min: -3150, max: 0 }, z: { min: -100, max: 0 } };
  const status = { wcoKnown: true, wco: [-900, -650, -40] };
  const rel = interpret('G21\nG91\nG0 X10 Y10\nM3\nG1 X5 F1000\nM5\n');
  const chk = boundsCheckFor(rel, axes, status);
  assert.equal(chk.ok, false);
  assert.equal(chk.unknown, true);
  const r = precheck({ ...okInput(), axesCheck: chk });
  assert.equal(item(r, 'bounds').ok, false);
  assert.equal(item(r, 'bounds').text, 'Sınır hesaplanamadı');
  // bilinen dosya: makine alanı içinde
  const abs = interpret('G21\nG90\nG0 X10 Y10\nM3\nG1 X50 F1000\nM5\n');
  assert.equal(boundsCheckFor(abs, axes, status).ok, true);
  assert.equal(boundsCheckFor(abs, null, status), null, 'makine alanı bilinmiyor');
  assert.deepEqual(boundsCheckFor(interpret('G21\nG0 Z10\n'), axes, status), { ok: true, over: [] }, 'XY yok');
});

// ---- Görev 6: adet ve sac açısı maddeleri ----
import { fmtDeg, jobSummaryText, jobExtraText } from '../www/js/job/precheck.js';

test('precheck: nest/angle verilmezse yeni madde yok', () => {
  const r = precheck(okInput());
  assert.deepEqual(r.map((x) => x.id), ['conn', 'idle', 'homed', 'bounds', 'battery']);
});

test('precheck: adet 3 sığıyor → "Kopyalar saca sığıyor" ok', () => {
  const r = precheck({ ...okInput(), nest: { count: 3, problem: null } });
  assert.deepEqual(item(r, 'nest'), { id: 'nest', ok: true, text: 'Kopyalar saca sığıyor' });
});

test('precheck: adet 3 sığmıyor → madde kırmızı, sorun metni', () => {
  const r = precheck({ ...okInput(), nest: { count: 3, problem: 'Saca en çok 2 adet sığar' } });
  assert.equal(item(r, 'nest').ok, false);
  assert.equal(item(r, 'nest').text, 'Saca en çok 2 adet sığar');
});

test('precheck: adet 1 ve sorun yoksa madde yok; adet 1 ama iş hatalıysa kırmızı', () => {
  assert.equal(item(precheck({ ...okInput(), nest: { count: 1, problem: null } }), 'nest'), undefined);
  const r = precheck({ ...okInput(), nest: { count: 1, problem: 'Hata' } });
  assert.equal(item(r, 'nest').ok, false);
  assert.equal(item(r, 'nest').text, 'Hata');
});

test('precheck: açı stale → kırmızı "Sac açısı yeniden ölçülmeli"', () => {
  const r = precheck({ ...okInput(), angle: { state: 'stale', deg: 0.8 } });
  assert.equal(item(r, 'angle').ok, false);
  assert.equal(item(r, 'angle').text, 'Sac açısı yeniden ölçülmeli');
});

test('precheck: açı ok → bilgi satırı; 0 derece ve none için madde yok', () => {
  const r = precheck({ ...okInput(), angle: { state: 'ok', deg: 0.8 } });
  assert.deepEqual(item(r, 'angle'), { id: 'angle', ok: true, info: true, text: 'Sac açısı 0,80° uygulanıyor' });
  assert.equal(item(precheck({ ...okInput(), angle: { state: 'ok', deg: 0 } }), 'angle'), undefined);
  assert.equal(item(precheck({ ...okInput(), angle: { state: 'none', deg: 0 } }), 'angle'), undefined);
});

test('fmtDeg: virgül, 2 ondalık, -0,00 olmaz', () => {
  assert.equal(fmtDeg(0.8), '0,80');
  assert.equal(fmtDeg(-1.234), '-1,23');
  assert.equal(fmtDeg(-0.001), '0,00');
  assert.equal(fmtDeg(12), '12,00');
});

test('jobSummaryText: adet 1 ve açı 0 → yalnız dosya adı', () => {
  assert.equal(jobSummaryText('uc-sekil.nc', 12, 0.8), 'uc-sekil.nc × 12 · sac açısı 0,80°');
  assert.equal(jobSummaryText('uc-sekil.nc', 1, 0.8), 'uc-sekil.nc · sac açısı 0,80°');
  assert.equal(jobSummaryText('uc-sekil.nc', 12, 0), 'uc-sekil.nc × 12');
  assert.equal(jobSummaryText('uc-sekil.nc', 1, 0), 'uc-sekil.nc');
});

test('jobExtraText: defter satırı', () => {
  assert.equal(jobExtraText(4, 1.15), '× 4 · 1,15°');
  assert.equal(jobExtraText(4, 0), '× 4');
  assert.equal(jobExtraText(1, -0.5), '-0,50°');
  assert.equal(jobExtraText(1, 0), '');
  assert.equal(jobExtraText(undefined, undefined), '');
});

test('precheck: açı unknown (WCO okunmadı) → kırmızı "iş sıfırı okunuyor"', () => {
  const r = precheck({ ...okInput(), angle: { state: 'unknown', deg: 0.8 } });
  assert.equal(item(r, 'angle').ok, false);
  assert.equal(item(r, 'angle').text, 'Sac açısı: iş sıfırı okunuyor');
});

test('precheck: köşe seçimi açı ölçümüyle aynı değil → kırmızı madde; yoksa madde yok', () => {
  const r = precheck({ ...okInput(), angle: { state: 'ok', deg: 0.5 }, cornerMismatch: true });
  assert.deepEqual(item(r, 'corner'), { id: 'corner', ok: false, text: 'Köşe seçimi açı ölçümüyle aynı değil' });
  assert.equal(item(precheck({ ...okInput(), angle: { state: 'ok', deg: 0.5 } }), 'corner'), undefined);
});

test('precheck: açı unknown iken bağlı değilse "bağlantı bekleniyor"', () => {
  const off = precheck({ ...okInput(), status: { connected: false, live: false, state: null }, angle: { state: 'unknown', deg: 1 } });
  assert.equal(item(off, 'angle').text, 'Sac açısı: bağlantı bekleniyor');
  const on = precheck({ ...okInput(), angle: { state: 'unknown', deg: 1 } });
  assert.equal(item(on, 'angle').text, 'Sac açısı: iş sıfırı okunuyor');
});

test('jobPill: yarım kalan kuru kesimde etiket yok; gerçek kesimde YARIM KALDI dokunulabilir', async () => {
  const { jobPill } = await import('../www/js/job/precheck.js');
  const real = { state: 'interrupted', log: { entry: { meta: {} } } };
  const dry = { state: 'interrupted', log: { entry: { meta: { dryRun: true } } } };
  assert.deepEqual(jobPill(real), { text: 'YARIM KALDI', cls: 'err', tap: true });
  assert.equal(jobPill(dry).text, '');
  assert.equal(jobPill({ state: 'interrupted' }).text, 'YARIM KALDI'); // kayıt okunamadıysa gerçek sayılır
  assert.deepEqual(jobPill({ state: 'running', linkLost: false }), { text: 'KESİYOR', cls: 'ok', tap: false });
  assert.equal(jobPill({ state: 'running', linkLost: true }).cls, 'err');
  assert.equal(jobPill({ state: 'uploading' }, 40).text, 'Yükleme %40');
  for (const st of ['idle', 'done']) assert.equal(jobPill({ state: st }).text, '');
  assert.equal(jobPill(null).text, '');
});
