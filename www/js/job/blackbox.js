// Kara kutu: kartla ilgili olayların (bağlantı koptu / geri geldi, kart yeniden başladı, ayarsız açıldı,
// alarm, durum raporunda boşluk, açılış kaydındaki çökme izi) zaman damgalı kaydı.
// Amaç: "kart ne zaman, kesimin neresinde, nasıl gitti" sorusunu sonradan cevaplamak.
// DOM kullanmaz; depo (localStorage arayüzü) dışarıdan verilir. Tek anahtar altında JSON dizisi
// (en eski başta). Depo doluysa en eski yarı atılır; yine olmazsa olay sessizce düşer
// (kara kutu kesimi asla durdurmaz).
export const MAX_EVENTS = 400;
export const GAP_MS = 1500; // durum raporları arasında bundan uzun boşluk "takılma" sayılır
export const GAP_QUIET_MS = 5000; // art arda takılmalar bundan sık yazılmaz
export const BOOT_WAIT_MS = 2500; // $SS cevabı bu kadar beklenir
const KEY = 'karakutu';

export function createBlackbox(storage = globalThis.localStorage) {
  const read = () => {
    try {
      const v = JSON.parse(storage.getItem(KEY) ?? '[]');
      return Array.isArray(v) ? v : [];
    } catch { return []; }
  };
  const write = (list) => {
    try { storage.setItem(KEY, JSON.stringify(list)); return true; } catch { return false; }
  };
  return {
    add(event) {
      const list = read();
      list.push(event);
      while (list.length > MAX_EVENTS) list.shift();
      if (!write(list)) write(list.slice(Math.ceil(list.length / 2)));
    },
    // Yeni üstte
    list() { return read().reverse(); },
    clear() { try { storage.removeItem(KEY); } catch { /* yok say */ } },
  };
}

const round1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

// Oturumun anlık görüntülerinden olay çıkarır. snap: { connected, boardName, noConfig, state, mpos,
// sd, job, file }. Zaman dışarıdan verilir (test edilebilsin diye).
export class BlackboxWatcher {
  constructor({ box, now = () => Date.now() }) {
    this.box = box;
    this.now = now;
    this.connected = false;
    this.lostAt = null;
    this.everConnected = false;
    this.name = undefined; // bu bağlantıda görülen son makine adı
    this.wantBoot = false; // kartın açılış kaydı ($SS) bu bağlantıda henüz okunmadı
    this.boot = null; // { until, panic, errs }
    this.lastStatusAt = null;
    this.lastGapAt = -Infinity;
    this.last = null; // son anlık görüntü (kopma anında bağlam olarak yazılır)
    this._job = 'idle';
  }

  _ctx(s = this.last) {
    if (!s) return {};
    const c = {};
    if (s.job && s.job !== 'idle') c.job = s.job;
    if (s.file) c.file = s.file;
    if (s.state) c.state = s.state;
    if (Number.isFinite(s.sd)) c.sd = Math.round(s.sd);
    if (Array.isArray(s.mpos)) c.pos = s.mpos.slice(0, 3).map(round1);
    return c;
  }

  _add(kind, extra = {}) { this.box.add({ t: this.now(), kind, ...extra }); }

  // Her oturum değişikliğinde
  session(snap) {
    const t = this.now();
    if (snap.connected && !this.connected) {
      this._add('back', this.lostAt != null ? { gapMs: t - this.lostAt } : (this.everConnected ? {} : { first: true }));
      this.everConnected = true;
      this.lostAt = null;
      this.name = undefined;
      this.wantBoot = true;
      this.lastStatusAt = null;
    } else if (!snap.connected && this.connected) {
      this._add('lost', this._ctx());
      this.lostAt = t;
      this.boot = null;
    }
    this.connected = !!snap.connected;
    if (this.connected) {
      if (snap.boardName != null && snap.boardName !== this.name) {
        this.name = snap.boardName;
        this._add(snap.noConfig ? 'noconfig' : 'board', { name: snap.boardName });
      } else if (snap.boardName == null) this.name = undefined;
      this.last = snap;
    }
  }

  // Durum raporu geldi: kesim sürerken raporlar arasındaki boşluk izlenir
  status(snap) {
    const t = this.now();
    const busy = snap.job && snap.job !== 'idle';
    if (busy && this.lastStatusAt != null && t - this.lastStatusAt > GAP_MS && t - this.lastGapAt > GAP_QUIET_MS) {
      this.lastGapAt = t;
      this._add('gap', { ms: t - this.lastStatusAt, ...this._ctx(snap) });
    }
    this.lastStatusAt = t;
    if (this.connected) this.last = snap;
  }

  // Kart bağlantı açıkken yeniden başladı (karşılama satırı)
  reset() {
    this._add('reset', this._ctx());
    this.name = undefined;
    this.wantBoot = true;
    this.boot = null;
  }

  alarm(code) { this._add('alarm', { code, ...this._ctx() }); }

