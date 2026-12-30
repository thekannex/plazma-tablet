import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  defaultRecipes, validateRecipe, recipeWarning, recipeEdits, recipeChanges, cleanRecipes, recipeLabel, parseRecipeForm,
} from '../www/js/ui/recipes.js';
import { paramModel } from '../www/js/ui/tab-params.js';
import { interpret } from '../www/js/gcode/interp.js';
import { findParams, applyParams } from '../www/js/gcode/params.js';
import { createStore } from '../www/js/store.js';

const text = readFileSync(new URL('./fixtures/delik-testi.gcode', import.meta.url), 'utf8');
const program = interpret(text);
const { groups } = findParams(text, program);
const cur = (edits, kind) => paramModel(groups, edits).find((g) => g.kind === kind).rows.map((r) => r.current);

const R = { id: 'a', name: '4 mm', amps: 58, pierceZ: 2, pierceDelay: 0.5, cutZ: 1, cutFeed: 2500, note: '' };

test('defaultRecipes: tek başlangıç reçetesi, 58 A F2500 Z2/0,5 s Z1, prob notlu ve geçerli', () => {
  const [r, ...rest] = defaultRecipes();
  assert.equal(rest.length, 0);
  assert.match(r.name, /4 mm/);
  assert.deepEqual([r.amps, r.cutFeed, r.pierceZ, r.pierceDelay, r.cutZ], [58, 2500, 2, 0.5, 1]);
  assert.match(r.note, /F300/);
  assert.equal(validateRecipe(r), null);
  assert.ok(r.id);
});

test('validateRecipe: boş ad, sınır dışı amper, sıfır hız / yükseklik, eksi ya da uzun süre reddedilir', () => {
  assert.equal(validateRecipe(R), null);
  assert.match(validateRecipe({ ...R, name: '  ' }), /Ad/);
  assert.match(validateRecipe({ ...R, amps: 5 }), /Amper/);
  assert.match(validateRecipe({ ...R, amps: 250 }), /Amper/);
  assert.match(validateRecipe({ ...R, cutFeed: 0 }), /Kesim hızı/);
  assert.match(validateRecipe({ ...R, cutZ: 0 }), /Kesim yüksekliği/);
  assert.match(validateRecipe({ ...R, pierceZ: -1 }), /Delme yüksekliği/);
  assert.match(validateRecipe({ ...R, pierceDelay: -0.1 }), /Delme süresi/);
  assert.match(validateRecipe({ ...R, pierceDelay: 11 }), /Delme süresi/);
  assert.match(validateRecipe({ ...R, cutFeed: NaN }), /Kesim hızı/);
  assert.equal(validateRecipe({ ...R, pierceDelay: 0 }), null);
});

test('recipeWarning: delme yüksekliği kesim yüksekliğinden düşükse uyarır', () => {
  assert.equal(recipeWarning(R), null);
  assert.match(recipeWarning({ ...R, pierceZ: 0.8 }), /Delme yüksekliği/);
});

test('recipeEdits: yükseklik ve süre eşitlenir, hızlar en yüksek hıza göre oranlanır', () => {
  const e = recipeEdits(groups, {}, R);
  assert.deepEqual(cur(e, 'pierceZ'), [2]);
  assert.deepEqual(cur(e, 'pierceDelay'), [0.5]);
  assert.deepEqual(cur(e, 'cutZ'), [1]);
  // 1000 / 1250 / 1500 → en yüksek 2500 olur: 1667 / 2083 / 2500
  assert.deepEqual(cur(e, 'cutFeed'), [1667, 2083, 2500]);
  // makine ayarlarına dokunulmaz
  assert.deepEqual(cur(e, 'safeZ'), [10]);
  assert.deepEqual(cur(e, 'probeFeed'), [300]);
  assert.deepEqual(cur(e, 'headOffset'), [-2.3]);
  const out = applyParams(text, program, e);
  assert.ok(out.changes.length > 0);
  const moves = out.text.split('\n').filter((l) => /^G[0-3]\b/.test(l)).join('\n');
  assert.ok(!/F1500\b/.test(moves));
  assert.match(moves, /F2500\b/);
});

test('recipeEdits: önceki % oranı ve elle düzenlemeler reçeteyle değişir, makine ayarı düzenlemesi kalır', () => {
  const before = { cutFeedPercent: 80, cutFeed: { 1000: 900 }, safeZ: { 10: 12 }, cutZ: { 1.5: 1.7 } };
  const e = recipeEdits(groups, before, R);
  assert.equal(e.cutFeedPercent, undefined);
  assert.deepEqual(cur(e, 'cutFeed'), [1667, 2083, 2500]);
  assert.deepEqual(cur(e, 'cutZ'), [1]);
  assert.deepEqual(cur(e, 'safeZ'), [12]);
  assert.deepEqual(before.cutFeedPercent, 80); // girdi değişmez
});

