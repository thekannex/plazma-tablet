// Kart sürümü: program FluidNC kartının içinden tek sayfa olarak açılır
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { boardMachine, guardUnload } from '../www/js/board-page.js';
import { buildKart, MAX_BYTES } from '../tools/build-kart.mjs';

test('tablet uygulamasında kart sürümü kapalıdır', () => {
  assert.equal(boardMachine({ hostname: 'localhost', port: '' }, undefined), null);
});

test('kart sürümü sayfanın açıldığı adrese bağlanır', () => {
  const m = boardMachine({ hostname: '192.168.1.40', port: '' }, '0.1.0');
  assert.equal(m.lastIp, '192.168.1.40');
  assert.equal(m.port, 80);
  assert.equal(m.wsPort, 80);
  assert.notEqual(m.id, 'usb');
  const n = boardMachine({ hostname: 'plazma.local', port: '8080' }, '0.1.0');
  assert.deepEqual([n.lastIp, n.port, n.wsPort], ['plazma.local', 8080, 8080]);
});

test('kesim sürerken sayfa kapatılırsa tarayıcı onay sorar, boştayken sormaz', () => {
  const win = new EventTarget();
  let busy = false;
  guardUnload(win, () => busy);
  const fire = () => { const e = new Event('beforeunload', { cancelable: true }); win.dispatchEvent(e); return e.defaultPrevented; };
  assert.equal(fire(), false);
  busy = true;
  assert.equal(fire(), true);
});

test('derleme: tek dosya, dış bağlantı yok, karta sığar, sahte kart içinde değil', async () => {
  const { gz, html } = await buildKart();
  assert.equal(gunzipSync(gz).toString('utf8'), html);
  assert.ok(gz.length <= MAX_BYTES, `${gz.length} bayt`);
  assert.match(html, /PLAZMA_KART\s*=\s*"\d+\.\d+\.\d+"/);
  assert.doesNotMatch(html, /<link rel="stylesheet"|<script[^>]+src=/);
  assert.doesNotMatch(html, /url\((?!["']?data:)/);
  assert.doesNotMatch(html, /UC SEKIL|alarmOnReset/);
  assert.match(html, /Telefonu yan çevirin/);
  assert.equal(html.match(/<\/script>/g).length, 2);
});
