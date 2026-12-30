// Kesim ayarlarını (güvenli yükseklik, delme, kesim hızı...) bulur ve değiştirir.
// DOM'suz saf modül. Düzenleme yalnız sayının start..end aralığını değiştirir.
import { splitLines, isCutMove } from './interp.js';

export const PARAM_KINDS = ['safeZ', 'probeFeed', 'headOffset', 'pierceZ', 'pierceDelay', 'cutZ', 'cutFeed'];

export const PARAM_LABELS = {
  safeZ: 'Güvenli yükseklik',
  probeFeed: 'Prob hızı',
  headOffset: 'Kafa ofseti',
  pierceZ: 'Delme yüksekliği',
  pierceDelay: 'Delme süresi (s)',
  cutZ: 'Kesim yüksekliği',
  cutFeed: 'Kesim hızı',
};

// kontürün prob + ofset + delme yüksekliği + torç açma dizisi tanındı mı
export const isRecognized = (c) =>
  c.probeLine !== null && c.offsetLine !== null && c.pierceZLine !== null && c.torchOnLine !== null
  && c.probeLine !== undefined && c.offsetLine !== undefined && c.pierceZLine !== undefined;

// satırdaki belirli harfli sözcüklerden ref listesi
function refsOf(line, letter) {
  return line.words.filter((w) => w.letter === letter)
    .map((w) => ({ line: line.index, start: w.start, end: w.end, value: w.value }));
}

function collect(program) {
  const raw = {};
  PARAM_KINDS.forEach((k) => { raw[k] = []; });
  const lines = program.lines;
  const unrecognized = [];
  const pierceLines = new Set();
  for (const c of program.contours) {
    if (c.pierceZLine !== null && c.pierceZLine !== undefined) pierceLines.add(c.pierceZLine);
  }

  for (const c of program.contours) {
    if (!isRecognized(c)) { unrecognized.push(c.index); continue; }
    raw.probeFeed.push(...refsOf(lines[c.probeLine], 'F'));
    raw.headOffset.push(...refsOf(lines[c.offsetLine], 'Z'));
    raw.pierceZ.push(...refsOf(lines[c.pierceZLine], 'Z'));
    if (c.delayLine !== null && c.delayLine !== undefined) {
      raw.pierceDelay.push(...refsOf(lines[c.delayLine], 'P'));
    }
  }

  const recognized = new Set(program.contours.filter(isRecognized).map((c) => c.index));
  for (const l of lines) {
    const hasXY = l.words.some((w) => w.letter === 'X' || w.letter === 'Y');
    // Torç satırdan önce ya da sonra açıksa hareket kesim sayılır (isCutMove);
    // aksi halde bu satırların F/Z değeri hiçbir gruba girmez ve sessizce eski kalır.
    const cutting = l.contour !== null && recognized.has(l.contour) && isCutMove(lines, l.index);
    if (cutting) {
      // göreli satırdaki Z bir yükseklik değil, farktır: kesim yüksekliği sayılmaz
      if (!l.relative) raw.cutZ.push(...refsOf(l, 'Z'));
      if (hasXY) raw.cutFeed.push(...refsOf(l, 'F'));
    }
    if (l.motion === 'G0' && !l.torch && !l.relative && !hasXY && !pierceLines.has(l.index)) {
      raw.safeZ.push(...refsOf(l, 'Z'));
    }
  }
  return { raw, unrecognized };
}

export function findParams(text, program) {
  const { raw, unrecognized } = collect(program);
  const groups = {};
  for (const k of PARAM_KINDS) {
    const map = new Map();
    for (const r of raw[k]) {
      const key = String(r.value);
      if (!map.has(key)) map.set(key, { value: r.value, count: 0, refs: [] });
      const g = map.get(key);
      g.count++;
      g.refs.push({ line: r.line, start: r.start, end: r.end });
    }
    groups[k] = [...map.values()].sort((a, b) => a.value - b.value);
  }
  return { groups, unrecognized };
}

// en çok 4 ondalık, sondaki sıfırlar atılır, "-0" olmaz
export function formatNumber(n) {
  let s = (Math.round(n * 1e4) / 1e4).toFixed(4);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  if (s === '-0') s = '0';
  return s;
}

// Dosyadaki kafa ofseti (prob sonrası G10 L20 Z) makinenin değerinden farklıysa onu makinenin değerine çeviren
// düzenleme: { headOffset: { '-3': -2 } }. Fark yoksa ya da değer geçersizse edits aynen döner.
export function withMachineHeadOffset(text, program, edits, value) {
  if (!Number.isFinite(value)) return edits;
  const map = {};
  for (const g of findParams(text, program).groups.headOffset) if (g.value !== value) map[String(g.value)] = value;
  if (!Object.keys(map).length) return edits;
  return { ...edits, headOffset: { ...map, ...(edits?.headOffset ?? {}) } };
}

export function applyParams(text, program, edits) {
  const { groups } = findParams(text, program);
  const pct = edits && typeof edits.cutFeedPercent === 'number' ? edits.cutFeedPercent : null;
  const replacements = []; // {line, start, end, str}
  const seen = new Set();

  for (const k of PARAM_KINDS) {
    const kindEdits = (edits && edits[k]) || {};
    for (const g of groups[k]) {
      const key = String(g.value);
      let nv;
      if (Object.prototype.hasOwnProperty.call(kindEdits, key)) nv = Number(kindEdits[key]);
      else if (k === 'cutFeed' && pct !== null) nv = Math.round((g.value * pct) / 100);
      else continue;
      if (!Number.isFinite(nv) || nv === g.value) continue;
      const str = formatNumber(nv);
      for (const r of g.refs) {
        const id = r.line + ':' + r.start;
        if (seen.has(id)) continue;
        seen.add(id);
        replacements.push({ line: r.line, start: r.start, end: r.end, str });
      }
    }
  }

  const { lines, eol } = splitLines(text);
  const byLine = new Map();
  for (const r of replacements) {
    if (!byLine.has(r.line)) byLine.set(r.line, []);
    byLine.get(r.line).push(r);
  }
  const changes = [];
  for (const [idx, list] of byLine) {
    const before = lines[idx];
    let after = before;
    list.sort((a, b) => b.start - a.start);
    for (const r of list) after = after.slice(0, r.start) + r.str + after.slice(r.end);
    if (after !== before) { lines[idx] = after; changes.push({ line: idx, before, after }); }
  }
  changes.sort((a, b) => a.line - b.line);
  let out = '';
  for (let i = 0; i < lines.length; i++) out += lines[i] + eol[i];
  return { text: out, changes };
}
