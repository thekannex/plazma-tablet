// Reçete tablosu: malzemeye bağlı dört kesim ayarı (delme yüksekliği / süresi, kesim yüksekliği / hızı)
// ve güç kaynağı amperi (yalnız hatırlatma). Reçete Ayarlar düzenlemelerini doldurur; G-code'a doğrudan yazmaz.
// Saf kısımlar (defaultRecipes, validateRecipe, recipeWarning, recipeEdits, recipeChanges, cleanRecipes,
// recipeLabel, parseRecipeForm) Node'da test edilir.
import { h, toast, askConfirm, askChoice, askForm } from './dom.js';
import { PARAM_LABELS, findParams, formatNumber } from '../gcode/params.js';
import { setParamEdit, setFeedPercent, effectiveValue, parseNum } from './tab-params.js';
import { newId } from '../store.js';
import {
  parseVolts, VOLT_MIN, VOLT_MAX, CAL_FILE, CAL_SHAPES, CAL_LENGTH, calText, parseCalLength, zSwing, swingText, calPoints,
} from '../gcode/thc-cal.js';

export const RECIPE_KINDS = ['pierceZ', 'pierceDelay', 'cutZ', 'cutFeed'];

const START_NOTE = 'Prob F300 / kafa ofseti −2.3 ile denendi; o ayarda yazılan Z1 gerçekte ≈0,65 mm idi. '
  + 'Prob F60 / ofset −2 ile aynı Z1 ≈0,9 mm olur.';

export function defaultRecipes() {
  return [{
    id: newId(), name: '4 mm siyah sac (başlangıç)', amps: 58,
    pierceZ: 2, pierceDelay: 0.5, cutZ: 1, cutFeed: 2500, note: START_NOTE,
  }];
}

const fin = (n) => typeof n === 'number' && Number.isFinite(n);

// Geçerliyse null, değilse kullanıcıya gösterilecek Türkçe metin
export function validateRecipe(r) {
  if (!r || typeof r.name !== 'string' || !r.name.trim()) return 'Ad boş bırakılamaz';
  if (!fin(r.amps) || r.amps < 10 || r.amps > 200) return 'Amper 10 ile 200 arasında olmalı';
  if (!fin(r.pierceZ) || r.pierceZ <= 0) return 'Delme yüksekliği sıfırdan büyük olmalı';
  if (!fin(r.pierceDelay) || r.pierceDelay < 0 || r.pierceDelay > 10) return 'Delme süresi 0 ile 10 s arasında olmalı';
  if (!fin(r.cutZ) || r.cutZ <= 0) return 'Kesim yüksekliği sıfırdan büyük olmalı';
  if (!fin(r.cutFeed) || r.cutFeed <= 0) return 'Kesim hızı sıfırdan büyük olmalı';
  // volts: THC hedef voltajı (THC kalibrasyonunda Nano'da okunan değer); yoksa alan hiç bulunmaz
  if (r.volts != null && (!fin(r.volts) || r.volts < VOLT_MIN || r.volts > VOLT_MAX)) return `THC hedef voltajı ${VOLT_MIN} ile ${VOLT_MAX} V arasında olmalı`;
  return null;
}

// Kaydı engellemeyen uyarı
export function recipeWarning(r) {
  if (r.pierceZ < r.cutZ) return 'Delme yüksekliği kesim yüksekliğinden düşük: delme sıçraması memeye çarpar';
  return null;
}

// groups: findParams gruplarını, edits: mevcut Ayarlar düzenlemeleri. Yeni düzenleme nesnesi döner.
// Yükseklik ve süre dosyadaki her değerde reçeteye eşitlenir; kesim hızlarında en yüksek değer reçete hızına
// çekilir, diğerleri aynı oranda (delik yavaşlaması korunur). Eski % oranı kalkar. Makine ayarlarına dokunulmaz.
export function recipeEdits(groups, edits, recipe) {
  let out = setFeedPercent(edits ?? {}, null);
  for (const kind of RECIPE_KINDS) {
    const list = groups[kind] ?? [];
    if (!list.length) continue;
    const max = Math.max(...list.map((g) => g.value));
    for (const g of list) {
      const nv = kind === 'cutFeed' && max > 0 ? Math.round((g.value * recipe.cutFeed) / max) : recipe[kind];
      out = setParamEdit(out, kind, g.value, nv);
    }
  }
  return out;
}

