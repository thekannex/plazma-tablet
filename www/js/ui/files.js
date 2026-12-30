// Dosyalar sekmesi: güncelleme şeridi, iki kaynak tuşu ve seçili kaynağın listesi, kurulu sürüm.
// "Makinedeki dosyalar" (FluidNC SD kartındaki G-code) sekme açılınca kendiliğinden listelenir;
// "Tabletten aç" tablette kayıtlı dosyaları ve "Başka dosya seç…" tuşunu gösterir.
import { h, toast, askConfirm } from './dom.js';
import { installUpdate } from '../native.js';
import { listSdFiles, readSdFile } from '../fluidnc/sdread.js';

export const ACCEPT = '.nc,.gcode,.ngc,.tap,.txt';
// Android'in dosya seçicisi .gcode/.nc gibi uzantıları tanımaz ve accept verilince bu dosyaları gri gösterip
// seçtirmez. Bu yüzden seçicide süzgeç yok; uzantıyı burada denetliyoruz.
export function isGcodeName(name) {
  const m = /\.([^./\\]+)$/.exec(String(name || '').toLowerCase());
  return !!m && ACCEPT.split(',').includes('.' + m[1]);
}

const kb = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);
const p2 = (n) => String(n).padStart(2, '0');
const when = (t) => {
  const d = new Date(t);
  return `${p2(d.getDate())}.${p2(d.getMonth() + 1)}.${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
};

export function renderFilesTab(root, app) {
  let alive = true;
  const updateBar = h('div', { class: 'update-bar', hidden: true });
  const picker = h('input', { type: 'file', hidden: true });
  // İki kaynak, tek liste: yeşil tuş hangi kaynağın listelendiğini gösterir. Sekme makinedeki dosyalarla açılır.
  let mode = 'sd'; // 'sd' | 'tablet'
  const openBtn = h('button', { class: 'btn srcbtn', onclick: () => { app.fb?.press(); setMode('tablet'); } }, app.kartVersion ? 'Bu cihazdan aç' : 'Tabletten aç');
  const sdBtn = h('button', { class: 'btn srcbtn', onclick: () => { setMode('sd'); loadSdList(); } }, 'Makinedeki dosyalar');
  const pickBtn = h('button', { class: 'btn', onclick: () => { app.fb?.press(); picker.click(); } }, 'Başka dosya seç…');
  const tabletBox = h('div', { class: 'list', hidden: true });
  function setMode(m) {
    mode = m;
    sdBtn.classList.toggle('primary', mode === 'sd');
    openBtn.classList.toggle('primary', mode === 'tablet');
    tabletBox.hidden = mode !== 'tablet';
    drawSd();
  }
  const sdBox = h('div', { class: 'list', hidden: true });
  let sdFiles = null;     // son okunan liste
  let sdBusy = false;     // liste ya da dosya okunuyor
  let sdError = '';
  let sdWaiting = false;  // liste bir engel yüzünden okunamadı (bağlı değil, boşta değil): engel kalkınca kendiliğinden okunur

  // Karttan okumak yalnız makine boştayken: kesim SD'den sürerken aynı karttan okunmaz
  const s = app.session;
  function sdBlock() {
    if (app.busy) return 'Kesim sürerken makinedeki dosyalar okunmaz';
    if (!s.live) return 'Makineye bağlı değil';
    if (s.status?.state !== 'Idle') return 'Makine boşta (Idle) değil';
    if (s.macroRunner?.running) return 'Komut sürüyor; bitmesini bekleyin';
    return '';
  }

  // quiet: sekme açılırken kendiliğinden okuma; engel varsa uyarı sesi/baloncuğu yerine listede yazar
  async function loadSdList({ quiet = false } = {}) {
    if (!quiet) app.fb?.press();
    const why = sdBlock();
    if (why) {
      sdFiles = null; sdError = why; sdWaiting = true; drawSd();
      if (!quiet) { app.fb?.error(); toast(why, 'err'); }
      return;
    }
    if (sdBusy) return;
    sdWaiting = false;
    sdBusy = true; sdError = ''; drawSd('Liste okunuyor…');
    try { sdFiles = await listSdFiles(s); } catch (e) { sdFiles = null; sdError = e.message; }
    sdBusy = false;
    if (alive) drawSd();
  }

  async function openSdFile(f, row) {
    app.fb?.press();
    const why = sdBlock();
    if (why) { app.fb?.error(); toast(why, 'err'); return; }
    if (sdBusy) return;
    sdBusy = true;
    const tag = row.querySelector('.small');
    const base = tag.textContent;
    tag.textContent = 'Okunuyor…';
    let text;
    try {
      text = await readSdFile(s, f.name, f.size, (a, b) => { tag.textContent = `Okunuyor %${Math.floor((a / b) * 100)}`; });
    } catch (e) {
      sdBusy = false;
      tag.textContent = base;
      app.fb?.error();
      toast(e.message, 'err');
      return;
    }
    sdBusy = false;
    tag.textContent = base;
    if (!alive) return;
    // Tablete de kaydedilir: "Son dosyalar"da durur, uygulama yeniden açılınca kaybolmaz
    if (app.openFile(f.name, text, { save: true })) app.layout.select('params');
  }

  function drawSd(note = '') {
    sdBox.hidden = mode !== 'sd';
    if (mode !== 'sd') return;
    if (!note && !sdFiles && !sdError) note = 'Liste okunmadı';
    const head = h('div', { class: 'sdhead' }, h('h3', {}, 'Makinedeki dosyalar'),
      h('button', { class: 'chip', onclick: () => loadSdList() }, 'Yenile'));
    let body;
    if (note) body = [h('p', { class: 'muted' }, note)];
    else if (sdError) body = [h('p', { class: 'errbox' }, sdError)];
    else if (!sdFiles.length) body = [h('p', { class: 'muted' }, 'Kartta G-code dosyası yok. Bilgisayardan FluidNC\'nin web arayüzüyle SD karta yükleyin.')];
    else body = sdFiles.map((f) => {
      const row = h('button', { class: 'row' + (app.file?.name === f.name ? ' on' : ''), disabled: app.busy },
        h('span', { class: 'row-title' }, f.name),
        h('span', { class: 'small' }, `${kb(f.size)} · makinede`));
      row.addEventListener('click', () => openSdFile(f, row));
      return row;
    });
    sdBox.replaceChildren(head, ...body);
  }
  const current = h('div', { class: 'cur' });
  const list = h('div', { class: 'list' });
  const versionEl = h('p', { class: 'version', role: 'button', onclick: manualCheck });

  picker.addEventListener('change', async () => {
    const f = picker.files?.[0];
    picker.value = '';
    if (!f) return;
    if (!isGcodeName(f.name)) { toast(`G-code dosyası seçin (${ACCEPT.replaceAll(',', ' ')})`, 'err'); return; }
    let text;
    try { text = await f.text(); } catch { toast('Dosya okunamadı', 'err'); return; }
    if (!alive) return;
    if (app.openFile(f.name, text, { save: true })) app.layout.select('params');
  });

  function draw() {
    const busy = app.busy;
    pickBtn.disabled = busy;
    current.replaceChildren(app.file
      ? h('p', {}, h('span', { class: 'muted' }, 'Açık: '), app.file.name)
      : h('p', { class: 'muted' }, 'Açık dosya yok'));
    if (busy) current.append(h('p', { class: 'warnbox' }, 'Kesim sürerken dosya değiştirilemez.'));
    const files = app.store.recentFiles();
    list.replaceChildren(...(files.length ? files.map((f) => h('button', {
      class: 'row' + (app.file?.name === f.name ? ' on' : ''),
      disabled: busy,
      onclick: () => {
        app.fb?.press();
        const text = app.store.loadFile(f.name);
        if (text == null) { toast('Dosya bulunamadı', 'err'); return; }
        if (app.openFile(f.name, text)) app.layout.select('params');
      },
    },
    h('span', { class: 'row-title' }, f.name),
    h('span', { class: 'small' }, `${kb(f.size)} · tablette · ${when(f.openedAt)}`))) : [h('p', { class: 'empty' }, 'Tablette kayıtlı dosya yok')]));
  }

  function drawUpdate() {
    versionEl.textContent = app.version ? `Plazma Tablet v${app.version} · denetlemek için dokun` : '';
    if (app.kartVersion) versionEl.textContent = `Kart sürümü v${app.kartVersion}`;
    versionEl.hidden = !versionEl.textContent;
    const u = app.update;
    updateBar.hidden = !u;
    if (!u) return;
    updateBar.replaceChildren(
      h('span', {}, `Yeni sürüm v${u.version} hazır`),
      h('button', { class: 'btn primary', onclick: () => doUpdate(u) }, 'Güncelle'));
  }

  async function doUpdate(u) {
    if (app.busy) { toast('Kesim sürerken güncellenmez', 'err'); return; }
    const notes = u.notes ? `\n\n${u.notes.slice(0, 600)}` : '';
    if (!(await askConfirm(`v${u.version} yüklensin mi?`, `İndirilecek ve Android'in kurulum ekranı açılacak; orada "Güncelle"ye basın. Dosyalarınız ve kesim kayıtlarınız korunur.${notes}`, 'İndir ve kur'))) return;
    toast('İndiriliyor…');
    try {
      await installUpdate(u.apkUrl);
    } catch (e) {
      if (e?.code === 'PERMISSION') toast('Açılan ayarda "Bu kaynaktan izin ver"i açın, sonra tekrar "Güncelle"ye dokunun', 'err');
      else toast(e?.message || 'Güncelleme indirilemedi', 'err');
    }
  }

  async function manualCheck() {
    if (!app.updater) return;
    app.fb?.press();
    toast('Güncelleme denetleniyor…');
    const r = await app.recheckUpdates(true);
    if (!alive) return;
    if (!r.ok) toast('Denetlenemedi: tabletin internet bağlantısı var mı?', 'err');
    else if (r.available) toast(`Yeni sürüm v${r.latest.version} var`, 'ok');
    else toast(`Güncel (v${app.version})`, 'ok');
  }

  tabletBox.append(h('div', { class: 'sdhead' }, h('h3', {}, app.kartVersion ? 'Bu cihazdaki dosyalar' : 'Tabletteki dosyalar'), pickBtn), list);
  root.append(updateBar, h('div', { class: 'srcrow' }, sdBtn, openBtn), picker, current, sdBox, tabletBox, versionEl);
  draw();
  setMode('sd');
  loadSdList({ quiet: true });
  drawUpdate();

  const onUpdate = () => { if (alive) drawUpdate(); };
  const onFile = () => { if (alive) { draw(); if (!sdBusy && sdFiles) drawSd(); } };
  app.addEventListener('update', onUpdate);
  app.addEventListener('file', onFile);
  app.addEventListener('busy', onFile);
  const onSession = () => { if (alive && sdWaiting && mode === 'sd' && !sdBusy && !sdBlock()) loadSdList({ quiet: true }); };
  s.addEventListener('change', onSession);
  app.checkUpdates()?.then(onUpdate);
  return () => {
    alive = false;
    app.removeEventListener('update', onUpdate);
    app.removeEventListener('file', onFile);
    app.removeEventListener('busy', onFile);
    s.removeEventListener('change', onSession);
  };
}
