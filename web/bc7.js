// Open Earth 3D: a picture into BC7 blocks on the device: what astc.js is for a phone, for a desktop's GPU
// (docs/PERFORMANCE.md, "A desktop's pictures in blocks"). BC7 is one byte a texel where RGBA8 is four, and every
// desktop GPU since Direct3D 11 decodes it (WebGL: EXT_texture_compression_bptc).
//
// Two of BC7's eight layouts are written, whichever leaves the smaller error in a block:
//   mode 6   one line of colours: endpoints RGBA, 7 bits a channel and a shared low bit each, a 4-bit weight a texel
//            (16 steps). Every block with alpha, and most of a photograph's
//   mode 1   two lines, the texels split between them by one of 64 fixed patterns: endpoints RGB, 6 bits a channel
//            and a low bit a line, a 3-bit weight a texel. Where two materials meet in a block. The pattern is the
//            one that leaves least off its two lines, judged from the texels' covariances, so all 64 are looked at
//            and only one is encoded
// Endpoints are the ends of the texels' principal axis, refined by least squares against the weights chosen. No code
// was taken: the layout and its tables are the Khronos data format specification's (BPTC), the method the textbook one.
//
// OEBc7.encode(rgba, w, h) -> Uint8Array of ceil(w/4) * ceil(h/4) blocks of 16 bytes
// OEBc7.stats: as OEAstc.stats: reset(), db(), alphaDb()
(function (root) {
  'use strict';
  const W4 = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64], W3 = [0, 9, 18, 27, 37, 46, 55, 64];
  // the 64 patterns of two subsets: bit i is texel i's subset; and the texel of the second subset whose weight's top
  // bit is not stored (the first's is texel 0)
  const PART = [0xCCCC, 0x8888, 0xEEEE, 0xECC8, 0xC880, 0xFEEC, 0xFEC8, 0xEC80, 0xC800, 0xFFEC, 0xFE80, 0xE800, 0xFFE8, 0xFF00, 0xFFF0, 0xF000,
    0xF710, 0x008E, 0x7100, 0x08CE, 0x008C, 0x7310, 0x3100, 0x8CCE, 0x088C, 0x3110, 0x6666, 0x366C, 0x17E8, 0x0FF0, 0x718E, 0x399C,
    0xAAAA, 0xF0F0, 0x5A5A, 0x33CC, 0x3C3C, 0x55AA, 0x9696, 0xA55A, 0x73CE, 0x13C8, 0x324C, 0x3BDC, 0x6996, 0xC33C, 0x9966, 0x0660,
    0x0272, 0x04E4, 0x4E40, 0x2720, 0xC936, 0x936C, 0x39C6, 0x639C, 0x9336, 0x9CC6, 0x817E, 0xE718, 0xCCF0, 0x0FCC, 0x7744, 0xEE22];
  const ANCHOR = [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2,
    15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2, 2, 15, 15, 15, 15, 15, 2, 2, 15];

  const stats = { se: 0, sa: 0, n: 0, texels: 0,
    reset() { this.se = this.sa = this.n = this.texels = 0; },
    db() { return this.se > 0 ? 10 * Math.log10(255 * 255 / (this.se / (3 * Math.max(1, this.n)))) : 99; },
    alphaDb() { return this.sa > 0 ? 10 * Math.log10(255 * 255 / (this.sa / Math.max(1, this.texels))) : 99; } };

  const px = new Float32Array(64), cov = new Float64Array(10), axis = new Float64Array(4), mean = new Float64Array(4);
  const lo = new Float64Array(4), hi = new Float64Array(4), d = new Float64Array(4), sa = new Float64Array(4), sb = new Float64Array(4);
  const q = new Uint8Array(8), w6 = new Uint8Array(16), w1 = new Uint8Array(16), E6 = new Uint8Array(8), E1 = new Uint8Array(12), e8 = new Float64Array(8);

  // the ends of the principal axis of the texels in `mask`, over C channels, into lo and hi
  function line(mask, C) {
    let n = 0;
    mean.fill(0); cov.fill(0);
    for (let i = 0; i < 16; i++) if ((mask >> i) & 1) { n++; for (let c = 0; c < C; c++) mean[c] += px[4 * i + c]; }
    for (let c = 0; c < C; c++) mean[c] /= n;
    for (let i = 0; i < 16; i++) if ((mask >> i) & 1) {
      const r = px[4 * i] - mean[0], g = px[4 * i + 1] - mean[1], b = px[4 * i + 2] - mean[2], a = C > 3 ? px[4 * i + 3] - mean[3] : 0;
      cov[0] += r * r; cov[1] += r * g; cov[2] += r * b; cov[3] += r * a; cov[4] += g * g; cov[5] += g * b; cov[6] += g * a; cov[7] += b * b; cov[8] += b * a; cov[9] += a * a;
    }
    // (power iteration from the covariance's longest row: from the diagonal it can start square to the axis)
    const dr = cov[0], dg = cov[4], db = cov[7], da = cov[9];
    let x, y, z, w;
    if (dr >= dg && dr >= db && dr >= da) { x = cov[0]; y = cov[1]; z = cov[2]; w = cov[3]; } else if (dg >= db && dg >= da) { x = cov[1]; y = cov[4]; z = cov[5]; w = cov[6]; }
    else if (db >= da) { x = cov[2]; y = cov[5]; z = cov[7]; w = cov[8]; } else { x = cov[3]; y = cov[6]; z = cov[8]; w = cov[9]; }
    for (let k = 0; k < 4; k++) {
      const l = Math.sqrt(x * x + y * y + z * z + w * w);
      if (l < 1e-9) { x = y = z = w = 0; break; }
      x /= l; y /= l; z /= l; w /= l;
      const X = cov[0] * x + cov[1] * y + cov[2] * z + cov[3] * w, Y = cov[1] * x + cov[4] * y + cov[5] * z + cov[6] * w, Z = cov[2] * x + cov[5] * y + cov[7] * z + cov[8] * w, V = cov[3] * x + cov[6] * y + cov[8] * z + cov[9] * w;
      x = X; y = Y; z = Z; w = V;
    }
    const l = Math.sqrt(x * x + y * y + z * z + w * w) || 1;
    axis[0] = x / l; axis[1] = y / l; axis[2] = z / l; axis[3] = w / l;
    let a = Infinity, b = -Infinity;
    for (let i = 0; i < 16; i++) if ((mask >> i) & 1) {
      let t = 0;
      for (let c = 0; c < C; c++) t += (px[4 * i + c] - mean[c]) * axis[c];
      if (t < a) a = t;
      if (t > b) b = t;
    }
    for (let c = 0; c < C; c++) { lo[c] = mean[c] + axis[c] * a; hi[c] = mean[c] + axis[c] * b; }
  }
  // the weights of the texels in `mask` against the endpoints as a decoder will have them (e8: the first's C, then the
  // second's at 4); returns the squared error, and leaves the least-squares endpoints in lo and hi when `fit`
  function weigh(mask, C, W, out, fit) {
    const top = W.length - 1;
    let dd = 0, err = 0, saa = 0, sab = 0, sbb = 0;
    for (let c = 0; c < C; c++) { d[c] = e8[4 + c] - e8[c]; dd += d[c] * d[c]; sa[c] = sb[c] = 0; }
    const k = dd > 0 ? 1 / dd : 0;
    for (let i = 0; i < 16; i++) if ((mask >> i) & 1) {
      let t = 0;
      for (let c = 0; c < C; c++) t += (px[4 * i + c] - e8[c]) * d[c];
      t *= k;
      let s = Math.round(t * top);
      s = s < 0 ? 0 : s > top ? top : s;
      const u = t * 64;
      if (s > 0 && Math.abs(W[s - 1] - u) < Math.abs(W[s] - u)) s--; else if (s < top && Math.abs(W[s + 1] - u) < Math.abs(W[s] - u)) s++;
      out[i] = s;
      const b = W[s] / 64, a = 1 - b;
      for (let c = 0; c < C; c++) {
        const v = Math.floor(((64 - W[s]) * e8[c] + W[s] * e8[4 + c] + 32) / 64) - px[4 * i + c];
        err += v * v;
        if (fit) { sa[c] += a * px[4 * i + c]; sb[c] += b * px[4 * i + c]; }
      }
      saa += a * a; sab += a * b; sbb += b * b;
    }
    const det = saa * sbb - sab * sab;
    if (fit) {
      if (det < 1e-4) return -1 - err; // (all on one step: nothing to refine)
      for (let c = 0; c < C; c++) { lo[c] = (sa[c] * sbb - sb[c] * sab) / det; hi[c] = (sb[c] * saa - sa[c] * sab) / det; }
    }
    return err;
  }
  // an endpoint in 7 bits a channel and a shared low bit: the low bit that leaves less error (1 where alpha must be whole)
  function store6(v, at, solid) {
    let best = Infinity, bp = 1;
    for (let p = solid ? 1 : 0; p < 2; p++) {
      let e = 0;
      for (let c = 0; c < (solid ? 3 : 4); c++) { const s = Math.max(0, Math.min(127, Math.round((v[c] - p) / 2))) * 2 + p - v[c]; e += s * s; }
      if (e < best) { best = e; bp = p; }
    }
    for (let c = 0; c < 4; c++) { q[at + c] = c === 3 && solid ? 127 : Math.max(0, Math.min(127, Math.round((v[c] - bp) / 2))); e8[at + c] = q[at + c] * 2 + bp; }
    return bp;
  }
  const P6 = [0, 0], T6 = new Uint8Array(16);
  function mode6(solid) {
    const C = solid ? 3 : 4;
    let best = Infinity;
    line(0xFFFF, C);
    for (let pass = 0; pass < 3; pass++) {
      const p0 = store6(lo, 0, solid), p1 = store6(hi, 4, solid);
      let e = weigh(0xFFFF, C, W4, T6, pass < 2);
      const stop = e < 0;
      if (stop) e = -1 - e;
      if (e < best) { best = e; w6.set(T6); E6.set(q); P6[0] = p0; P6[1] = p1; }
      if (stop || e === 0) break;
    }
    return best;
  }
  // mode 1's endpoints: 6 bits a channel, one low bit for both ends of a line; seven bits stand for eight (the top one again)
  const x7 = v => (v << 1) | (v >> 6);
  const P1 = [0, 0], T1 = new Uint8Array(16), Q1 = new Uint8Array(6);
  let part = 0;
  function mode1(limit) {
    // the pattern whose two sets lie closest to a line each: a set's spread off its line is its covariance's trace less
    // the largest eigenvalue, which |C|_F bounds from above and stands for well enough to choose by
    let S = Infinity;
    for (let p = 0; p < 64; p++) {
      let off = 0;
      for (let s = 0; s < 2 && off < S; s++) {
        const m = s ? PART[p] : ~PART[p] & 0xFFFF;
        let n = 0, r = 0, g = 0, b = 0, rr = 0, rg = 0, rb = 0, gg = 0, gb = 0, bb = 0;
        for (let i = 0, k = 0; i < 16; i++, k += 4) if ((m >> i) & 1) { const x = px[k], y = px[k + 1], z = px[k + 2]; n++; r += x; g += y; b += z; rr += x * x; rg += x * y; rb += x * z; gg += y * y; gb += y * z; bb += z * z; }
        rr -= r * r / n; rg -= r * g / n; rb -= r * b / n; gg -= g * g / n; gb -= g * b / n; bb -= b * b / n;
        const tr = rr + gg + bb, f = Math.sqrt(rr * rr + gg * gg + bb * bb + 2 * (rg * rg + rb * rb + gb * gb));
        off += Math.max(0, tr - f) + tr / 196; // (and what 8 steps along the line cannot tell apart: a twelfth of a step squared)
      }
      if (off < S) { S = off; part = p; }
    }
    let sum = 0;
    for (let s = 0; s < 2; s++) {
      const m = s ? PART[part] : ~PART[part] & 0xFFFF;
      let best = Infinity;
      line(m, 3);
      for (let pass = 0; pass < 2; pass++) {
        let be = Infinity, bp = 0;
        for (let p = 0; p < 2; p++) {
          let e = 0;
          for (let c = 0; c < 6; c++) { const v = c < 3 ? lo[c] : hi[c - 3], u = Math.max(0, Math.min(63, Math.round((v * 127 / 255 - p) / 2))), w = x7(u * 2 + p) - v; e += w * w; }
          if (e < be) { be = e; bp = p; }
        }
        for (let c = 0; c < 6; c++) { const v = c < 3 ? lo[c] : hi[c - 3]; Q1[c] = Math.max(0, Math.min(63, Math.round((v * 127 / 255 - bp) / 2))); e8[c < 3 ? c : c + 1] = x7(Q1[c] * 2 + bp); }
        let e = weigh(m, 3, W3, T1, pass < 1);
        const stop = e < 0;
        if (stop) e = -1 - e;
        if (e < best) { best = e; for (let i = 0; i < 16; i++) if ((m >> i) & 1) w1[i] = T1[i]; E1.set(Q1, 6 * s); P1[s] = bp; }
        if (stop || e === 0) break;
      }
      sum += best;
      if (sum >= limit) return Infinity;
    }
    return sum;
  }

  let out = null, base = 0, bit = 0;
  const put = (v, bits) => { for (let j = 0; j < bits; j++, bit++) if ((v >> j) & 1) out[base + (bit >> 3)] |= 1 << (bit & 7); };
  function block(src, w, h, bx, by) {
    let solid = true;
    for (let y = 0, n = 0; y < 4; y++) {
      const sy = Math.min(h - 1, by + y) * w;
      for (let x = 0; x < 4; x++, n += 4) {
        const i = 4 * (sy + Math.min(w - 1, bx + x));
        px[n] = src[i]; px[n + 1] = src[i + 1]; px[n + 2] = src[i + 2]; px[n + 3] = src[i + 3];
        if (src[i + 3] !== 255) solid = false;
      }
    }
    if (!solid) { // what is cut away has no colour of its own: it takes the mean of what shows, as in astc.js
      let r = 0, g = 0, b = 0, s = 0;
      for (let k = 0; k < 64; k += 4) { const a = px[k + 3]; r += px[k] * a; g += px[k + 1] * a; b += px[k + 2] * a; s += a; }
      if (s > 0) for (let k = 0; k < 64; k += 4) if (px[k + 3] < 8) { px[k] = r / s; px[k + 1] = g / s; px[k + 2] = b / s; }
    }
    const e6 = mode6(solid);
    // (a second line is tried only where the first leaves an error worth the time: over one level a channel)
    const e1 = solid && e6 > 48 ? mode1(e6) : Infinity, two = e1 < e6;
    if (solid) stats.se += two ? e1 : e6;
    else for (let i = 0; i < 16; i++) {
      const W = W4[w6[i]], f = px[4 * i + 3] / 255;
      for (let c = 0; c < 4; c++) { const v = Math.floor(((64 - W) * (E6[c] * 2 + P6[0]) + W * (E6[4 + c] * 2 + P6[1]) + 32) / 64) - px[4 * i + c]; if (c < 3) stats.se += v * v * f; else stats.sa += v * v; }
    }
    if (solid) stats.n += 16; else for (let k = 3; k < 64; k += 4) stats.n += px[k] / 255;
    stats.texels += 16;
    bit = 0;
    if (!two) {
      if (w6[0] > 7) { // (the first texel's weight is stored without its top bit: the ends change places)
        for (let c = 0; c < 4; c++) { const t = E6[c]; E6[c] = E6[4 + c]; E6[4 + c] = t; }
        const t = P6[0]; P6[0] = P6[1]; P6[1] = t;
        for (let i = 0; i < 16; i++) w6[i] = 15 - w6[i];
      }
      put(64, 7);
      for (let c = 0; c < 4; c++) { put(E6[c], 7); put(E6[4 + c], 7); }
      put(P6[0], 1); put(P6[1], 1);
      for (let i = 0; i < 16; i++) put(w6[i], i ? 4 : 3);
      return;
    }
    const m = PART[part], an = ANCHOR[part];
    for (let s = 0; s < 2; s++) if (w1[s ? an : 0] > 3) {
      for (let c = 0; c < 3; c++) { const t = E1[6 * s + c]; E1[6 * s + c] = E1[6 * s + 3 + c]; E1[6 * s + 3 + c] = t; }
      for (let i = 0; i < 16; i++) if (((m >> i) & 1) === s) w1[i] = 7 - w1[i];
    }
    put(2, 2); put(part, 6);
    for (let c = 0; c < 3; c++) { put(E1[c], 6); put(E1[3 + c], 6); put(E1[6 + c], 6); put(E1[9 + c], 6); }
    put(P1[0], 1); put(P1[1], 1);
    for (let i = 0; i < 16; i++) put(w1[i], i === 0 || i === an ? 2 : 3);
  }

  function encode(rgba, w, h) {
    const bw = (w + 3) >> 2, bh = (h + 3) >> 2;
    out = new Uint8Array(bw * bh * 16); base = 0;
    for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++, base += 16) block(rgba, w, h, i * 4, j * 4);
    const r = out;
    out = null;
    return r;
  }

  const api = { encode, stats };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OEBc7 = api;
})(typeof self !== 'undefined' ? self : globalThis);
