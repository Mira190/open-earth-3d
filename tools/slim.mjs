// What a deployment sends, made smaller without changing what it draws (docs/PERFORMANCE.md, "What a deployment
// sends"). Run on a copy of web/ that is about to be published, never on the checkout you work in:
//   node tools/slim.mjs <dir>
// 1. Scripts and stylesheets lose their comments and white space (esbuild). Names are kept as they are: three.js
//    tells two shader programs apart by the text of a material's onBeforeCompile, and shortened names could make
//    two different ones read the same. Without esbuild (no network at build time) they are published as written.
// 2. The .glb models are gzipped where that saves a twentieth or more: neither host compresses that type, and meshopt's
//    output is meant to be compressed again. web/gltf.js inflates what starts with gzip's two bytes. pipeline/pack.py's
//    .bin packs are gzipped already.
// A step that fails leaves the files it was on untouched and does not stop the deployment.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const ESBUILD = 'esbuild@0.28.2';
const root = process.argv[2] && path.resolve(process.argv[2]);
if (!root || !fs.existsSync(path.join(root, 'index.html'))) { console.error('usage: node tools/slim.mjs <a copy of web/>'); process.exit(2); }

const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (e.isFile()) files.push(p);
  }
})(root);
const size = l => l.reduce((s, f) => s + fs.statSync(f).size, 0), MB = n => (n / 1048576).toFixed(2);

const code = files.filter(f => /\.(js|css)$/.test(f) && !/\.min\.js$/.test(f));
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-'));
try {
  const before = size(code), run = process.env.ESBUILD ? [process.env.ESBUILD] : ['npx', '--yes', ESBUILD];
  execFileSync(run[0], [...run.slice(1), ...code.map(f => path.relative(root, f)), '--minify-whitespace', '--charset=utf8', '--legal-comments=inline',
    '--log-level=error', `--outdir=${out}`, '--outbase=.'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'], timeout: 180000 });
  const made = code.map(f => [path.join(out, path.relative(root, f)), f]);
  for (const [a, f] of made) if (!fs.existsSync(a) || (!fs.statSync(a).size && fs.statSync(f).size)) throw new Error(`nothing came back for ${path.relative(root, f)}`);
  for (const [a, f] of made) fs.copyFileSync(a, f);
  console.log(`slim: ${code.length} scripts and stylesheets, ${MB(before)} -> ${MB(size(code))} MB`);
} catch (e) { console.warn(`slim: scripts published as written (${String(e.message || e).split('\n')[0]})`); }
fs.rmSync(out, { recursive: true, force: true });

let n = 0, was = 0, now = 0;
for (const f of files) {
  if (!f.endsWith('.glb')) continue;
  const b = fs.readFileSync(f);
  if (b.length < 1024 || b.readUInt32LE(0) !== 0x46546c67) continue; // (gzipped already, or no model)
  const z = zlib.gzipSync(b, { level: 9 });
  if (z.length > b.length * 0.95) continue;
  fs.writeFileSync(f, z); n++; was += b.length; now += z.length;
}
console.log(`slim: ${n} models gzipped, ${MB(was)} -> ${MB(now)} MB`);
