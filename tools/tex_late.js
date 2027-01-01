// A desktop's pictures in BC7 blocks (web/tex.js late): what the page's textures hold on the GPU before the swap and
// after it, and whether the picture moved. The game is held at one instant (its clock and its weather stand still) and
// the same frame drawn with the pixels and with the blocks; the two are compared, texel error and all, as a player
// sees them.
//   python3 -m http.server 8800 --directory web &
//   xvfb-run -a node tools/tex_late.js [city]      SHOTS=dir keeps the pairs. Exits 1 on a page error, no saving, or under MIN_DB (45)
const { chromium } = require('playwright');
const fs = require('fs');
const [,, city = 'shibuya'] = process.argv;
const MIN = +(process.env.MIN_DB || 45);
(async () => {
  const b = await chromium.launch(process.env.DISPLAY
    ? { headless: false, args: ['--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=gl', '--disable-gpu-sandbox'] }
    : { args: ['--ignore-gpu-blocklist', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const t00 = Date.now(), ctx = await b.newContext({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(t => {
    try { localStorage.setItem('oe3d-quality', t); localStorage.setItem('oe3d-onboard', '1'); } catch (e) { /* storage blocked */ }
    // the bytes each texture holds: storage by its format, freed when it is deleted
    const P = WebGL2RenderingContext.prototype, live = window.__tex = new Map();
    const BPP = { 0x8058: 4, 0x8C43: 4, 0x8229: 1, 0x822B: 2, 0x881A: 8, 0x81A6: 4, 0x81A5: 2, 0x822F: 4, 0x8C3A: 4, 0x8E8C: 1, 0x8E8D: 1 };
    let unit = 0; const at = {};
    const a = P.activeTexture, bi = P.bindTexture, st = P.texStorage2D, de = P.deleteTexture;
    P.activeTexture = function (u) { unit = u; return a.call(this, u); };
    P.bindTexture = function (t2, x) { at[unit + ':' + t2] = x; return bi.call(this, t2, x); };
    P.texStorage2D = function (t2, l, f, w, h) { let s = 0; for (let i = 0, x = w, y = h; i < l; i++, x = Math.max(1, x >> 1), y = Math.max(1, y >> 1)) s += (f === 0x8E8C || f === 0x8E8D) ? Math.ceil(x / 4) * Math.ceil(y / 4) * 16 : x * y * (BPP[f] || 4); live.set(at[unit + ':' + t2], s); return st.apply(this, arguments); };
    P.deleteTexture = function (x) { live.delete(x); return de.call(this, x); };
  }, process.env.TIER || 'high');
  const p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => errors.push(String(e).slice(0, 200)));
  p.on('console', m => { if (process.env.LOG && /^late:/.test(m.text())) console.log(((Date.now() - t00) / 1000).toFixed(0) + ' s', m.text()); if (/^tex:|GL_INVALID|WebGL: INVALID/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  await p.goto(`http://localhost:${process.env.PORT || 8800}/?tex=blocks#play-${city}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await p.waitForFunction(() => window.__game && document.querySelector('#g-loader').hidden, null, { timeout: 400000, polling: 500 });
  const r = await p.evaluate(async () => {
    const g = window.__game, pack = g.Wd.packLate, R = g.atmos.composer.renderer, sum = () => [...window.__tex.values()].reduce((s, x) => s + x, 0) / 1048576;
    g.Wd.packLate = () => Promise.resolve(); // (the game's own call waits for this one)
    await g.lateReady();
    const late = OETex.late; // (what it waits for, waited for now: the pictures all in, while frames still go by)
    OETex.late = () => null; await pack(); OETex.late = late;
    console.log('late: every picture in');
    await new Promise(q => setTimeout(q, 4000));
    g.hold(true); // (the simulation stands still)
    window.requestAnimationFrame = f => setTimeout(() => f(0), 1e8); // (and nothing else draws)
    await new Promise(q => setTimeout(q, 500));
    const gl = R.getContext(), W = 960, H = 600, cam = g.camera, RT = new THREE.WebGLRenderTarget(W, H), s = g.G.start.at;
    const views = [[[s[0], s[1], 1.7], [s[0] + 40, s[1] + 30, 6]], [[s[0], s[1], 60], [s[0] + 120, s[1] + 60, 0]], [[s[0] - 200, s[1] - 200, 320], [s[0] + 100, s[1] + 100, 0]]];
    const z0 = g.nav.terrain(s[0], s[1]);
    const shoot = () => views.map(([a, t]) => {
      const c = cam.clone(); c.aspect = W / H; c.updateProjectionMatrix();
      c.position.set(a[0], z0 + a[2], -a[1]); c.lookAt(t[0], z0 + t[2], -t[1]); c.updateMatrixWorld();
      R.setRenderTarget(RT); R.clear(); R.render(g.world.parent || g.world, c);
      const px = new Uint8Array(W * H * 4); R.readRenderTargetPixels(RT, 0, 0, W, H, px); R.setRenderTarget(null); return px;
    });
    console.log('late: loaded and held');
    const mb0 = sum(), A0 = shoot(), t1 = performance.now(), A = shoot(), msA = performance.now() - t1, t0 = performance.now();
    console.log('late: drawn with the pixels');
    window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 0);
    await pack();
    const secs = (performance.now() - t0) / 1000, mb1 = sum(); console.log('late: packed'); shoot(); const t2 = performance.now(), B = shoot(), msB = performance.now() - t2;
    const db = (x, y) => { let e = 0, m = 0; for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - y[i]); e += d * d; if (d > m) m = d; } return [e ? +(10 * Math.log10(65025 / (e / x.length))).toFixed(1) : 99, m]; };
    // the screens' programmes are read from their pictures (neon.js), which must have happened before the pixels went:
    // a camera in front of each in turn
    let lit = null;
    if (g.neon && g.neon.screens.length) {
      const seen = new Set(), n = new THREE.Vector3();
      for (const s of g.neon.screens) {
        n.copy(s.c).addScaledVector(s.n, 20);
        for (let i = 0; i < 3; i++) g.neon.update({ position: n }, 5);
        for (const L of g.neon.lights) if (L.userData.screen && L.color.r + L.color.g + L.color.b > 0) seen.add(L.userData.screen);
      }
      lit = [seen.size, g.neon.screens.length];
    }
    const img = px => { const c = document.createElement('canvas'); c.width = W; c.height = H; const q = c.getContext('2d'), im = q.createImageData(W, H); for (let y = 0; y < H; y++) im.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4); for (let i = 3; i < im.data.length; i += 4) im.data[i] = 255; q.putImageData(im, 0, 0); return c.toDataURL('image/png'); };
    console.log(`late: the three views drawn in ${msA.toFixed(0)} ms with the pixels, ${msB.toFixed(0)} with the blocks (a software renderer's time)`);
    return { lit, mb0, mb1, secs, gl: gl.getError(), noise: A0.map((x, i) => db(x, A[i])), pairs: A.map((x, i) => db(x, B[i])), shots: A.map((x, i) => [img(x), img(B[i])]), stats: { packed: OETex.stats.packed, kept: OETex.stats.kept, worst: OETex.stats.worst, log: OETex.stats.log } };
  });
  if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); r.shots.forEach((q, i) => q.forEach((u, k) => fs.writeFileSync(`${process.env.SHOTS}/${city}-${i}-${k ? 'blocks' : 'pixels'}.png`, Buffer.from(u.split(',')[1], 'base64')))); }
  const ok = !errors.length && (!r.lit || r.lit[0] > 0) && !r.gl && r.mb1 < r.mb0 && r.pairs.every(q => q[0] >= MIN);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${city}: textures ${r.mb0.toFixed(0)} -> ${r.mb1.toFixed(0)} MB, ${r.stats.packed} packed (worst ${(+r.stats.worst).toFixed(1)} dB), ${r.stats.kept} kept, ${r.secs.toFixed(0)} s in the Worker; the same frame: ${r.pairs.map(q => `${q[0]} dB, at most ${q[1]} of 255`).join('; ')} (the same frame twice: ${r.noise.map(q => q[0]).join(', ')} dB)${r.gl ? `; GL error ${r.gl}` : ''}`);
  if (process.env.LOG) for (const l of r.stats.log) console.log('    ', JSON.stringify(l));
  if (r.lit) console.log(`     the big screens light the street still: ${r.lit[0]} of ${r.lit[1]}`);
  for (const e of [...new Set(errors)].slice(0, 8)) console.log('     error:', e);
  await b.close();
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
