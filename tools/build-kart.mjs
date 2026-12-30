// Kart sürümünü derler: www/ → tek dosya → release/kart/index.html.gz (FluidNC'nin iç hafızasına yüklenir).
// Kullanım: npm run kart
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 4 MB'lık kartın iç hafızası yaklaşık 192 KB ve içinde config.yaml da durur; FigUI (155 KB) sığıyor
export const MAX_BYTES = 150 * 1024;

// Arayüz yatay ekran içindir: dikey tutulan telefonda uyarı çıkar, alt şerit ve DUR görünür kalır
const PORTRAIT_CSS = '@media (orientation:portrait) and (max-width:700px){#main{position:relative}#main>*{visibility:hidden}'
  + '#main::after{content:"Telefonu yan çevirin";position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:32px;text-align:center}'
  + '#strip .pos,#strip .fname{display:none}#strip{justify-content:space-between}}';

const kartPlugin = {
  name: 'kart',
  setup(b) {
    // Sahte kart ve örnek dosya yalnız geliştirme içindir
    b.onLoad({ filter: /[\\/]js[\\/]dev[\\/]/ }, () => ({ contents: 'export class FakeSerial {}\nexport const SAMPLE_SD = null;' }));
    // Resimlerin küçültülmüş WebP kopyaları
    b.onResolve({ filter: /\.png$/ }, (a) => ({ path: path.join(ROOT, 'tools/kart-img', path.basename(a.path, '.png') + '.webp') }));
  },
};

export async function buildKart() {
  const { version } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const r = await build({
    entryPoints: { app: path.join(ROOT, 'www/js/app.js'), style: path.join(ROOT, 'www/css/app.css') },
    bundle: true, minify: true, write: false, outdir: 'out', format: 'esm', target: 'es2020', charset: 'utf8',
    loader: { '.webp': 'dataurl', '.woff2': 'dataurl' }, plugins: [kartPlugin], logLevel: 'error',
  });
  const out = (ext) => r.outputFiles.find((f) => f.path.endsWith(ext)).text;
  // Değiştirmeler işlevle yapılır: koddaki "$&" gibi diziler yorumlanmasın
  const put = (s, from, to) => {
    if (!s.includes(from)) throw new Error('index.html beklenen satırı içermiyor: ' + from);
    return s.replace(from, () => to);
  };
  let html = readFileSync(path.join(ROOT, 'www/index.html'), 'utf8');
  html = put(html, '<link rel="stylesheet" href="css/app.css">', `<style>${out('.css')}${PORTRAIT_CSS}</style>`);
  html = put(html, '<script type="module" src="js/app.js"></script>',
    `<script>window.PLAZMA_KART=${JSON.stringify(version)}</script>\n<script type="module">${out('.js')}</script>`);
  return { html, gz: gzipSync(html, { level: 9 }), version };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { gz, version } = await buildKart();
  if (gz.length > MAX_BYTES) throw new Error(`Dosya karta sığmayabilir: ${gz.length} bayt (sınır ${MAX_BYTES})`);
  const dir = path.join(ROOT, 'release/kart');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'index.html.gz'), gz);
  console.log(`Hazır: release/kart/index.html.gz · v${version} · ${(gz.length / 1024).toFixed(1)} KB`);
}
