// Hareket alanını FluidNC ayarlarından okur ($/axes/...). Makinede hiçbir ayar değiştirilmez.
const AXES = ['x', 'y', 'z'];
export const AXIS_QUERIES = AXES.flatMap((a) => [
  `$/axes/${a}/max_travel_mm`,
  `$/axes/${a}/homing/mpos_mm`,
  `$/axes/${a}/homing/positive_direction`,
]);

// '$/axes/x/max_travel_mm=1540.000' → {key, value}
export function parseSettingLine(line) {
  const m = /^(\$\/[^=\s]+)=(.*)$/.exec(String(line ?? '').trim());
  return m ? { key: m[1], value: m[2].trim() } : null;
}

const isTrue = (v) => /^(true|1)$/i.test(String(v).trim());

// map: {anahtar: değer metni} → {x:{min,max}|null, y, z}; positive_direction ise [mpos−yol, mpos], değilse [mpos, mpos+yol]
export function axesFromSettings(map) {
  const out = {};
  for (const a of AXES) {
    const travel = parseFloat(map[`$/axes/${a}/max_travel_mm`]);
    const mpos = parseFloat(map[`$/axes/${a}/homing/mpos_mm`]);
    const dir = map[`$/axes/${a}/homing/positive_direction`];
    if (!Number.isFinite(travel) || !Number.isFinite(mpos) || dir === undefined) { out[a] = null; continue; }
    out[a] = isTrue(dir) ? { min: mpos - travel, max: mpos } : { min: mpos, max: mpos + travel };
  }
  return out;
}

const num = (v) => String(+v.toFixed(3) || 0);

// Sac köşesi (fl sol ön, fr sağ ön, rl sol arka, rr sağ arka; X+ sağa, Y+ arkaya) → makine alanının uç noktası
const TABLE_CORNER = { fl: ['min', 'min'], fr: ['max', 'min'], rl: ['min', 'max'], rr: ['max', 'max'] };

// Makine alanının seçili köşesi iş sıfırı olsun: G10 L2 doğrudan yazar, torcun gitmesi gerekmez;
// Z'ye dokunmaz. Alan ya da köşe bilinmiyorsa null.
export function cornerZeroLine(axes, corner) {
  const c = TABLE_CORNER[corner];
  if (!c || !axes?.x || !axes?.y) return null;
  return `G10 L2 P1 X${num(axes.x[c[0]])} Y${num(axes.y[c[1]])}`;
}

// Her ayarı sırayla sorar; yanıtta 'ok' beklenir. Hata, zaman aşımı ya da gönderilemezse null.
export async function readAxes(session, { timeoutMs = 1000 } = {}) {
  const map = {};
  for (const q of AXIS_QUERIES) {
    const done = await new Promise((resolve) => {
      const conn = session.conn;
      if (!conn) return resolve(false);
      let timer;
      const finish = (v) => { clearTimeout(timer); conn.removeEventListener('line', onLine); resolve(v); };
      const onLine = (e) => {
        const d = e.detail;
        if (d?.type === 'other') {
          const s = parseSettingLine(d.text);
          if (s) map[s.key] = s.value;
        } else if (d?.type === 'ok') finish(true);
        else if (d?.type === 'error') finish(false);
      };
      conn.addEventListener('line', onLine);
      timer = setTimeout(() => finish(false), timeoutMs);
      if (!session.sendLine(q)) finish(false);
    });
    if (!done) return null;
  }
  const axes = axesFromSettings(map);
  return axes.x && axes.y ? axes : null;
}