// Onay penceresi için: değişen her ayar bir satır ("Kesim hızı: 1000 → 1667, 1500 → 2500")
export function recipeChanges(groups, edits, recipe) {
  const next = recipeEdits(groups, edits, recipe);
  const lines = [];
  for (const kind of RECIPE_KINDS) {
    const parts = [];
    for (const g of groups[kind] ?? []) {
      const a = effectiveValue(kind, g.value, edits);
      const b = effectiveValue(kind, g.value, next);
      if (a !== b) parts.push(`${formatNumber(a)} → ${formatNumber(b)}`);
    }
    if (parts.length) lines.push(`${PARAM_LABELS[kind]}: ${parts.join(', ')}`);
  }
  return lines;
}

// Depodan okunan listeyi süzer; dizi değilse null (hazır kayıt üretilsin)
export function cleanRecipes(v) {
  if (!Array.isArray(v)) return null;
  return v.filter((r) => r && typeof r.id === 'string' && validateRecipe(r) === null);
}

export const recipeLabel = (r) => `${r.name} · ${formatNumber(r.amps)} A`;

// askForm değerlerinden reçete: { recipe, error }
export function parseRecipeForm(v, id) {
  const recipe = {
    id, name: String(v.name ?? '').trim(), amps: parseNum(v.amps),
    pierceZ: parseNum(v.pierceZ), pierceDelay: parseNum(v.pierceDelay),
    cutZ: parseNum(v.cutZ), cutFeed: parseNum(v.cutFeed), note: String(v.note ?? '').trim(),
  };
  const volts = parseVolts(v.volts);
  if (volts === null) return { recipe, error: `THC hedef voltajı ${VOLT_MIN} ile ${VOLT_MAX} V arasında olmalı` };
  if (volts !== undefined) recipe.volts = volts;
  return { recipe, error: validateRecipe(recipe) };
}

// --- THC kalibrasyonu ---

// Kesim bitti penceresi (attachJobHooks çağırır): Z özeti gösterilir, Nano'da okunan voltaj reçeteye yazılır.
// cal: { recipeId, shape, length } (kesim kaydının meta'sından), samples: kesim kaydı örnekleri
export async function thcCalResult(app, cal, samples) {
  const r = app.store.recipes().find((x) => x.id === cal.recipeId);
  const sw = zSwing(samples, { start: calPoints(cal.shape, cal.length)[0] });
  const body = `${swingText(sw, r?.cutZ ?? 0)}\n\nNano KALİBRE MODU'ndaysa ekranında ölçülen ortalama voltaj yazar: SEÇ ile Nano'ya kaydedin, aynı değeri buraya da yazın. Doğrulama kesimiyse alanı boş bırakın.`;
  if (!r) { await askConfirm('THC kalibrasyon kesimi bitti', `${swingText(sw, 0)}\n\nReçete bulunamadı, voltaj kaydedilemez.`, 'Tamam'); return; }
  let value = r.volts != null ? formatNumber(r.volts).replace('.', ',') : '';
  for (;;) {
    const got = await askForm({
      title: `THC kalibrasyon: ${r.name}`, text: body, okText: 'Kaydet',
      fields: [{ name: 'volts', label: `Hedef voltaj (V, ${VOLT_MIN}–${VOLT_MAX})`, value, inputmode: 'decimal' }],
    });
    if (!got) return;
    value = got.volts;
    const v = parseVolts(got.volts);
    if (v === null) { toast(`Voltaj ${VOLT_MIN} ile ${VOLT_MAX} arasında olmalı`, 'err'); continue; }
    if (v === undefined) return;
    try {
      app.store.saveRecipes(app.store.recipes().map((x) => (x.id === r.id ? { ...x, volts: v } : x)));
      toast(`${r.name}: THC hedef ${formatNumber(v)} V kaydedildi`, 'ok');
    } catch (e) { toast(e.message, 'err'); }
    return;
  }
}

// --- arayüz ---