  // Kartın hata satırı ('error:N') ya da hata / uyarı mesajı ([MSG:ERR: ...]): alarmın nedenini çoğu
  // zaman bu satır söyler (ör. dosyanın kaçıncı satırında hangi hata). Aynı metin 5 sn içinde yinelenmez.
  cardText(text) {
    const s = String(text ?? '').slice(0, 160);
    if (!s) return false;
    if (this.boot) { this.message(s); return false; }
    const t = this.now();
    if (s === this._lastText && t - this._lastTextAt < 5000) return false;
    this._lastText = s;
    this._lastTextAt = t;
    this._add('text', { text: s, ...this._ctx() });
    return true;
  }

  appStart(version) { this._add('app', version ? { version } : {}); }

  // Kesim durumu degisti (yalniz basladi / bitti / yarida kaldi yazilir)
  job(state, file, reason) {
    if (state === this._job) return;
    const prev = this._job;
    this._job = state;
    if (state === 'running' && prev !== 'pausing') this._add('job', { job: state, file });
    else if (state === 'done') this._add('job', { job: state, file });
    else if (state === 'interrupted') this._add('job', { job: state, file, reason, ...(this.last?.mpos ? { pos: this.last.mpos.slice(0, 3).map(round1) } : {}), ...(Number.isFinite(this.last?.sd) ? { sd: Math.round(this.last.sd) } : {}) });
  }

  // Açılış kaydı sorulmalı mı ($SS)? Çağıran, makine boşta ve ad biliniyorken sorar.
  get bootDue() { return this.connected && this.wantBoot && this.name !== undefined && !this.boot; }

  bootStart() {
    this.wantBoot = false;
    this.boot = { until: this.now() + BOOT_WAIT_MS, panic: false, errs: [], lines: 0 };
  }

  // [MSG:...] satırları ($SS cevabı toplanırken)
  message(text) {
    if (!this.boot) return;
    const s = String(text ?? '');
    this.boot.lines++;
    if (/panic/i.test(s)) this.boot.panic = true;
    if (/^ERR\b/i.test(s) && this.boot.errs.length < 5) this.boot.errs.push(s.slice(0, 120));
  }

  // Süre dolduysa açılış kaydı olayını yazar; yazdıysa true
  bootTick() {
    if (!this.boot || this.now() < this.boot.until) return false;
    const b = this.boot;
    this.boot = null;
    if (b.lines) this._add('boot', { panic: b.panic, errs: b.errs });
    else this.wantBoot = true; // cevap gelmedi: yeniden denenir
    return true;
  }
}

const p2 = (n) => String(n).padStart(2, '0');
export function eventTime(t) {
  const d = new Date(t);
  return `${p2(d.getDate())}.${p2(d.getMonth() + 1)} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

const JOB_TR = { uploading: 'yükleniyor', starting: 'başlıyor', running: 'kesim sürüyor', pausing: 'duruyor', interrupted: 'yarıda', done: 'bitti' };

function ctxText(e) {
  const p = [];
  if (e.job) p.push(JOB_TR[e.job] ?? e.job);
  if (e.file) p.push(e.file);
  if (Number.isFinite(e.sd)) p.push(`%${e.sd}`);
  if (e.state) p.push(e.state);
  if (e.pos) p.push(`X${e.pos[0]} Y${e.pos[1]}`);
  return p.join(' · ');
}

// → [başlık, ayrıntı, renk sınıfı]
export function eventText(e) {
  const c = ctxText(e);
  switch (e.kind) {
    case 'lost': return ['Bağlantı koptu', c, e.job ? 'err' : 'warn'];
    case 'back': return [e.first ? 'Bağlandı' : 'Bağlantı geri geldi', Number.isFinite(e.gapMs) ? `${(e.gapMs / 1000).toFixed(1)} sn sonra` : '', 'ok'];
    case 'reset': return ['Kart yeniden başladı', c, e.job ? 'err' : 'warn'];
    case 'noconfig': return ['Kart ayarsız açıldı (çökme sonrası)', e.name ?? '', 'err'];
    case 'board': return ['Kart ayarlarıyla açık', e.name ?? '', 'ok'];
    case 'alarm': return [`Alarm ${e.code}`, c, 'err'];
    case 'gap': return [`Durum ${(e.ms / 1000).toFixed(1)} sn gelmedi`, c, 'warn'];
    case 'boot': return [e.panic ? 'Açılış kaydı: önceki açılışta ÇÖKME' : 'Açılış kaydı temiz', (e.errs ?? []).join(' | '), e.panic || e.errs?.length ? 'err' : 'ok'];
    case 'text': return ['Kart: ' + e.text, c, /^error|^ERR/i.test(e.text) ? 'err' : 'warn'];
    case 'app': return ['Uygulama açıldı', e.version ? 'sürüm ' + e.version : '', ''];
    case 'job':
      if (e.job === 'running') return ['Kesim başladı', e.file ?? '', ''];
      if (e.job === 'done') return ['Kesim bitti', e.file ?? '', 'ok'];
      return ['Kesim yarıda kaldı' + (e.reason ? ` (${e.reason})` : ''), [e.file, Number.isFinite(e.sd) ? `%${e.sd}` : null, e.pos ? `X${e.pos[0]} Y${e.pos[1]}` : null].filter(Boolean).join(' · '), 'err'];
    default: return [String(e.kind), c, ''];
  }
}
