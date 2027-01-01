// What a browser keeps between two visits (docs/PERFORMANCE.md, "What a browser keeps"): opens a page of a copy of web/
// that went through tools/version_urls.mjs, served as Vercel serves it (vercel.json's headers and rewrites) to a
// browser with a cache on disk, then opens it again a day and more later, and counts what the second visit asks for.
//   cp -r web /tmp/site && node tools/version_urls.mjs /tmp/site
//   xvfb-run -a node tools/keep_check.js /tmp/site [#play-shibuya] [ms each answer takes, 40]
// "A day and more later" is an Age header on every answer: older than the hour and the day an address without a
// version is kept. Fails on a file that is not found under its versioned address, on one fetched under two addresses,
// on a page error, and where more than a tenth of the files are asked for again. PLAIN=1 only counts (a copy
// without versions, to compare).
const { chromium } = require('playwright');
const fs = require('fs'), http = require('http'), os = require('os'), path = require('path'), crypto = require('crypto');
const ROOT = path.resolve(process.argv[2] || ''), HASH = process.argv[3] || '#play-shibuya', WAIT = +(process.argv[4] || 40);
if (!process.argv[2] || !fs.existsSync(path.join(ROOT, 'index.html'))) { console.error('usage: node tools/keep_check.js <a copy of web/>'); process.exit(2); }
const conf = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
const re = s => new RegExp(`^${s}$`), q = (l, u) => (l || []).every(x => x.type === 'query' && u.searchParams.has(x.key)), none = (l, u) => (l || []).every(x => !u.searchParams.has(x.key));
const TYPE = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', woff2: 'font/woff2', wasm: 'application/wasm' };
let log = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), head = { 'Cache-Control': 'public, max-age=0, must-revalidate', Age: '100000' };
  for (const h of conf.headers) if (re(h.source).test(u.pathname) && q(h.has, u) && none(h.missing, u)) for (const x of h.headers) head[x.key] = x.value;
  let p = decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname), f = path.join(ROOT, p);
  for (const r of conf.rewrites) { const m = !fs.existsSync(f) && u.pathname.match(re(r.source)); if (m) { p = r.destination.replace(/\$(\d)/g, (_, n) => m[n]); f = path.join(ROOT, p); } }
  const ok = f.startsWith(ROOT) && fs.existsSync(f) && fs.statSync(f).isFile(), e = { url: req.url, file: p, status: 200, bytes: 0 };
  log.push(e);
  setTimeout(() => {
    if (!ok) { e.status = 404; res.writeHead(404, head); res.end(); return; }
    const b = fs.readFileSync(f), tag = `"${crypto.createHash('md5').update(b).digest('hex')}"`;
    if (req.headers['if-none-match'] === tag) { e.status = 304; res.writeHead(304, { ...head, ETag: tag }); res.end(); return; }
    e.bytes = b.length;
    res.writeHead(200, { ...head, ETag: tag, 'Content-Type': TYPE[path.extname(f).slice(1)] || 'application/octet-stream', 'Content-Length': b.length }); res.end(b);
  }, WAIT);
});
(async () => {
  await new Promise(r => server.listen(0, r));
  const at = `http://localhost:${server.address().port}/`, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-'));
  const ctx = await chromium.launchPersistentContext(dir, { ...(process.env.DISPLAY ? { headless: false, args: ['--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=gl', '--disable-gpu-sandbox', '--disk-cache-size=1000000000'] }
    : { args: ['--ignore-gpu-blocklist', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disk-cache-size=1000000000'] }), viewport: { width: 800, height: 500 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('oe3d-quality', 'high'); } catch (e) { /* storage blocked */ } });
  const errors = [], visits = [];
  for (let i = 0; i < 2; i++) {
    log = [];
    const p = await ctx.newPage(), t0 = Date.now();
    p.on('pageerror', e => errors.push(String(e).slice(0, 200)));
    await p.goto(at + HASH, { waitUntil: 'domcontentloaded', timeout: 120000 });
    if (/^#./.test(HASH)) await p.waitForFunction(s => { const l = document.querySelector(s); return l && (l.hidden || l.classList.contains('out')); }, /^#play-/.test(HASH) ? '#g-loader' : '#loader', { timeout: 600000, polling: 100 });
    else await p.waitForLoadState('load'); // (the title)
    const s = (Date.now() - t0) / 1000;
    await p.waitForTimeout(10000);
    visits.push({ log, s });
    await p.close();
  }
  await ctx.close(); server.close(); fs.rmSync(dir, { recursive: true, force: true });
  const bad = [];
  visits.forEach((v, i) => console.log(`visit ${i + 1}: ${v.log.length} requests, ${v.log.filter(e => e.status === 304).length} of them "not changed", ${(v.log.reduce((s, e) => s + e.bytes, 0) / 1e6).toFixed(1)} MB, ready after ${v.s.toFixed(1)} s`));
  const again = visits[1].log;
  if (!process.env.PLAIN) {
    const two = {};
    for (const e of visits[0].log) (two[e.file] = two[e.file] || new Set()).add(e.url);
    for (const [f, s] of Object.entries(two)) if (s.size > 1) bad.push(`${f} under two addresses: ${[...s].join(' ')}`);
    for (const e of [...visits[0].log, ...again]) if (e.status === 404 && /~|\?v=/.test(e.url)) bad.push(`not found: ${e.url}`);
    if (again.length > visits[0].log.length / 10) bad.push(`${again.length} files asked for again`);
    console.log(`asked for again: ${again.map(e => `${e.url} (${e.status})`).join('  ')}`);
  }
  bad.push(...errors.map(e => `page error: ${e}`));
  for (const b of bad) console.log(`FAIL ${b}`);
  console.log(bad.length ? 'keep_check: failed' : 'keep_check: ok');
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