const FORM_FIELDS = [
  ['name', 'Ad (ör. 4 mm siyah sac)', 'text'],
  ['amps', 'Güç kaynağı (A)', 'decimal'],
  ['pierceZ', PARAM_LABELS.pierceZ, 'decimal'],
  ['pierceDelay', PARAM_LABELS.pierceDelay, 'decimal'],
  ['cutZ', PARAM_LABELS.cutZ, 'decimal'],
  ['cutFeed', PARAM_LABELS.cutFeed, 'decimal'],
  ['volts', 'THC hedef voltajı (V, boş olabilir)', 'decimal'],
  ['note', 'Not', 'text'],
];

// Form hatalıysa aynı değerlerle yeniden açılır; vazgeçilirse null
async function editRecipe(start, title) {
  let values = Object.fromEntries(FORM_FIELDS.map(([k]) => [k, start?.[k] == null ? '' : (typeof start[k] === 'number' ? formatNumber(start[k]).replace('.', ',') : start[k])]));
  for (;;) {
    const got = await askForm({
      title,
      fields: FORM_FIELDS.map(([name, label, im]) => ({ name, label, value: values[name], inputmode: im === 'decimal' ? 'decimal' : undefined })),
    });
    if (!got) return null;
    values = got;
    const { recipe, error } = parseRecipeForm(got, start?.id ?? newId());
    if (error) { toast(error, 'err'); continue; }
    const warn = recipeWarning(recipe);
    if (warn && !(await askConfirm('Emin misiniz?', `${warn}.\n\nYine de kaydedilsin mi?`, 'Kaydet'))) continue;
    return recipe;
  }
}