test('recipeEdits: dosyadaki değer zaten reçeteyle aynıysa kayıt açılmaz', () => {
  const e = recipeEdits(groups, {}, { ...R, pierceZ: 3.8, pierceDelay: 1.5, cutZ: 1.5, cutFeed: 1500 });
  assert.deepEqual(e, {});
});

test('recipeEdits: dosyada bulunmayan ayar atlanır', () => {
  const g = { ...groups, pierceDelay: [], cutFeed: [] };
  const e = recipeEdits(g, {}, R);
  assert.equal(e.pierceDelay, undefined);
  assert.equal(e.cutFeed, undefined);
  assert.deepEqual(e.cutZ, { 1.5: 1 });
});

test('recipeChanges: onay penceresi için eski → yeni satırları, yalnız değişenler', () => {
  const lines = recipeChanges(groups, {}, R);
  assert.deepEqual(lines, [
    'Delme yüksekliği: 3.8 → 2',
    'Delme süresi (s): 1.5 → 0.5',
    'Kesim yüksekliği: 1.5 → 1',
    'Kesim hızı: 1000 → 1667, 1250 → 2083, 1500 → 2500',
  ]);
  assert.deepEqual(recipeChanges(groups, {}, { ...R, pierceZ: 3.8, pierceDelay: 1.5, cutZ: 1.5, cutFeed: 1500 }), []);
});

test('cleanRecipes: bozuk kayıtlar atılır, dizi değilse null', () => {
  assert.equal(cleanRecipes(null), null);
  assert.equal(cleanRecipes({}), null);
  const list = cleanRecipes([R, { ...R, id: 'b', cutFeed: 'x' }, null, { ...R, id: 'c', name: '' }]);
  assert.deepEqual(list.map((r) => r.id), ['a']);
  assert.deepEqual(cleanRecipes([]), []);
});

test('recipeLabel: ad ve amper', () => {
  assert.equal(recipeLabel(R), '4 mm · 58 A');
});

test('parseRecipeForm: virgüllü sayılar okunur, hata metni döner', () => {
  const ok = parseRecipeForm({ name: ' 3 mm ', amps: '45', pierceZ: '3,8', pierceDelay: '1,5', cutZ: '1,5', cutFeed: '1900', note: ' x ' }, 'id1');
  assert.deepEqual(ok.recipe, { id: 'id1', name: '3 mm', amps: 45, pierceZ: 3.8, pierceDelay: 1.5, cutZ: 1.5, cutFeed: 1900, note: 'x' });
  assert.equal(ok.error, null);
  const bad = parseRecipeForm({ name: '3 mm', amps: '45', pierceZ: 'abc', pierceDelay: '1', cutZ: '1', cutFeed: '1900', note: '' }, 'id1');
  assert.match(bad.error, /Delme yüksekliği/);
});

class MemStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

test('store: ilk okumada başlangıç reçetesi kaydedilir, kaydet / oku çalışır, boş liste korunur', () => {
  const s = new MemStorage();
  const st = createStore(s);
  const first = st.recipes();
  assert.equal(first.length, 1);
  assert.equal(st.recipes()[0].id, first[0].id); // kimlik sabit
  st.saveRecipes([R]);
  assert.deepEqual(createStore(s).recipes(), [R]);
  st.saveRecipes([]);
  assert.deepEqual(createStore(s).recipes(), []);
});

test('reçetede THC hedef voltajı: isteğe bağlı, 30–170 V; boş bırakılırsa alan yok', () => {
  const base = { name: 'x', amps: '58', pierceZ: '2', pierceDelay: '0,5', cutZ: '1', cutFeed: '2500', note: '' };
  const a = parseRecipeForm({ ...base, volts: '' }, 'id1');
  assert.equal(a.error, null);
  assert.equal('volts' in a.recipe, false);
  const b = parseRecipeForm({ ...base, volts: '44,5' }, 'id1');
  assert.equal(b.error, null);
  assert.equal(b.recipe.volts, 44.5);
  assert.match(parseRecipeForm({ ...base, volts: '20' }, 'id1').error, /THC hedef voltajı/);
  assert.match(validateRecipe({ ...b.recipe, volts: 500 }), /THC hedef voltajı/);
  assert.deepEqual(cleanRecipes([b.recipe]), [b.recipe]);
});
