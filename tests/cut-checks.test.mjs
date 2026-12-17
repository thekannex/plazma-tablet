// Kes sekmesindeki kısa ön kontrol listesinin ayrımı (M8 küçük ekranı için)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSummary } from '../www/js/ui/tab-cut.js';

test('geçen kontroller toplanır, geçmeyen ve bilgi satırları ayrı kalır', () => {
  const items = [
    { ok: true, text: 'Makine bağlı' },
    { ok: false, text: 'Home yapılmadı' },
    { ok: true, text: 'Batarya' },
    { ok: true, info: true, text: 'Bütün kontürler tanındı' },
  ];
  const { passed, shown } = checkSummary(items);
  assert.deepEqual(passed.map((x) => x.text), ['Makine bağlı', 'Batarya']);
  assert.deepEqual(shown.map((x) => x.text), ['Home yapılmadı', 'Bütün kontürler tanındı']);
});

test('hepsi geçince gösterilecek tek tek satır kalmaz', () => {
  const { passed, shown } = checkSummary([{ ok: true, text: 'a' }, { ok: true, text: 'b' }]);
  assert.equal(passed.length, 2);
  assert.equal(shown.length, 0);
});
