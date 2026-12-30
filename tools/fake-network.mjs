// Ağdaki sahte FluidNC 4.1.1 kartı: HTTP (/command, /upload, /sd) + aynı kapıda WebSocket. Makine: FakeSerial.
// Kullanım: node tools/fake-network.mjs --ip 127.0.0.2 --port 8080 --name plazma
//   --page release/kart/index.html.gz → kart sürümü http://127.0.0.2:8080/ adresinden açılır
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { FakeSerial } from '../www/js/dev/fake-serial.js';

// multipart gövde → [{ filename, data }]
function parts(body, boundary) {
  const text = body.toString('latin1');
  return text.split('--' + boundary).slice(1, -1).map((p) => {
    const i = p.indexOf('\r\n\r\n');
    return { filename: p.slice(0, i).match(/filename="([^"]*)"/)?.[1] ?? null, data: Buffer.from(p.slice(i + 4, -2), 'latin1') };
  });
}

export async function startFakeNetwork({ ip = '127.0.0.1', port = 0, name = 'plazma', page = null } = {}) {
  const board = new FakeSerial();
  board.alarmOnReset = true;
  board.wcoEvery = 10;
  const opts = { failUpload: false, truncate: 0 }; // test ayarları
  let client = null; // en son bağlanan kazanır
  const requests = [];
  board.onData((b) => { if (client?.readyState === 1) client.send(b, { binary: true }); });

  const list = (status) => JSON.stringify({
    files: [...board.files].map(([n, d]) => ({ name: n, shortname: n, size: d.length, datetime: '' })), path: '', status,
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    requests.push(req.method + ' ' + url.pathname);
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (url.pathname === '/command' && /ESP800/i.test(url.searchParams.get('plain') ?? '')) {
      res.end(`FW version: FluidNC v4.1.1 (fake) # FW target:grbl-embedded  # FW HW:Direct SD  # primary sd:/sd # secondary sd:none  # authentication:no # webcommunication: Sync: ${server.address().port} # hostname:${name} # axis:3`);
      return;
    }
    if (url.pathname === '/upload' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const f = parts(Buffer.concat(chunks), req.headers['content-type'].match(/boundary=(.+)$/)[1]).find((p) => p.filename);
        const want = Number(url.searchParams.get(f.filename + 'S'));
        if (opts.failUpload || want !== f.data.length) { res.end(list('Upload failed')); return; }
        board.files.set(f.filename.replace(/^\//, ''), new Uint8Array(f.data.subarray(0, f.data.length - opts.truncate)));
        res.end(list('Ok'));
      });
      return;
    }
    if (page && url.pathname === '/') { // karta yüklenmiş index.html.gz; hareket sürerken verilmez (FluidNC gibi)
      res.setHeader('Content-Type', 'text/html');
      if (/^(Run|Jog|Home)/.test(board.state)) { res.end('hareket sürüyor'); return; }
      res.setHeader('Content-Encoding', 'gzip');
      res.end(readFileSync(page));
      return;
    }
    if (url.pathname.startsWith('/sd/')) {
      const data = board.files.get(decodeURIComponent(url.pathname.slice(4)));
      if (data) { res.end(Buffer.from(data)); return; }
    }
    res.statusCode = 404;
    res.end('yok');
  });
  const wss = new WebSocketServer({ server });
  let id = 0;
  wss.on('connection', async (ws) => {
    client?.close();
    client = ws;
    await board.open();
    ws.send(`currentID:${id}`);
    ws.send(`CURRENT_ID:${id++}`);
    ws.on('message', (d) => board.write(Uint8Array.from([...d.toString('utf8')].map((c) => c.charCodeAt(0)))));
  });
  const ping = setInterval(() => { if (client?.readyState === 1) client.send('PING\n'); }, 1000);
  await new Promise((ok, no) => { server.once('error', no); server.listen(port, ip, ok); });
  return {
    board, opts, requests, ip, port: server.address().port,
    dropClient() { client?.terminate(); },
    powerCycle() { board.powerCycle(); client?.terminate(); },
    close() { clearInterval(ping); for (const c of wss.clients) c.terminate(); wss.close(); server.closeAllConnections(); server.close(); board._stopJob(); },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const opt = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
  const n = await startFakeNetwork({ ip: opt('ip', '127.0.0.1'), port: Number(opt('port', 8080)), name: opt('name', 'plazma'), page: opt('page', null) });
  n.board.lineMs = 100;
  // Makine alanı gerçek makinedeki gibi (app.js'deki sahte kartla aynı)
  for (const [ax, max, pos] of [['x', '1750.000', 'true'], ['y', '3150.000', 'false'], ['z', '100.000', 'true']]) {
    Object.assign(n.board.settings, {
      [`$/axes/${ax}/max_travel_mm`]: max, [`$/axes/${ax}/homing/mpos_mm`]: '0.000', [`$/axes/${ax}/homing/positive_direction`]: pos,
    });
  }
  n.board.wco = [-900, 650, -40];
  n.board.mpos = [-850, 620, -30];
  n.board.files.set('agdan.nc', new TextEncoder().encode('G21\r\nG90\r\nG0 X10 Y10\r\nM3 S1000\r\nG1 X60 Y10 F2500\r\nG1 X60 Y60\r\nG1 X10 Y60\r\nG1 X10 Y10\r\nM5\r\nM30\r\n'));
  console.log(`sahte kart "${opt('name', 'plazma')}": http://${n.ip}:${n.port}`);
}
