// Puts a version in the address of what a deployment sends, so that a browser may keep it for good and never asks
// again until it changes (docs/PERFORMANCE.md, "What a browser keeps"). Run on a copy of web/ that is about to be
// published, after tools/slim.mjs, never on the checkout you work in:
//   node tools/version_urls.mjs <dir>         (--dry: does all but write, on web/ itself: tools/check.sh's static checks)
// 1. A folder of data, models or pictures: data/shibuya/ is asked for as data/shibuya~<hash of all in it>/. The files
//    stay where they are: vercel.json's rewrites drop the "~<hash>", whatever it is, so a page opened before a
//    deployment still finds them. Every address made from the folder's own (DATA + 'far.json') carries it.
// 2. A script, a stylesheet or one of data/'s own lists: <name>?v=<hash of its text>, with what it starts in turn.
// Only for a host that does both of those (Vercel): GitHub Pages has no rewrites and ten minutes for every file.
// Not touched: films/ and reef/ (a film's index and the reef's pages name their files themselves), which keep
// the hour they had. Nothing is written unless every step worked.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[2] && path.resolve(process.argv[2]);
if (!root || !fs.existsSync(path.join(root, 'index.html'))) { console.error('usage: node tools/version_urls.mjs <a copy of web/>'); process.exit(2); }
const has = p => fs.existsSync(path.join(root, p)), read = p => fs.readFileSync(path.join(root, p));
const hash = l => { const h = crypto.createHash('sha256'); for (const b of l) h.update(b); return h.digest('hex').slice(0, 10); };
const list = d => fs.readdirSync(path.join(root, d), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
  .flatMap(e => (e.isDirectory() ? list(`${d}/${e.name}`) : [`${d}/${e.name}`]));

const folders = {};
const folder = d => folders[d] || (folders[d] = hash(list(d).flatMap(f => [f, '\0', read(f)])));
for (const top of ['data', 'assets']) for (const e of fs.readdirSync(path.join(root, top), { withFileTypes: true })) if (e.isDirectory()) folder(`${top}/${e.name}`);
folder('vendor'); folder('plates');
const cities = Object.fromEntries(Object.entries(folders).filter(([d]) => d.startsWith('data/')).map(([d, h]) => [d.slice(5), `~${h}`]));

// the folders named in a text, from the site's root: 'assets/people/', `data/${id}/`, url(assets/fonts/, './vendor/'
const inFolders = t => t
  .replace(/(['"`(](?:\.\/)?)((?:data|assets)\/[\w-]+|vendor|plates)\//g, (m, q, d) => (folders[d] ? `${q}${d}~${folders[d]}/` : m))
  .replace(/(['"`])data\/\$\{([\w.]+)\}\//g, (m, q, id) => `${q}data/\${${id}}\${OEV(${id})}/`);

// what a script starts or reads in turn, named from the site's root: a worker, what the worker takes in, data/'s lists
const LISTS = /(['"`])(data\/[\w-]+\.json)\1/g, WORKER = /(new Worker\(\s*new URL\(\s*)(['"])([\w./-]+\.js)\2/g;
const TAKES = /importScripts\(([^()]*)\)/g, NAMES = /(['"])([\w./-]+\.js)\1/g;
const raw = new Map(), sums = new Map(), done = new Map();
const base = f => {
  if (!raw.has(f)) {
    if (!has(f)) throw new Error(`${f} is named but is not there`);
    const t = read(f).toString('utf8');
    raw.set(f, f.endsWith('.json') ? t : inFolders(t));
  }
  return raw.get(f);
};
const starts = f => (f.endsWith('.json') ? [] : [...[...base(f).matchAll(LISTS)].map(m => m[2]), ...[...base(f).matchAll(WORKER)].map(m => m[3]),
  ...[...base(f).matchAll(TAKES)].flatMap(m => [...m[1].matchAll(NAMES)].map(n => n[2]))]);
// a file's address: its version is that of its text and of all it starts (pack.js and its worker start each other)
const versioned = f => {
  if (!sums.has(f)) {
    const all = new Set([f]);
    for (const g of all) for (const n of starts(g)) all.add(n);
    sums.set(f, hash([...all].sort().flatMap(g => [g, '\0', base(g)])));
  }
  return `${f}?v=${sums.get(f)}`;
};
function text(f) {
  let t = base(f);
  t = t.replace(LISTS, (m, q, u) => `${q}${versioned(u)}${q}`);
  t = t.replace(WORKER, (m, a, q, u) => `${a}${q}${versioned(u)}${q}`);
  t = t.replace(TAKES, (m, a) => `importScripts(${a.replace(NAMES, (n, q, u) => `${q}${versioned(u)}${q}`)})`);
  if (f === 'index.html') {
    t = t.replace(/(<(?:script|link)\b[^>]*?\b(?:src|href)=")([\w/-]+\.(?:js|css))"/g, (m, a, u) => `${a}${versioned(u)}"`);
    t = t.replace(/(from\s*['"]\.\/)([\w/-]+\.js)(['"])/g, (m, a, u, q) => `${a}${versioned(u)}${q}`);
    t = t.replace(/(const FILES = \[)([^\]]*)\]/, (m, a, l) => `${a}${l.replace(/'([^']+)'/g, (n, u) => `'${versioned(u)}'`)}]`);
    t = t.replace(/<link rel="stylesheet"/, `<script>window.OEV = (m => id => m[id] || '')(${JSON.stringify(cities)}); // each city's folder's version (tools/version_urls.mjs)</script>\n$&`);
  }
  done.set(f, t);
  return t;
}

const page = text('index.html');
// the rest of the page's scripts (workers' own, added as the game goes), without the reef's and the libraries
for (const f of [...fs.readdirSync(root).filter(n => /\.(js|css)$/.test(n)), ...list('game').filter(n => /\.(js|css)$/.test(n))]) text(f);
const all = [...done.values()].join('\n');
const need = [[/OEV = /, 'the page does not define OEV'], [/game\/game\.js\?v=/, 'the game\'s scripts'], [/data\/\$\{cityId\}\$\{OEV\(cityId\)\}\//, 'the city\'s folder'], [/"three": "\.\/vendor~/, 'the import map'], [/pack-worker\.js\?v=/, 'the worker']];
for (const [re, what] of need) if (!re.test(all)) throw new Error(`no version in ${what}`);
const left = all.replace(/^\s*\/\/.*$/gm, '').match(/['"`(](?:\.\/)?(?:data\/(?:\$\{\w|[\w-]+[/.])|assets\/|vendor\/|plates\/)[^'"`)]*/g) || [];
const plain = left.filter(u => !/~|\?v=|\$\{OEV/.test(u));
if (plain.length) throw new Error(`no version in ${[...new Set(plain)].join('  ')}`);
if (!process.argv.includes('--dry')) for (const [f, t] of done) fs.writeFileSync(path.join(root, f), t);
console.log(`version_urls: ${Object.keys(folders).length} folders, ${(page.match(/\?v=/g) || []).length} addresses in the page, ${done.size} files`);