// Ayarlar sekmesinin üst kutusu. app: { store, file, program, edits, setEdits, busy, appliedRecipe, fb }
// Dönen { el, refresh } — refresh meşgul durumunu ve seçimi günceller.
export function recipeBar(app) {
  const sel = h('select', { class: 'rsel', 'aria-label': 'Reçete' });
  const amps = h('p', { class: 'ramps' });
  const note = h('p', { class: 'muted rnote' });
  const applyBtn = h('button', { class: 'btn primary', onclick: () => apply() }, 'Uygula');
  const editBtn = h('button', { class: 'btn', onclick: () => manage() }, 'Düzenle');
  const calBtn = h('button', { class: 'btn', onclick: () => calibrate() }, 'THC kalibrasyon yolu hazırla');

  const list = () => app.store.recipes();
  const selected = () => list().find((r) => r.id === sel.value) ?? null;

  function fill() {
    const rs = list();
    const want = sel.value || app.store.getSettings().recipeId;
    sel.replaceChildren(...rs.map((r) => h('option', { value: r.id }, r.name)));
    if (!rs.length) sel.append(h('option', { value: '' }, 'Reçete yok — Düzenle ile ekleyin'));
    if (rs.some((r) => r.id === want)) sel.value = want;
    show();
  }
  function show() {
    const r = selected();
    amps.textContent = r ? `Güç kaynağı: ${formatNumber(r.amps)} A${r.volts != null ? ` · THC hedef: ${formatNumber(r.volts)} V` : ''}` : '';
    amps.style.visibility = r ? '' : 'hidden';
    note.textContent = r?.note ?? '';
    note.hidden = !r?.note;
    refresh();
  }
  function refresh() {
    applyBtn.disabled = app.busy || !selected() || !app.program;
    editBtn.disabled = app.busy;
    calBtn.disabled = app.busy || !selected();
    sel.disabled = app.busy;
  }
  sel.addEventListener('change', () => {
    app.store.saveSettings({ ...app.store.getSettings(), recipeId: sel.value });
    show();
  });

  async function apply() {
    const r = selected();
    if (!r || !app.program || app.busy) return;
    app.fb?.press();
    const { groups } = findParams(app.file.text, app.program);
    const lines = recipeChanges(groups, app.edits, r);
    const body = (lines.length ? lines.join('\n') : 'Dosyadaki değerler zaten bu reçeteyle aynı.')
      + `\n\nGüç kaynağını ${formatNumber(r.amps)} A'ya ayarlamayı unutmayın.`;
    if (!(await askConfirm(`Reçete: ${r.name}`, body, 'Uygula'))) return;
    if (app.busy) { toast('Kesim sürerken ayar değişmez', 'err'); return; }
    app.setEdits(recipeEdits(groups, app.edits, r), { force: true });
    app.appliedRecipe = { name: r.name, amps: r.amps };
    toast(`${r.name} uygulandı`);
  }

  // Seçili reçeteden test yolunu üretip dosya olarak açar; kesim Kesim sekmesinden, bütün ön kontrollerle başlar
  async function calibrate() {
    const r = selected();
    if (!r || app.busy) return;
    app.fb?.press();
    const shape = await askChoice('THC kalibrasyon yolu', [
      { label: 'Düz çizgi (hedef voltajı ölçmek için)', value: 'line' },
      { label: 'Kare (köşelerde THC davranışını görmek için)', value: 'square' },
    ], `${recipeLabel(r)} · F${formatNumber(r.cutFeed)} · kesim Z${formatNumber(r.cutZ)}`);
    if (!shape) return;
    const lim = CAL_LENGTH[shape];
    let value = String(lim.def);
    let length = null;
    while (length === null) {
      const got = await askForm({
        title: CAL_SHAPES[shape], okText: 'Hazırla',
        text: 'Yol sacın sağ ön köşesinden 5 mm içeride başlar, X− yönünde (kare ayrıca Y+ yönünde) ilerler. Hurda sac kullanın.',
        fields: [{ name: 'len', label: `${shape === 'square' ? 'Kenar' : 'Uzunluk'} (mm, ${lim.min}–${lim.max})`, value, inputmode: 'decimal', required: true }],
      });
      if (!got) return;
      value = got.len;
      length = parseCalLength(shape, got.len);
      if (length === null) toast(`${lim.min} ile ${lim.max} mm arasında olmalı`, 'err');
    }
    if (app.busy) { toast('Kesim sürerken dosya değiştirilemez', 'err'); return; }
    if (!app.openFile(CAL_FILE, calText({ recipe: r, shape, length }))) return;
    app.thcCal = { recipeId: r.id, shape, length };
    app.appliedRecipe = { name: r.name, amps: r.amps };
    await askConfirm('Yol hazır', [
      `1. Güç kaynağını ${formatNumber(r.amps)} A'ya ayarlayın.`,
      '2. Torcu sacın sağ ön köşesine götürüp XY sıfırlayın.',
      "3. Hedef voltajı ölçmek için: Nano'yu KALİBRE MODU'na alın (OLED menüsünün son ögesi). THC kapalı kalır, Nano ortalama voltajı ölçer.",
      '   Doğrulama için: Nano normal modda (THC açık) kalsın.',
      '4. Kesim sekmesinden önce Kuru kesim, sonra Başlat.',
      '5. Kesim bitince açılan pencereye Nano\'da okunan voltajı yazın.',
    ].join('\n'), 'Tamam');
  }

  async function manage() {
    app.fb?.press();
    const rs = list();
    const pick = await askChoice('Reçeteler', [
      ...rs.map((r) => ({ label: recipeLabel(r), value: r.id })),
      { label: '+ Yeni reçete', value: '__new' },
    ]);
    if (!pick) return;
    if (pick === '__new') {
      const r = await editRecipe(null, 'Yeni reçete');
      if (r) save([...list(), r], r.id);
      return;
    }
    const r = rs.find((x) => x.id === pick);
    if (!r) return;
    const act = await askChoice(r.name, [
      { label: 'Düzelt', value: 'edit' },
      { label: 'Sil', value: 'del', danger: true },
    ]);
    if (act === 'edit') {
      const nr = await editRecipe(r, 'Reçeteyi düzelt');
      if (nr) save(list().map((x) => (x.id === nr.id ? nr : x)), nr.id);
    } else if (act === 'del') {
      if (await askConfirm('Reçete silinsin mi?', `${recipeLabel(r)} silinecek. Bu geri alınamaz.`, 'Sil', true)) {
        save(list().filter((x) => x.id !== r.id), null);
      }
    }
  }

  function save(next, selectId) {
    try { app.store.saveRecipes(next); } catch (e) { toast(e.message, 'err'); return; }
    if (selectId) {
      sel.value = '';
      app.store.saveSettings({ ...app.store.getSettings(), recipeId: selectId });
    }
    fill();
  }

  const el = h('section', { class: 'pgroup recipe' },
    h('h3', {}, 'Reçete'),
    sel,
    h('div', { class: 'rrow' }, amps, applyBtn, editBtn),
    note,
    calBtn);
  fill();
  return { el, refresh };
}
