import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMacroLines, needsConfirm, MacroRunner } from '../www/js/macros/macros.js';

test('parseMacroLines strips comments and blanks', () => {
  assert.deepEqual(parseMacroLines('G38.2 Z-20 F50 ; prob\n\n(yorum)\nG92 Z0\n'), ['G38.2 Z-20 F50', 'G92 Z0']);
  assert.deepEqual(parseMacroLines('G0 X1 (ara) Y2\r\n  $H  '), ['G0 X1  Y2', '$H']);
  assert.deepEqual(parseMacroLines(''), []);
});

test('needsConfirm cases', () => {
  const cases = {
    'S1000M3': true, 'm03 s500': true, 'M4': true, 'G0 X0\nM3 S100': true,
    'M30': false, 'M5': false, '; M3 yorum': false, 'G0 X0 (M3)': false, 'G0 X10': false, 'M35': false,
    'M 3': true, 'm 03 s200': true, 'G0 X1 M 4': true, 'M 30': false, 'M 5': false,
  };
  for (const [text, expected] of Object.entries(cases)) assert.equal(needsConfirm(text), expected, text);
});

function harness() {
  const sent = [];
  const r = new MacroRunner({ sendLine: (l) => sent.push(l) });
  return { sent, r };
}
const tick = () => new Promise((res) => setImmediate(res));

test('runner sends next line only after ok', async () => {
  const { sent, r } = harness();
  const p = r.run(['G0 X1', 'G0 X2']);
  assert.deepEqual(sent, ['G0 X1']);
  assert.equal(r.running, true);
  r.onLine({ type: 'status' });
  await tick();
  assert.deepEqual(sent, ['G0 X1']);
  r.onLine({ type: 'ok' });
  await tick();
  assert.deepEqual(sent, ['G0 X1', 'G0 X2']);
  r.onLine({ type: 'ok' });
  assert.deepEqual(await p, { ok: true });
  assert.equal(r.running, false);
});

test('runner stops on error', async () => {
  const { sent, r } = harness();
  const p = r.run(['G1 X', 'G0 X2']);
  r.onLine({ type: 'error', code: 20 });
  assert.deepEqual(await p, { ok: false, error: 'Hata 20', line: 'G1 X' });
  assert.deepEqual(sent, ['G1 X']);
});

test('runner stops on alarm', async () => {
  const { r } = harness();
  const p = r.run(['G38.2 Z-20 F50']);
  r.onLine({ type: 'alarm', code: 4 });
  assert.deepEqual(await p, { ok: false, error: 'ALARM 4: Prob daha başlamadan basılı', line: 'G38.2 Z-20 F50' });
});

test('runner cancel', async () => {
  const { sent, r } = harness();
  const p = r.run(['G0 X1', 'G0 X2']);
  r.cancel();
  assert.deepEqual(await p, { ok: false, error: 'İptal edildi' });
  r.onLine({ type: 'ok' });
  await tick();
  assert.deepEqual(sent, ['G0 X1']);
  assert.equal(r.running, false);
});

test('runner refuses a second run while running', async () => {
  const { r } = harness();
  r.run(['G0 X1']);
  assert.deepEqual(await r.run(['G0 X2']), { ok: false, error: 'Başka bir makro çalışıyor' });
  r.cancel();
});

test('empty macro resolves ok', async () => {
  const { sent, r } = harness();
  assert.deepEqual(await r.run([]), { ok: true });
  assert.equal(sent.length, 0);
});

test('validateMacro: ad ve G-code zorunlu, sınırlar', async () => {
  const { validateMacro } = await import('../www/js/macros/macros.js');
  assert.equal(validateMacro({ name: 'Park', gcode: 'G90 G0 X0 Y0' }), null);
  assert.match(validateMacro({ name: '  ', gcode: 'G0 X0' }), /Ad/);
  assert.match(validateMacro({ name: 'x'.repeat(25), gcode: 'G0 X0' }), /Ad/);
  assert.match(validateMacro({ name: 'Boş', gcode: '; yalnız yorum\n(yorum)' }), /G-code/);
  assert.match(validateMacro({ name: 'Uzun', gcode: Array(51).fill('G0 X0').join('\n') }), /50 satır/);
  assert.match(validateMacro({ name: 'Satır', gcode: 'G0 X' + '1'.repeat(80) }), /80 karakter/);
  // gerçek zamanlı komut karakterleri (?, !, ~, ctrl-x) satır içinde olamaz
  assert.match(validateMacro({ name: 'Kötü', gcode: 'G0 X1 !' }), /karakter/);
  assert.match(validateMacro({ name: 'Kötü', gcode: '?' }), /karakter/);
});

test('upsertMacro / removeMacro: girdiyi değiştirmeden yeni liste döner', async () => {
  const { upsertMacro, removeMacro } = await import('../www/js/macros/macros.js');
  const list = [{ id: 'a', name: 'A', gcode: 'G0 X0' }];
  const added = upsertMacro(list, { id: 'b', name: 'B', gcode: 'M5' });
  assert.deepEqual(added.map((m) => m.id), ['a', 'b']);
  const edited = upsertMacro(added, { id: 'a', name: 'A2', gcode: 'G0 X1' });
  assert.deepEqual(edited.map((m) => m.name), ['A2', 'B']);
  assert.deepEqual(removeMacro(edited, 'a').map((m) => m.id), ['b']);
  assert.equal(list.length, 1);
});

test('hazır makrolar: hepsi geçerli, torcu yalnız "Torç testi" açar (onay ister); missingDefaults yalnız eksikleri verir', async () => {
  const { defaultMacros, missingDefaults } = await import('../www/js/store.js');
  const { validateMacro } = await import('../www/js/macros/macros.js');
  const all = defaultMacros();
  for (const m of all) {
    assert.equal(validateMacro(m), null, m.name);
    assert.equal(needsConfirm(m.gcode), m.name === 'Torç testi', m.name);
  }
  assert.equal(all.find((m) => m.name === 'Torç testi').gcode, 'M3 S1000\nG4 P0.5\nM3 S0');
  assert.ok(all.some((m) => m.gcode === '$HZ'));
  assert.equal(missingDefaults(all).length, 0);
  const some = all.filter((m) => m.name !== 'Torcu en üste çek');
  assert.deepEqual(missingDefaults(some).map((m) => m.name), ['Torcu en üste çek']);
  assert.equal(missingDefaults([]).length, all.length);
});

test('needsConfirm: karttaki dosyayı çalıştıran makro onay ister', () => {
  assert.equal(needsConfirm('$LocalFS/Run=/ic-test.nc'), true);
  assert.equal(needsConfirm('$SD/Run=/sd/a.nc'), true);
  assert.equal(needsConfirm('$H'), false);
});
