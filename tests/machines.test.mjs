// Makine listesi, tarama eşleştirmesi ve ağ adresi tuş takımı
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, matchFound } from '../www/js/store.js';
import { padStart, padKey } from '../www/js/ui/keypad.js';

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    keys: () => [...m.keys()],
  };
}


test('makine kaydet, değiştir, sil; bozuk kayıt boş liste', () => {
  const st = memStorage();
  const s = createStore(st);
  const a = s.saveMachine({ name: 'Plazma', hostname: 'plazma', lastIp: '192.168.1.40' });
  assert.equal(a.port, 80);
  s.saveMachine({ ...a, lastIp: '192.168.1.41' });
  assert.deepEqual(createStore(st).listMachines().map((m) => m.lastIp), ['192.168.1.41']);
  s.removeMachine(a.id);
  assert.deepEqual(s.listMachines(), []);
  st.setItem('plazma.machines', '{bozuk');
  assert.deepEqual(s.listMachines(), []);
  assert.equal(s.getSettings().link, null);
});

test('ağ adresi tuşları: birden çok nokta yazılır, 15 karakterde durur', () => {
  const o = { ip: true };
  let st = padStart('10.0.0.1', o);
  assert.equal(st.text, '10.0.0.1', 'nokta virgüle çevrilmez');
  for (const k of '192.168.100.1009') st = padKey(st, k, o);
  assert.equal(st.text, '192.168.100.100');
  assert.equal(padKey(st, 'back', o).text, '192.168.100.10');
});

const M = (id, hostname, lastIp) => ({ id, hostname, lastIp });
const Fd = (ip, hostname) => ({ ip, hostname, port: 80 });

test('matchFound renames ip by hostname', () => {
  const r = matchFound([M('p', 'plazma', '192.168.1.40')], [Fd('192.168.1.42', 'plazma')]);
  assert.deepEqual(r, { matches: { '192.168.1.42': 'p' }, ambiguous: [] });
});

test('duplicate hostnames are ambiguous', () => {
  const r = matchFound(
    [M('a', 'fluidnc', '192.168.1.10'), M('b', 'fluidnc', '192.168.1.11')],
    [Fd('192.168.1.20', 'fluidnc'), Fd('192.168.1.21', 'fluidnc')],
  );
  assert.deepEqual(r, { matches: {}, ambiguous: ['192.168.1.20', '192.168.1.21'] });
});

test('duplicate stored hostname is ambiguous even when ip matches (DHCP may swap boards)', () => {
  const r = matchFound(
    [M('a', 'fluidnc', '192.168.1.10'), M('b', 'fluidnc', '192.168.1.11')],
    [Fd('192.168.1.10', 'fluidnc'), Fd('192.168.1.30', 'fluidnc')],
  );
  assert.deepEqual(r, { matches: {}, ambiguous: ['192.168.1.10', '192.168.1.30'] });
});

test('unknown machine is neither matched nor ambiguous', () => {
  const r = matchFound([M('p', 'plazma', '192.168.1.40')], [Fd('192.168.1.50', 'kama')]);
  assert.deepEqual(r, { matches: {}, ambiguous: [] });
});

test('single found fluidnc but two stored fluidnc is ambiguous', () => {
  const r = matchFound(
    [M('a', 'fluidnc', '192.168.1.10'), M('b', 'fluidnc', '192.168.1.11')],
    [Fd('192.168.1.20', 'fluidnc')],
  );
  assert.deepEqual(r, { matches: {}, ambiguous: ['192.168.1.20'] });
});

test('unique hostname with same ip still matches by ip', () => {
  const r = matchFound([M('p', 'plazma', '192.168.1.40'), M('k', 'kama', '192.168.1.41')], [Fd('192.168.1.40', 'plazma')]);
  assert.deepEqual(r, { matches: { '192.168.1.40': 'p' }, ambiguous: [] });
});

