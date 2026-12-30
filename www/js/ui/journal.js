// Defter ekranı: her kesim (tarih, dosya, sonuç, değişen değerler, süre); amper ve not düzenleme;
// "Bu ayarlarla tekrar kes" (aynı adlı dosya depoda varsa açar ve ayar değişikliklerini uygular).
import { h, toast, askForm, askConfirm } from './dom.js';
import { eventText, eventTime } from '../job/blackbox.js';
import { editsSummary, reasonText, fmtDuration, jobExtraText } from '../job/precheck.js';

const PAGE = 40;
const p2 = (n) => String(n).padStart(2, '0');
const when = (t) => {
  if (!Number.isFinite(t)) return '—';
  const d = new Date(t);
  return `${p2(d.getDate())}.${p2(d.getMonth() + 1)}.${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
};

// Sonuç metni ve rengi
export function resultLabel(e) {
  if (e.result === 'done') return [e.markedDone ? 'Tamam (elle)' : 'Tamam', 'ok'];
  if (e.result == null) return ['Sürüyor / bilinmiyor', 'warn'];
  return [`Yarım: ${reasonText(e.result)}${e.resumed ? ' → devam edildi' : ''}`, e.resumed ? 'warn' : 'err'];
}

export function renderJournal(root, app) {
  let shown = PAGE;
  let box = false; // kara kutu görünümü açık mı
  const list = h('div', { class: 'list' });
  root.append(list);

  function events() {
    try { return app.blackbox.list(); } catch { return []; }
  }

  // Kara kutu: kart olayları (kopma, yeniden başlama, çökme izi, alarm), yeni üstte
  function drawBox() {
    const all = events();
    const rows = [h('div', { class: 'jactions' },
      h('button', { class: 'btn', onclick: () => { app.fb?.press(); box = false; draw(); } }, '‹ Kesimler'),
      h('button', { class: 'btn', disabled: !all.length, onclick: clearBox }, 'Temizle'))];
    if (!all.length) rows.push(h('p', { class: 'empty' }, 'Kara kutu boş: bağlantı kopması, kartın yeniden başlaması ve alarmlar burada saatiyle kaydedilir.'));
    for (const e of all.slice(0, 200)) {
      const [title, detail, cls] = eventText(e);
      rows.push(h('div', { class: 'jentry' },
        h('div', { class: 'jhead' },
          h('span', { class: 'row-title' }, title),
          h('span', { class: 'pill ' + (cls || 'off') }, eventTime(e.t))),
        detail ? h('span', { class: 'small' }, detail) : null));
    }
    list.replaceChildren(...rows);
  }

  async function clearBox() {
    app.fb?.press();
    if (!(await askConfirm('Kara kutu', 'Bütün olay kayıtları silinsin mi?', 'Sil', true))) return;
    app.blackbox.clear();
    draw();
  }

  function entries() {
    try { return app.journal.list(); } catch { return []; }
  }

  function draw() {
    if (box) { drawBox(); return; }
    const all = entries();
    const toBox = h('button', { class: 'btn wide', onclick: () => { app.fb?.press(); box = true; draw(); } }, `Kara kutu: kart olayları (${events().length})`);
    if (!all.length) {
      list.replaceChildren(toBox, h('p', { class: 'empty' }, 'Defter boş: her kesim burada kaydedilir.'));
      return;
    }
    const rows = [toBox, ...all.slice(0, shown).map((e) => {
      const [rt, rc] = resultLabel(e);
      const dur = Number.isFinite(e.endedAt) && Number.isFinite(e.startedAt) ? fmtDuration((e.endedAt - e.startedAt) / 1000) : null;
      const info = [when(e.startedAt), dur].filter(Boolean).join(' · ');
      const extra = [e.amps ? `${e.amps} A` : null, e.note || null].filter(Boolean).join(' · ');
      const jobx = jobExtraText(e.nestCount, e.angle); // "× 4 · 1,15°"
      return h('div', { class: 'jentry' },
        h('div', { class: 'jhead' },
          h('span', { class: 'row-title' }, (e.fileName || '(adsız)') + (jobx ? ' ' + jobx : '')),
          h('span', { class: 'pill ' + rc }, rt)),
        h('span', { class: 'small' }, info + (e.resumeOf ? ' · devam kesimi' : '')),
        h('span', { class: 'jedits' }, editsSummary(e.edits)),
        extra ? h('span', { class: 'jnote' }, extra) : null,
        h('div', { class: 'jactions' },
          h('button', { class: 'btn', onclick: () => editNote(e) }, 'Amper / not'),
          h('button', { class: 'btn primary', disabled: app.busy, onclick: () => again(e) }, 'Bu ayarlarla tekrar kes')));
    })];
    if (all.length > shown) {
      rows.push(h('button', { class: 'btn wide', onclick: () => { shown += PAGE; draw(); } }, `Daha eski kayıtlar (${all.length - shown})`));
    }
    list.replaceChildren(...rows);
  }

  async function editNote(e) {
    app.fb?.press();
    const v = await askForm({
      title: e.fileName || 'Kesim',
      fields: [
        { name: 'amps', label: 'Amper', value: e.amps ?? '', inputmode: 'decimal', placeholder: '60' },
        { name: 'note', label: 'Not', value: e.note ?? '', placeholder: 'Çapaksız, alt kenar temiz…' },
      ],
    });
    if (!v) return;
    try {
      app.journal.update(e.id, { amps: v.amps.replace(',', '.'), note: v.note });
      toast('Kaydedildi', 'ok');
    } catch (err) {
      toast(err?.message || 'Defter kaydedilemedi', 'err');
    }
    draw();
  }

  function again(e) {
    app.fb?.press();
    if (app.busy) { toast('Kesim sürerken dosya değiştirilemez', 'err'); return; }
    const text = app.store.loadFile(e.fileName);
    if (text == null) { toast(`"${e.fileName}" depoda yok: Dosyalar sekmesinden yeniden açın`, 'err'); return; }
    if (!app.openFile(e.fileName, text)) return;
    const edits = e.edits && typeof e.edits === 'object' && !Array.isArray(e.edits) ? e.edits : {};
    try { app.setEdits(structuredClone(edits), { force: true }); } catch { app.setEdits({}, { force: true }); }
    // adet geri yüklenir; sac açısı yüklenmez (iş sıfırına bağlıdır)
    if (Number.isFinite(e.nestCount) && e.nestCount > 1) app.setNest({ count: e.nestCount });
    const want = editsSummary(edits) !== 'Değişiklik yok';
    if (want && !(app.output?.changes.length)) toast('Kayıttaki ayarlar bu dosyaya uymadı (dosya değişmiş olabilir)', 'err');
    else toast(want ? 'Dosya açıldı, ayarlar uygulandı' : 'Dosya açıldı', 'ok');
    app.layout.select('params');
  }

  const onChange = () => draw();
  // kara kutu olayı: yalnız kara kutu görünümü açıkken yeniden çizilir (kesim listesi boşuna yenilenmez)
  const onBox = () => { if (box) draw(); };
  app.addEventListener('journal', onChange);
  app.addEventListener('busy', onChange);
  app.addEventListener('blackbox', onBox);
  draw();
  return () => { app.removeEventListener('journal', onChange); app.removeEventListener('busy', onChange); app.removeEventListener('blackbox', onBox); };
}
