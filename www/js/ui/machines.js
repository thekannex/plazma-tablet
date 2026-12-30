// Makineler ekranı (El Terminali'ndeki gibi): ağdaki FluidNC kartlarını arar, seçilene Wi-Fi ile bağlanır.
// En üstte USB kablosu satırı durur. Çizim ve sekmelerin üstünü örter; alt şerit ve DUR görünür kalır.
import { h, toast, askForm, askConfirm, askChoice, pressable } from './dom.js';
import { hostsInSubnet } from '../net/subnet.js';
import { scanNetwork } from '../net/scan.js';
import { httpGet } from '../net/http.js';
import { parseEsp800 } from '../fluidnc/parse.js';
import { matchFound } from '../store.js';
import { getScanSubnets } from '../native.js';
import { ICON } from './common.js';

export function renderMachines(root, app) {
  const { store } = app;
  let found = [];
  let scanning = false;
  let info = '';
  let alive = true;

  const list = h('div', { class: 'list' });
  const infoEl = h('div', { class: 'scan-text' });
  const scanFill = h('i');
  const scanCard = h('div', { class: 'card scan-card' }, infoEl, h('div', { class: 'feedbar' }, h('div', { class: 'b' }, scanFill)));
  let probed = 0, total = 254;
  const refreshBtn = h('button', { class: 'icon-btn', 'aria-label': 'Yeniden tara', onclick: () => { app.fb.press(); scan(); } }, ICON.refresh());

  root.append(
    h('header', { class: 'bar' },
      h('button', { class: 'icon-btn', 'aria-label': 'Geri', onclick: () => { app.fb.press(); app.layout.hideMachines(); } }, ICON.back()),
      h('div', { class: 'plate' }, h('span', {}, 'MAKİNELER')),
      h('div', { class: 'bar-actions' },
        refreshBtn,
        h('button', { class: 'icon-btn', 'aria-label': 'Ayarlar', onclick: () => { app.fb.press(); openSettings(); } }, ICON.gear()))),
    h('main', { class: 'scroll' },
      scanCard,
      list,
      h('button', { class: 'btn wide big', onclick: () => { app.fb.press(); addByAddress(); } }, '+ ADRESLE EKLE')),
  );

  function draw() {
    infoEl.textContent = info;
    scanFill.style.width = (scanning ? Math.round((probed / total) * 100) : (found.length || info ? 100 : 0)) + '%';
    refreshBtn.disabled = scanning;
    refreshBtn.classList.toggle('spin', scanning);
    const machines = store.listMachines();
    const { matches, ambiguous } = matchFound(machines, found);
    const onlineIds = new Set(Object.values(matches));
    const s = app.session;
    const isCurrent = (id) => s.machine.id === id;
    // Bağlı olduğumuz kart taramada cevap vermese de çevrimiçidir
    const linkPill = () => (s.live ? ['ok', 'BAĞLI'] : s.connecting ? ['warn', 'BAĞLANIYOR'] : ['off', 'SEÇİLİ']);
    const usbPill = isCurrent('usb') ? linkPill() : ['off', 'USB'];
    list.replaceChildren(
      h('button', { class: 'row mrow' + (isCurrent('usb') && s.live ? ' online' : ''), onclick: () => app.connectTo('usb') },
        h('div', {}, h('div', { class: 'row-title' }, 'USB KABLO'), h('div', { class: 'row-ip' }, 'Kabloyla bağlan')),
        h('span', { class: 'pill ' + usbPill[0] }, h('i'), usbPill[1])));

    for (let m of machines) {
      const ip = Object.keys(matches).find((k) => matches[k] === m.id);
      const mine = isCurrent(m.id);
      const online = onlineIds.has(m.id) || (mine && s.live);
      const pill = mine ? linkPill() : online ? ['ok', 'ÇEVRİMİÇİ'] : ['off', scanning ? 'ARANIYOR' : 'BULUNAMADI'];
      const row = h('button', { class: 'row mrow' + (online ? ' online' : '') },
        h('div', {},
          h('div', { class: 'row-title' }, m.name.toUpperCase()),
          h('div', { class: 'row-ip' }, `${ip ?? m.lastIp}${(m.port && m.port !== 80) ? ':' + m.port : ''}`)),
        h('span', { class: 'pill ' + pill[0] }, h('i'), pill[1]));
      pressable(row, {
        onTap: async () => {
          if (ip && ip !== m.lastIp) m = store.saveMachine({ ...m, lastIp: ip });
          const shared = m.hostname && machines.filter((x) => x.hostname === m.hostname).length > 1;
          if (shared && !(await askConfirm('Doğru makine mi?',
            `"${m.hostname}" adını taşıyan birden fazla makine var. ${m.name} için son bilinen adres ${m.lastIp}; adresler değişmişse başka makineye bağlanabilirsiniz. Önce küçük bir adımla kontrol edin.`, 'Bağlan'))) return;
          app.connectTo(m);
        },
        onLong: () => editMachine(m),
      });
      list.append(row);
    }

    const matchedIps = new Set(Object.keys(matches));
    for (const f of found) {
      if (matchedIps.has(f.ip)) continue;
      const amb = ambiguous.includes(f.ip);
      const row = h('button', { class: 'row mrow new', onclick: () => (amb ? resolveAmbiguous(f) : addFound(f)) },
        h('div', {},
          h('div', { class: 'row-title' }, f.hostname || 'FluidNC'),
          h('div', { class: 'row-ip' }, `${f.ip}`, h('span', { class: 'muted small' }, ` · ${f.version ?? ''}`))),
        h('span', { class: 'pill warn' }, h('i'), amb ? 'HANGİSİ?' : 'YENİ'));
      list.append(row);
    }

    if (list.children.length === 1 && !scanning) {
      list.append(h('p', { class: 'empty' }, 'Henüz makine yok. Tablet makineyle aynı Wi‑Fi ağında olmalı. ↻ ile tekrar tarayın ya da adresle ekleyin.'));
    }
  }

  async function scan() {
    if (scanning) return;
    const settings = store.getSettings();
    // Elle girilmiş ağ yoksa tabletin bütün ağları
    const subnets = settings.scanSubnet ? [settings.scanSubnet] : await getScanSubnets();
    if (!subnets.length) {
      info = "Tablet bir Wi‑Fi ağına bağlı değil. Makinenin bağlı olduğu Wi‑Fi'a bağlanın.";
      draw();
      return;
    }
    let hosts;
    try { hosts = subnets.flatMap((s) => hostsInSubnet(s)); } catch (e) { info = e.message; draw(); return; }
    const prefix = subnets.map((s) => s.split('.').slice(0, 3).join('.') + '.x').join(' ve ');
    scanning = true;
    found = [];
    probed = 0;
    total = hosts.length;
    info = `${prefix} taranıyor…`;
    draw();
    await scanNetwork(hosts, {
      port: Number(settings.scanPort) || 80,
      probe: async (url, t) => {
        const r = await httpGet(url, t);
        probed++;
        if (alive && probed % 16 === 0) draw();
        return r;
      },
      onFound: (f) => {
        if (!alive) return;
        found.push(f);
        info = `${prefix} taranıyor… ${found.length} bulundu`;
        draw();
      },
    });
    if (!alive) return;
    scanning = false;
    info = found.length ? `${prefix} ağında ${found.length} FluidNC bulundu` : `${prefix} ağında FluidNC bulunamadı`;
    draw();
  }

  async function addFound(f, defaults = {}) {
    const v = await askForm({
      title: 'Makineye ad verin',
      fields: [{ name: 'name', label: 'Ad', value: defaults.name ?? f.hostname ?? 'FluidNC', required: true }],
    });
    if (!v) return;
    const m = store.saveMachine({ name: v.name, hostname: f.hostname, lastIp: f.ip, port: f.port, wsPort: f.wsPort });
    draw();
    app.connectTo(m);
  }

  async function resolveAmbiguous(f) {
    const same = store.listMachines().filter((m) => m.hostname === f.hostname);
    const choice = await askChoice('Bu hangi makine?',
      [...same.map((m) => ({ label: `${m.name} (son adres ${m.lastIp})`, value: m.id })), { label: 'Yeni makine olarak ekle', value: '__new' }],
      `${f.ip} adresindeki kart "${f.hostname}" adını bildiriyor. Bu ad birden fazla makinede var.`);
    if (!choice) return;
    if (choice === '__new') return addFound(f);
    const m = same.find((x) => x.id === choice);
    const saved = store.saveMachine({ ...m, lastIp: f.ip, port: f.port, wsPort: f.wsPort });
    draw();
    app.connectTo(saved);
  }

  async function addByAddress() {
    const v = await askForm({
      title: 'Adresle ekle',
      fields: [
        { name: 'ip', label: 'IP adresi', placeholder: '192.168.1.50', inputmode: 'ip', required: true },
        { name: 'port', label: 'Port', value: '80', inputmode: 'numeric' },
      ],
      okText: 'Bağlan',
    });
    if (!v) return;
    const port = Number(v.port) || 80;
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v.ip)) { toast('Geçersiz IP adresi', 'err'); return; }
    toast('Kontrol ediliyor…');
    const esp = parseEsp800(await httpGet(`http://${v.ip}:${port}/command?plain=%5BESP800%5D`, 2000));
    if (!esp.isFluidNC) {
      const ok = await askConfirm('Cevap yok', `${v.ip} adresinden FluidNC cevabı gelmedi. Yine de eklensin mi?`, 'Ekle');
      if (!ok) return;
    }
    addFound({ ip: v.ip, port, hostname: esp.hostname, version: esp.version, wsPort: esp.wsPort });
  }

  async function editMachine(m) {
    const c = await askChoice(m.name, [
      { label: 'Adını değiştir', value: 'rename' },
      { label: 'Sil', value: 'delete', danger: true },
    ]);
    if (c === 'rename') {
      const v = await askForm({ title: 'Ad', fields: [{ name: 'name', label: 'Ad', value: m.name, required: true }] });
      if (v) app.machineRenamed(store.saveMachine({ ...m, name: v.name }));
    } else if (c === 'delete') {
      if (await askConfirm('Makine silinsin mi?', `${m.name} bu tabletteki listeden silinecek. Makinedeki dosyalar silinmez.`, 'Sil', true)) {
        if (app.session.machine.id === m.id && !app.connectTo('usb', { close: false })) return;
        store.removeMachine(m.id);
      }
    }
    draw();
  }

  async function openSettings() {
    const s = store.getSettings();
    const v = await askForm({
      title: 'Tarama ayarları',
      fields: [
        { name: 'scanSubnet', label: 'Taranacak ağ (boş = otomatik)', value: s.scanSubnet, placeholder: '192.168.1', inputmode: 'ip' },
        { name: 'scanPort', label: 'Port', value: String(s.scanPort), inputmode: 'numeric' },
      ],
    });
    if (!v) return;
    if (v.scanSubnet) {
      try { hostsInSubnet(v.scanSubnet); } catch (e) { toast(e.message, 'err'); return; }
    }
    store.saveSettings({ ...store.getSettings(), scanSubnet: v.scanSubnet, scanPort: Number(v.scanPort) || 80 });
    scan();
  }

  draw();
  scan();
  // Bağlantı durumu değişince satır etiketleri yenilenir (her durum raporunda değil)
  let sig = '';
  const onSession = () => {
    const s = app.session;
    const next = [s.machine.id, s.live, s.connecting].join();
    if (next !== sig) { sig = next; draw(); }
  };
  app.session.addEventListener('change', onSession);
  return () => { alive = false; app.session.removeEventListener('change', onSession); };
}
