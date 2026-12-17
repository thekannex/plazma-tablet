// FluidNC / Grbl cevap satırlarını ayrıştırır. DOM kullanmaz, Node'da test edilir.

function parseVec(text) {
  const v = text.split(',').slice(0, 3).map(Number);
  while (v.length < 3) v.push(0);
  return v.some((n) => Number.isNaN(n)) ? null : v;
}

const round = (n) => Math.round(n * 1000) / 1000;

// 'Ov:100,100,100' → [100,100,100]; bozuksa null
function parseOv(text) {
  const v = text.split(',').map(Number);
  return v.length === 3 && v.every((n) => !Number.isNaN(n)) ? v : null;
}

// 'SD:45.5,/sd/x.nc' → 45.5 (yüzde); bozuksa null
function parseSdPercent(text) {
  const pct = text.split(',')[0].trim();
  const n = pct === '' ? NaN : Number(pct);
  return Number.isNaN(n) ? null : n;
}

// 'SD:45.5,/sd/x.nc' → '/sd/x.nc'; ad yoksa null
function parseSdFile(text) {
  const i = text.indexOf(',');
  const name = i < 0 ? '' : text.slice(i + 1).trim();
  return name || null;
}

// '<Idle|MPos:1,2,3|FS:0,0|WCO:0,0,0>' → { state, subState, mpos, wpos, wco, feed, pins, sd, sdFile, ov }
export function parseStatus(line) {
  if (typeof line !== 'string') return null;
  const t = line.trim();
  if (!t.startsWith('<') || !t.endsWith('>')) return null;
  const parts = t.slice(1, -1).split('|');
  const [state, subState = null] = parts[0].split(':');
  const out = { state, subState, mpos: null, wpos: null, wco: null, feed: null, pins: '', sd: null, sdFile: null, ov: null };
  for (const p of parts.slice(1)) {
    const i = p.indexOf(':');
    if (i < 0) continue;
    const key = p.slice(0, i);
    const val = p.slice(i + 1);
    if (key === 'MPos') out.mpos = parseVec(val);
    else if (key === 'WPos') out.wpos = parseVec(val);
    else if (key === 'WCO') out.wco = parseVec(val);
    else if (key === 'FS' || key === 'F') out.feed = Number(val.split(',')[0]);
    else if (key === 'Pn') out.pins = val;
    else if (key === 'Ov') out.ov = parseOv(val);
    else if (key === 'SD') { out.sd = parseSdPercent(val); out.sdFile = parseSdFile(val); }
  }
  return out;
}

// FluidNC WCO'yu her raporda göndermez; son değeri saklayıp iş/makine konumunu tamamlar.
export class StatusTracker {
  constructor() {
    this.wco = [0, 0, 0];
    this.wcoKnown = false; // bu bağlantıda kart WCO alanını en az bir kez gönderdi
    this.last = null;
  }

  update(parsed) {
    if (!parsed) return this.last;
    if (parsed.wco) { this.wco = parsed.wco; this.wcoKnown = true; }
    let { mpos, wpos } = parsed;
    if (mpos && !wpos) wpos = mpos.map((v, i) => round(v - this.wco[i]));
    else if (wpos && !mpos) mpos = wpos.map((v, i) => round(v + this.wco[i]));
    this.last = { state: parsed.state, subState: parsed.subState, mpos, wpos, feed: parsed.feed, pins: parsed.pins ?? '', sd: parsed.sd ?? null, sdFile: parsed.sdFile ?? null, ov: parsed.ov ?? null, wco: this.wco.slice(), wcoKnown: this.wcoKnown };
    return this.last;
  }
}

// [ESP800] cevabı: 'FW version: FluidNC v3.7.8 ... # webcommunication: Sync: 81 # hostname:plazma ...'
export function parseEsp800(text) {
  const out = { isFluidNC: false, version: null, hostname: null, wsPort: null };
  if (typeof text !== 'string' || !/fluidnc/i.test(text)) return out;
  out.isFluidNC = true;
  const ver = text.match(/FluidNC\s+(v[\w.\-]+)/i);
  if (ver) out.version = ver[1];
  const host = text.match(/hostname:\s*([^\s#]+)/i);
  if (host) out.hostname = host[1];
  const sync = text.match(/Sync:\s*(\d+)/i);
  if (sync) out.wsPort = Number(sync[1]);
  return out;
}

export function classifyLine(line) {
  const t = String(line ?? '').trim();
  if (t === 'ok') return { type: 'ok' };
  let m = t.match(/^error:(\d+)/i);
  if (m) return { type: 'error', code: Number(m[1]) };
  m = t.match(/^ALARM:(\d+)/i);
  if (m) return { type: 'alarm', code: Number(m[1]) };
  m = t.match(/^\[MSG:(.*)\]$/);
  if (m) return { type: 'msg', text: m[1].trim() };
  const status = parseStatus(t);
  if (status) return { type: 'status', status };
  return { type: 'other', text: t };
}

// Pn alanı: tetikli pinler (X/Y/Z sınır anahtarı, P prob). FluidNC eksen yönünü ayırmaz.
export function pinFlags(pins) {
  const s = String(pins ?? '');
  return { X: s.includes('X'), Y: s.includes('Y'), Z: s.includes('Z'), P: s.includes('P') };
}
