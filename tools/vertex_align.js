// Vertex attributes Metal cannot read as they lie. A Mac or an iPhone draws WebGL through ANGLE on Metal, where an
// attribute's stride and offset must be whole multiples of four bytes: any other (three bytes a normal, six bytes
// of three shorts) is converted into a second buffer that stays beside the first (docs/PERFORMANCE.md, "Vertices in
// fours"). Every vertexAttribPointer call the page makes is hooked; an attribute off the grid is listed with its
// buffer's size and the bytes its copy would take.
//   python3 -m http.server 8800 --directory web &
//   xvfb-run -a node tools/vertex_align.js [play-<city>|<city>|title] [MB allowed, default 1]
// TIER=low|medium|high (default low; low at a phone's size). Exits 1 over the allowance.
const { chromium } = require('playwright');
const [,, where = 'play-shibuya', allow = '1'] = process.argv;
const tier = process.env.TIER || 'low', phone = tier === 'low';
(async () => {
  const b = await chromium.launch(process.env.DISPLAY
    ? { headless: false, args: ['--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=gl', '--disable-gpu-sandbox'] }
    : { args: ['--ignore-gpu-blocklist', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 960, height: 600 }, isMobile: phone, hasTouch: phone });
  await ctx.addInitScript(t => { try { localStorage.setItem('oe3d-quality', t); localStorage.setItem('oe3d-onboard', '1'); } catch (e) { /* storage blocked */ } }, tier);
  await ctx.addInitScript(() => {
    const P = WebGL2RenderingContext.prototype, size = new Map(), found = window.__off = new Map();
    const SZ = { 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x140B: 2, 0x8D9F: 4, 0x8368: 4 }, PACKED = new Set([0x8D9F, 0x8368]);
    let bound = null;
    const bind = P.bindBuffer, data = P.bufferData;
    P.bindBuffer = function (t, x) { if (t === 0x8892) bound = x; return bind.call(this, t, x); };
    P.bufferData = function (t, d) { if (t === 0x8892 && bound) size.set(bound, typeof d === 'number' ? d : d ? d.byteLength : 0); return data.apply(this, arguments); };
    const see = (gl, i, n, type, stride, offset) => {
      const el = PACKED.has(type) ? 4 : n * SZ[type], st = stride || el;
      if (st % 4 === 0 && offset % 4 === 0) return;
      const pr = gl.getParameter(gl.CURRENT_PROGRAM);
      let name = `attribute ${i}`;
      if (pr) for (let k = gl.getProgramParameter(pr, gl.ACTIVE_ATTRIBUTES) - 1; k >= 0; k--) { const a = gl.getActiveAttrib(pr, k); if (a && gl.getAttribLocation(pr, a.name) === i) name = a.name; }
      const by = found.get(bound) || {};
      by[`${name} ${n} x ${SZ[type]} B, stride ${st}, offset ${offset}`] = Math.ceil((size.get(bound) || 0) / st) * Math.ceil(el / 4) * 4;
      found.set(bound, by);
    };
    for (const k of ['vertexAttribPointer', 'vertexAttribIPointer']) {
      const o = P[k];
      P[k] = function (i, n, type, a, s, f) { see(this, i, n, type, k === 'vertexAttribPointer' ? s : a, k === 'vertexAttribPointer' ? f : s); return o.apply(this, arguments); };
    }
  });
  const p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => errors.push(String(e).slice(0, 200)));
  await p.goto(`http://localhost:${process.env.PORT || 8800}/#${where === 'title' ? '' : where}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  if (/^play-/.test(where)) await p.waitForFunction(() => window.__game && document.querySelector('#g-loader').hidden, null, { timeout: 400000, polling: 500 });
  else if (where !== 'title') await p.waitForFunction(() => window.__city && document.getElementById('loader').hidden, null, { timeout: 400000, polling: 500 });
  await p.waitForTimeout(8000);
  const by = await p.evaluate(() => { const o = {}; for (const e of window.__off.values()) for (const [k, n] of Object.entries(e)) { (o[k] = o[k] || [0, 0])[0]++; o[k][1] += n; } return o; });
  const sum = Object.values(by).reduce((s, e) => s + e[1], 0) / 1048576, ok = sum <= +allow && !errors.length;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${where} (${tier}): ${sum.toFixed(1)} MB of vertex data copied again on Metal`);
  for (const [k, [n, bytes]] of Object.entries(by).sort((a, c) => c[1][1] - a[1][1]).slice(0, 30)) console.log(`     ${(bytes / 1048576).toFixed(2)} MB in ${n} buffers: ${k}`);
  for (const e of errors) console.log('     page error:', e);
  await b.close();
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
