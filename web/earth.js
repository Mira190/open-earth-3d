// The title screen's Earth, as a camera in orbit would film it. By day, NASA's Blue Marble
// for this month (its snow and its vegetation); by night, the Black Marble's city lights.
// The clouds drift and cast their shadows, and the sun glints off the oceans. The
// atmosphere scatters the real sun (single scattering, Rayleigh and Mie), so the limb is
// blue by day and red at the terminator. The Milky Way and the bright stars of the Yale
// catalogue stand where they really are, and the Moon sits in its real place and phase.
// The frame goes through a lens: HDR bloom, an anamorphic flare when the sun is in shot,
// a neutral tone curve, a light grade, grain and a vignette.
//
// How much of that a device gets is its quality tier (quality.js): the textures' size, the 8K
// lights, MSAA, HDR, the steps through the air, the bloom. A lost context is restored, and
// selfTest() renders the sunlit side once so a pipeline that draws nothing is caught.
//
// The globe frame is Earth-fixed and the Earth's radius is 1:
// x = cos(lat) cos(lon), y = sin(lat), z = -cos(lat) sin(lon), as in SphereGeometry's UVs.
// The textures are built by pipeline/fetch_earth.py.
'use strict';
window.OEEarth = (function () {
  const RAD = Math.PI / 180;
  const ATMO = 1.036, CLOUD = 1.0045, MOON_D = 60.27, MOON_R = 0.2727;
  const ll = (lat, lon, r = 1, out = new THREE.Vector3()) =>
    out.set(r * Math.cos(lat * RAD) * Math.cos(lon * RAD), r * Math.sin(lat * RAD), -r * Math.cos(lat * RAD) * Math.sin(lon * RAD));
  const latlon = v => { const r = v.length(); return { lat: Math.asin(v.y / r) / RAD, lon: Math.atan2(-v.z, v.x) / RAD }; };
  // Greenwich mean sidereal time in degrees: how far the Earth has turned under the stars
  const gmst = utcMs => (((280.46061837 + 360.98564736629 * (utcMs / 864e5 - 10957.5)) % 360) + 360) % 360;
  // a low-precision lunar ephemeris (after Meeus, as in game/atmosphere.js): RA and Dec in radians
  function moonRaDec(utcMs) {
    const d = utcMs / 864e5 - 10957.5, e = 23.4397 * RAD;
    const L = (218.316 + 13.176396 * d) * RAD, M = (134.963 + 13.064993 * d) * RAD, F = (93.272 + 13.229350 * d) * RAD;
    const lon = L + 6.289 * RAD * Math.sin(M), lat = 5.128 * RAD * Math.sin(F);
    return { ra: Math.atan2(Math.sin(lon) * Math.cos(e) - Math.tan(lat) * Math.sin(e), Math.cos(lon)),
      dec: Math.asin(Math.sin(lat) * Math.cos(e) + Math.cos(lat) * Math.sin(e) * Math.sin(lon)) };
  }
  // J2000 equatorial (x to RA 0, z to the north celestial pole) to galactic (x to the galactic centre)
  const GAL = [-0.0548755604, -0.8734370902, -0.4838350155, 0.4941094279, -0.4448296300, 0.7469822445, -0.8676661490, -0.1980763734, 0.4559837762];

  // sunlight through the air to a point where the sun stands at cos(zenith) mu: Kasten and
  // Young's air mass, a Rayleigh optical depth and a little aerosol
  const SUNLIGHT = `
    vec3 sunlight(float mu) {
      float z = degrees(acos(clamp(mu, -1.0, 1.0)));
      // the formula holds a little past the horizon (cloud tops still see the sun), where the
      // air mass climbs to the hundreds and only red gets through; beyond that, nothing
      float m = 1.0 / max(mu + 0.50572 * pow(max(96.07995 - z, 0.35), -1.6364), 0.004);
      return exp(-m * vec3(0.03, 0.068, 0.16)) * smoothstep(-0.07, -0.01, mu);
    }`;

  const EARTH_VS = `varying vec2 vUv; varying vec3 vPos;
    void main() { vUv = uv; vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const EARTH_FS = `
    uniform sampler2D uDay; uniform sampler2D uSurf; uniform sampler2D uClouds; uniform sampler2D uLightsMap;
    uniform vec3 uSun; uniform vec3 uCam; uniform vec2 uTexel; uniform vec2 uLightsTexel;
    uniform float uSunE; uniform float uLights; uniform float uLightsGamma; uniform float uCloudU; uniform float uCloudH; uniform float uRelief; uniform float uReady;
    uniform vec3 uFocus; uniform float uFocusAmt; uniform float uTime;
    varying vec2 vUv; varying vec3 vPos;
    ${SUNLIGHT}
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y); }
    // a cubic B-spline lookup from four bilinear taps: the lights' 10 km texels come out round, not square
    float bicubicR(sampler2D t, vec2 uv, vec2 size) {
      vec2 st = uv * size - 0.5, i = floor(st), f = fract(st);
      vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
      vec2 w2 = (1.0 + 3.0 * f + 3.0 * f * f - 3.0 * f * f * f) / 6.0, w3 = f * f * f / 6.0;
      vec2 g0 = w0 + w1, g1 = w2 + w3, h0 = (w1 / g0 - 1.0 + i + 0.5) / size, h1 = (w3 / g1 + 1.0 + i + 0.5) / size;
      return g0.y * (g0.x * texture2D(t, vec2(h0.x, h0.y)).r + g1.x * texture2D(t, vec2(h1.x, h0.y)).r) +
             g1.y * (g0.x * texture2D(t, vec2(h0.x, h1.y)).r + g1.x * texture2D(t, vec2(h1.x, h1.y)).r);
    }
    void main() {
      vec3 N0 = normalize(vPos);
      vec3 V = normalize(uCam - vPos);
      vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), N0) + vec3(0.0, 0.0, 1e-5));
      vec3 north = cross(N0, east);
      float coslat = max(length(N0.xz), 0.04);
      vec4 s = texture2D(uSurf, vUv);
      // relief: the slope of the elevation, east and north
      float hx = texture2D(uSurf, vUv + vec2(uTexel.x, 0.0)).b - texture2D(uSurf, vUv - vec2(uTexel.x, 0.0)).b;
      float hy = texture2D(uSurf, vUv + vec2(0.0, uTexel.y)).b - texture2D(uSurf, vUv - vec2(0.0, uTexel.y)).b;
      vec2 slope = uRelief * vec2(hx / coslat, hy);
      slope *= min(1.0, 0.6 / max(length(slope), 1e-4)); // no tilt past ~30 degrees
      vec3 N = normalize(N0 - slope.x * east - slope.y * north);
      float water = smoothstep(0.3, 0.7, s.g);
      vec3 day = pow(texture2D(uDay, vUv).rgb, vec3(2.2));
      day = mix(day, mix(vec3(dot(day, vec3(0.3, 0.5, 0.2))), day, 0.75) * vec3(0.34, 0.44, 0.6), water); // the open ocean reads darker and greyer from orbit
      day = mix(vec3(dot(day, vec3(0.2126, 0.7152, 0.0722))), day, 0.82);
      float mu0 = dot(N0, uSun), mu = dot(N, uSun);
      vec3 sunC = sunlight(mu0);
      // the clouds over this point, and the cloud that stands between it and the sun
      vec2 cuv = vec2(vUv.x + uCloudU, vUv.y);
      float cl = texture2D(uClouds, cuv).r;
      vec3 st = uSun - N0 * mu0;
      vec2 toSun = vec2(dot(st, east) / coslat / 6.2831853, dot(st, north) / 3.1415927) * (uCloudH / max(mu0, 0.12));
      float shade = texture2D(uClouds, cuv + toSun).r;
      float diffuse = max((mu + 0.03) / 1.03, 0.0) * smoothstep(-0.06, 0.04, mu0); // relief can't light the night side
      vec3 col = day * sunC * diffuse * uSunE * (1.0 - 0.62 * smoothstep(0.1, 0.8, shade));
      // the sun's glint: a sea of wind-tilted facets (Cox and Munk 1954: slope variance
      // 0.003 + 0.00512 per m/s of wind, here about 5 m/s, with a fifth of calmer water for a
      // sharper core), each a Fresnel mirror. In the same units as the diffuse term above
      // (pi L / E), so at its peak it is about as bright as sunlit land and well under a cloud:
      // the broad silvery patch of the DSCOVR EPIC disc, not a lamp
      vec3 H = normalize(uSun + V);
      float nh = max(dot(N0, H), 0.02), nh2 = nh * nh, tan2 = (1.0 - nh2) / nh2;
      float fres = 0.02 + 0.98 * pow(1.0 - clamp(dot(N0, V), 0.0, 1.0), 5.0);
      float fresH = 0.02 + 0.98 * pow(1.0 - clamp(dot(V, H), 0.0, 1.0), 5.0);
      float slopes = 0.8 * exp(-tan2 / 0.03) / 0.03 + 0.2 * exp(-tan2 / 0.008) / 0.008;
      float glint = fresH * slopes / (4.0 * max(dot(N0, V), 0.08) * nh2 * nh2);
      col += sunC * min(glint, 2.5) * water * (1.0 - cl) * smoothstep(0.0, 0.1, mu0) * uSunE;
      col += vec3(0.05, 0.12, 0.25) * fres * water * smoothstep(-0.05, 0.2, mu0) * uSunE * 0.25;
      // night: the lights, warm sodium in the suburbs, whiter in the cores, dimmed under cloud
      float night = 1.0 - smoothstep(-0.11, 0.02, mu0);
      float L = uLightsTexel.x < 0.0002 ? texture2D(uLightsMap, vUv).r : bicubicR(uLightsMap, vUv, 1.0 / uLightsTexel); // the 8K map is sharp enough as it is
      // seen close, a lit texel is a cluster of lights, not a glow: where texels are bigger than a
      // pixel and a half, break them up with noise whose cells stay about that size on screen
      vec2 base = vUv / uLightsTexel;
      float fw = length(fwidth(base));
      float lv = log2(max(1.0 / (1.5 * fw), 1.0));
      if (lv > 0.0 && L > 0.002) {
        float l0 = floor(lv), fr = lv - l0;
        float n = mix(vnoise(base * exp2(l0) + 7.3), vnoise(base * exp2(l0 + 1.0) + 13.1), fr);
        float sparkle = smoothstep(0.42, 0.95, n) * 3.2 + 0.04;
        L *= mix(1.0, sparkle, smoothstep(0.0, 1.2, lv) * (1.0 - 0.3 * smoothstep(0.55, 1.0, L))); // the source clips city cores flat: keep some texture there too
      }
      vec3 lights = mix(vec3(1.0, 0.44, 0.13), vec3(1.0, 0.7, 0.4), smoothstep(0.35, 0.95, L)) * pow(L, uLightsGamma) * 1.35;
      vec3 lit = lights * uLights;
      col += lit / (1.0 + 0.6 * lit) * night * (1.0 - 0.75 * cl); // soft-clipped, so a city glows rather than blows out
      col += day * vec3(0.0026, 0.003, 0.0036) * night; // the moon and the stars on the night side: the land and the sea just told apart
      // a survey reticle round the chosen city: rings at 100, 250 and 500 km
      if (uFocusAmt > 0.001) {
        float a = acos(clamp(dot(N0, uFocus), -1.0, 1.0)) * 6371.0;
        float w = fwidth(a) * 1.2;
        float ring = 0.0;
        ring += 1.0 - smoothstep(0.0, w, abs(a - 100.0));
        ring += 0.7 * (1.0 - smoothstep(0.0, w, abs(a - 250.0)));
        ring += 0.45 * (1.0 - smoothstep(0.0, w, abs(a - 500.0)));
        float sweep = smoothstep(0.0, 0.2, fract(uTime * 0.35 - a / 700.0)) * (1.0 - smoothstep(0.0, 700.0, a));
        col += vec3(1.0, 0.7, 0.35) * (ring * 0.7 + sweep * 0.05) * uFocusAmt;
      }
      gl_FragColor = vec4(col * uReady, 1.0);
    }`;

  const CLOUD_FS = `
    uniform sampler2D uClouds; uniform vec3 uSun; uniform vec3 uCam; uniform float uCloudU; uniform float uSunE; uniform float uReady;
    varying vec2 vUv; varying vec3 vPos;
    ${SUNLIGHT}
    void main() {
      vec3 N = normalize(vPos);
      float c = texture2D(uClouds, vec2(vUv.x + uCloudU, vUv.y)).r;
      float a = smoothstep(0.1, 0.85, c); // below a tenth is the map's compression noise, not haze: it speckled the oceans
      vec3 V = normalize(uCam - vPos);
      a = min(1.0, a * (1.0 + 0.6 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0))); // thicker seen edge-on
      float mu = dot(N, uSun);
      float lit = smoothstep(-0.08, 0.12, mu) * (0.45 + 0.55 * max(mu, 0.0));
      vec3 col = vec3(0.96, 0.98, 1.0) * sunlight(mu + 0.015) * lit * uSunE * 0.86 + vec3(0.002, 0.0024, 0.0034); // (and the night's clouds, by the moon)
      a *= uReady;
      gl_FragColor = vec4(col * a, a);
    }`;

  // single scattering through a spherical shell, marched from the camera (or where the ray
  // enters the air) to the ground or out of the air again, each step's air and the earth's
  // shadow across it integrated exactly, so the picture is clean without jitter
  const ATMO_VS = `varying vec3 vWorld;
    void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
  const ATMO_FS = `
    uniform vec3 uSun; uniform vec3 uCam; uniform vec3 uBetaR; uniform float uBetaM; uniform float uHR; uniform float uHM;
    uniform float uG; uniform float uSunE; uniform float uGain; uniform float uSunDisc;
    varying vec3 vWorld;
    const float RP = 1.0; const float RA = ${ATMO.toFixed(4)};
    vec2 hitSphere(vec3 ro, vec3 rd, float r) {
      float b = dot(ro, rd), c = dot(ro, ro) - r * r, d = b * b - c;
      if (d < 0.0) return vec2(1e9, -1e9);
      d = sqrt(d);
      return vec2(-b - d, -b + d);
    }
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    // the air's density integrated exactly along a step, its height taken as linear across it:
    // sampling it at one point per step left a per-pixel speckle over the whole disc
    float column(float ha, float hb, float ds, float H) {
      float d = hb - ha;
      return abs(d) < 1e-7 ? exp(-ha / H) * ds : ds * H * (exp(-ha / H) - exp(-hb / H)) / d;
    }
    // the earth's shadow along a ray: the cylinder of radius RP behind the planet, as an interval
    // of t (empty when x >= y)
    vec2 shadowSpan(vec3 ro, vec3 rd, vec3 S) {
      float rs = dot(rd, S), os = dot(ro, S);
      float A = 1.0 - rs * rs, B = 2.0 * (dot(ro, rd) - os * rs), C = dot(ro, ro) - os * os - RP * RP;
      if (A < 1e-6) return C < 0.0 ? (rs > 0.0 ? vec2(-1e9, -os / rs) : vec2(-os / rs, 1e9)) : vec2(1e9, -1e9);
      float D = B * B - 4.0 * A * C;
      if (D <= 0.0) return vec2(1e9, -1e9);
      D = sqrt(D);
      vec2 sp = vec2(-B - D, -B + D) / (2.0 * A);
      if (abs(rs) < 1e-6) return os < 0.0 ? sp : vec2(1e9, -1e9);
      float tc = -os / rs; // only the half behind the planet
      if (rs > 0.0) sp.y = min(sp.y, tc); else sp.x = max(sp.x, tc);
      return sp;
    }
    void main() {
      vec3 rd = normalize(vWorld - uCam);
      vec2 ta = hitSphere(uCam, rd, RA);
      if (ta.y < 0.0 || ta.x > ta.y) discard;
      vec2 tp = hitSphere(uCam, rd, RP);
      float t0 = max(ta.x, 0.0), t1 = ta.y;
      if (tp.x > 0.0 && tp.x < tp.y) t1 = min(t1, tp.x);
      const int N = ATMO_N; const int NL = ATMO_NL;
      float ds = (t1 - t0) / float(N);
      vec2 sh = shadowSpan(uCam, rd, uSun);
      vec3 sumR = vec3(0.0), sumM = vec3(0.0);
      float odR = 0.0, odM = 0.0;
      for (int i = 0; i < N; i++) {
        float sa = t0 + ds * float(i), sb = sa + ds;
        float ha = length(uCam + rd * sa) - RP, hb = length(uCam + rd * sb) - RP;
        float dR = column(ha, hb, ds, uHR), dM = column(ha, hb, ds, uHM);
        odR += dR; odM += dM;
        // the part of the step in the sun: the step less the earth's shadow, integrated exactly
        // (a shadow test at one jittered point a step speckled the twilight band)
        float u0 = clamp(sh.x, sa, sb), u1 = clamp(sh.y, sa, sb), litR = dR, litM = dM, mid = sa + ds * 0.5;
        if (u1 > u0) {
          float h0 = length(uCam + rd * u0) - RP, h1 = length(uCam + rd * u1) - RP;
          litR = column(ha, h0, u0 - sa, uHR) + column(h1, hb, sb - u1, uHR);
          litM = column(ha, h0, u0 - sa, uHM) + column(h1, hb, sb - u1, uHM);
          if (litR + litM <= 0.0) continue;
          mid = u0 - sa > sb - u1 ? (sa + u0) * 0.5 : (u1 + sb) * 0.5;
        }
        vec3 p = uCam + rd * mid;
        float tl = hitSphere(p, uSun, RA).y, dl = tl / float(NL), lR = 0.0, lM = 0.0;
        for (int k = 0; k < NL; k++) {
          float hq = length(p + uSun * dl * (float(k) + 0.5)) - RP;
          lR += exp(-hq / uHR) * dl; lM += exp(-hq / uHM) * dl;
        }
        vec3 att = exp(-(uBetaR * (odR + lR) + uBetaM * 1.11 * (odM + lM)));
        sumR += att * litR; sumM += att * litM;
      }
      float mu = dot(rd, uSun), g = uG;
      float pR = 0.0596831 * (1.0 + mu * mu);
      float pM = 0.1193662 * ((1.0 - g * g) * (1.0 + mu * mu)) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
      vec3 col = uSunE * uGain * (sumR * uBetaR * pR + sumM * uBetaM * pM);
      vec3 tr = exp(-(uBetaR * odR + uBetaM * 1.11 * odM));
      // the sun, where the ray clears the ground, reddened and dimmed by the air it crosses. The
      // sky behind draws it, and this pass's alpha (one minus the mean transmittance) dims it;
      // here goes only what the mean leaves out, channel by channel: the reddening. (Drawing the
      // sun here instead, and masking it in the sky, left a dashed dark seam where the shell's
      // facets fall short of the true sphere.)
      if (!(tp.x > 0.0 && tp.x < tp.y)) {
        float ang = acos(clamp(mu, -1.0, 1.0));
        float disc = 1.0 - smoothstep(0.0042, 0.0052, ang);
        float glow = exp(-ang * 90.0) * 0.05 + exp(-ang * 14.0) * 0.004;
        col += vec3(1.0, 0.96, 0.9) * (disc + glow) * uSunDisc * (tr - vec3(dot(tr, vec3(0.3333))));
      }
      col = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, 0.82); // the limb's colours, a little less printed
      // the night's airglow: the thin green line of atomic oxygen (557.7 nm) near 95 km that the station's
      // photographs show over the dark limb. An emitting shell 20 km deep: the ray's path inside it, a long
      // chord at the limb and almost nothing straight down, where the air it crosses is in the Earth's shadow
      vec2 g1 = hitSphere(uCam, rd, RP + 0.0165), g0 = hitSphere(uCam, rd, RP + 0.0135);
      float chord = max(0.0, min(g1.y, t1) - max(g1.x, 0.0)) - max(0.0, min(g0.y, t1) - max(g0.x, 0.0));
      vec3 near = uCam + rd * clamp(-dot(uCam, rd), t0, t1);
      col += vec3(0.3, 1.0, 0.4) * max(chord, 0.0) * 0.11 * (1.0 - smoothstep(-0.3, -0.02, dot(normalize(near), uSun)));
      gl_FragColor = vec4(col, 1.0 - dot(tr, vec3(0.3333)));
    }`;

  // the sky at infinity: the Milky Way in galactic coordinates, and the sun's disc and glow
  const SKY_VS = `varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const SKY_FS = `
    uniform sampler2D uMW; uniform mat3 uGal; uniform vec3 uSun; uniform float uMWI; uniform float uSunDisc; uniform float uReady; uniform vec3 uCam;
    varying vec3 vDir;
    void main() {
      vec3 d = normalize(vDir);
      vec3 g = uGal * d;
      // the longitude wraps at the anticentre, and across that one column of pixels a wrapped coordinate jumps
      // from 1 to 0: its derivative is the whole map, so the sampler answers with the smallest mip, or with
      // anisotropy the mean of a whole row, and draws a thin line down the sky (warm where it crosses the
      // band). So the same longitude is wrapped twice, half a turn apart, and the one that is smooth here is
      // used: the map repeats, so both name the same texel
      float lon = 0.5 - atan(g.y, g.x) / 6.2831853, lonA = fract(lon), lonB = fract(lon + 0.5) - 0.5;
      vec2 uv = vec2(fwidth(lonA) <= fwidth(lonB) ? lonA : lonB, 0.5 + asin(clamp(g.z, -1.0, 1.0)) / 3.1415927);
      vec3 mw = pow(texture2D(uMW, uv).rgb, vec3(2.2)) * uMWI * uReady;
      float ang = acos(clamp(dot(d, uSun), -1.0, 1.0));
      float disc = 1.0 - smoothstep(0.0042, 0.0052, ang);
      float glow = exp(-ang * 90.0) * 0.05 + exp(-ang * 14.0) * 0.004;
      gl_FragColor = vec4(mw + vec3(1.0, 0.96, 0.9) * (disc + glow) * uSunDisc, 1.0); // the earth hides it, the air dims it
    }`;

  const STAR_VS = `attribute float aSize; attribute vec3 aColor; uniform float uPx; uniform float uBright; varying vec3 vC;
    void main() { vC = aColor * uBright; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = aSize * uPx; }`;
  const STAR_FS = `varying vec3 vC;
    void main() { vec2 p = gl_PointCoord - 0.5; float r2 = dot(p, p) * 4.0; float a = exp(-r2 * 4.0) + 0.15 * exp(-r2 * 1.2); gl_FragColor = vec4(vC * a, 1.0); }`;

  const MOON_FS = `uniform vec3 uSun; uniform float uSunE; varying vec3 vN; varying vec3 vL;
    float h(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
    float n(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
                 mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z); }
    void main() {
      float maria = smoothstep(0.42, 0.7, n(vL * 2.2 + 3.0) * 0.65 + n(vL * 5.0) * 0.35);
      float alb = mix(0.16, 0.08, maria) * (0.85 + 0.3 * n(vL * 24.0));
      gl_FragColor = vec4(vec3(1.0, 0.97, 0.92) * alb * max(dot(normalize(vN), uSun), 0.0) * uSunE * 2.6, 1.0);
    }`;
  const MOON_VS = `varying vec3 vN; varying vec3 vL; void main() { vL = position * 4.0; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

  // a city: a shaft of light from the ground, and rings that pulse out over the surface
  const RING_VS = `attribute vec2 corner; uniform vec3 uBase; uniform vec3 uAxis; uniform float uS; varying vec2 vC;
    void main() { vC = corner; vec3 e = normalize(cross(vec3(0.0, 1.0, 0.0), uAxis) + vec3(0.0, 0.0, 1e-5)); vec3 n = cross(uAxis, e);
      gl_Position = projectionMatrix * viewMatrix * vec4(uBase * 1.0006 + (e * corner.x + n * corner.y) * uS, 1.0); }`;
  const RING_FS = `uniform vec3 uColor; uniform float uI; uniform float uTime; varying vec2 vC;
    void main() { float r = length(vC); if (r > 1.0) discard; float w = fwidth(r) * 1.5;
      float ring = 0.0;
      for (int i = 0; i < 2; i++) { float k = fract(uTime * 0.45 + float(i) * 0.5); ring += (1.0 - smoothstep(0.0, w + 0.04, abs(r - k))) * (1.0 - k); }
      float core = exp(-r * r * 900.0) * 1.6 + (1.0 - smoothstep(0.0, w, abs(r - 0.12))) * 0.35;
      gl_FragColor = vec4(uColor * (ring * 0.28 + core) * uI, 1.0); }`;

  // the lens, after bloom: zoom blur for the dive, chromatic fringes at the edges, the flare
  // (an anamorphic streak, a halo and ghosts on the line through the centre), exposure, the
  // Khronos PBR Neutral tone curve, a light grade, then grain, a vignette and the fades
  const LENS = () => ({
    uniforms: {
      tDiffuse: { value: null }, uAspect: { value: 1 }, uTime: { value: 0 }, uExposure: { value: 1 }, uFade: { value: 1 }, uFlash: { value: 0 },
      uCA: { value: 0.25 }, uPx: { value: new THREE.Vector2(1, 1) }, uGrain: { value: 0.028 }, uVignette: { value: 0.14 }, uZoom: { value: 0 },
      uSunUv: { value: new THREE.Vector2(-9, -9) }, uSunVis: { value: 0 }, uFlare: { value: 1 }, uFlareTint: { value: new THREE.Color(1, 0.8, 0.6) },
      tBloom: { value: null }, uBloom: { value: 0 },
    },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform sampler2D tDiffuse; uniform float uAspect; uniform float uTime; uniform float uExposure; uniform float uFade; uniform float uFlash;
      uniform float uCA; uniform vec2 uPx; uniform float uGrain; uniform float uVignette; uniform float uZoom;
      uniform vec2 uSunUv; uniform float uSunVis; uniform float uFlare; uniform vec3 uFlareTint;
      uniform sampler2D tBloom; uniform float uBloom;
      varying vec2 vUv;
      // the scene with the bloom's half-size sum on it (lens.js stack: the bloom's blend is no pass of its own, issue 375)
      vec3 src(vec2 uv) { vec3 c = texture2D(tDiffuse, uv).rgb; return uBloom > 0.0 ? c + texture2D(tBloom, uv).rgb : c; }
      // grain and dither from an integer hash of the pixel and the frame (pcg3d, Jarzynski and Olano,
      // JCGT 2020): fract(sin(x) * 43758.5) loses its precision on many GPUs at the arguments a
      // full-frame grain gives it, and drew diagonal streaks that crawled across the sky
      float hash3(uvec3 v) {
        v = v * 1664525u + 1013904223u;
        v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
        v ^= v >> 16u;
        v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
        return float(v.x) * (1.0 / 4294967296.0);
      }
      float grainAt(float k) { return hash3(uvec3(uvec2(gl_FragCoord.xy), uint(abs(uTime) * 60.0) + uint(k))); }
      // the tone curve: after Khronos PBR Neutral (hue kept, so the oceans stay blue), but with
      // a long exponential shoulder from 0.42 instead of a short one from 0.76, so highlights
      // roll off like film rather than clip, and what is compressed fades towards white
      vec3 film(vec3 c) {
        const float s0 = 0.42, desat = 0.22;
        float x = min(c.r, min(c.g, c.b));
        float off = x < 0.08 ? x - 6.25 * x * x : 0.04;
        c -= off * 0.6;
        float peak = max(c.r, max(c.g, c.b));
        if (peak <= s0) return c;
        float np = s0 + (1.0 - s0) * (1.0 - exp(-(peak - s0) / (1.0 - s0)));
        c *= np / peak;
        return mix(c, vec3(np), 1.0 - 1.0 / (desat * (peak - np) + 1.0));
      }
      vec3 ghost(vec2 p, vec2 at, float size, vec3 tint) {
        float r = length(p - at);
        return tint * ((1.0 - smoothstep(size * 0.82, size, r)) * 0.55 + (1.0 - smoothstep(0.0, size * 0.12, abs(r - size * 0.9))) * 0.6);
      }
      vec3 flare(vec2 uv) {
        float unit = min(uAspect, 1.0); // sized to the frame's short side, so a phone held upright gets the same flare
        vec2 p = (uv - 0.5) * vec2(uAspect, 1.0) / unit, s = (uSunUv - 0.5) * vec2(uAspect, 1.0) / unit, d = p - s;
        float r = length(d);
        vec3 c = vec3(0.0);
        // a fine anamorphic streak that fades within a third of the frame (run right across it, it read as a scratch)
        c += vec3(0.6, 0.76, 1.0) * exp(-abs(d.y) * 1500.0) * exp(-abs(d.x) * 7.5) * 0.24;
        c += vec3(0.65, 0.8, 1.0) * exp(-abs(d.y) * 160.0) * exp(-abs(d.x) * 9.0) * 0.03;
        c += uFlareTint * (exp(-r * 18.0) * 0.08 + exp(-r * 4.0) * 0.02);                         // a soft veil round the sun
        vec2 axis = -s;
        c += ghost(p, s + axis * 0.62, 0.028, vec3(0.30, 0.55, 1.0) * 0.022);
        c += ghost(p, s + axis * 1.32, 0.06, vec3(0.5, 0.85, 1.0) * 0.008);
        c += ghost(p, s + axis * 1.6, 0.016, vec3(1.0, 0.6, 0.3) * 0.03);
        c += ghost(p, s + axis * 2.1, 0.1, vec3(0.6, 0.45, 1.0) * 0.006);
        return c * uSunVis * uFlare;
      }
      void main() {
        vec2 uv = vUv, dc = uv - 0.5;
        vec2 off = dc * uCA * (0.0015 + 0.03 * dot(dc, dc));
        // At rest the fringe stays under a pixel each way (uPx: the frame in pixels). Wider than that, a thin
        // bright thing near the frame's edge (the crescent Moon as it comes round the limb, a star, a city's
        // lights) is drawn three times, a red one, a green one and a blue one side by side, and reads as a rose
        // line that should not be there. The dive's fringes (uCA above its rest) are as wide as they were.
        float offPx = length(off * uPx), lim = 0.75 + 40.0 * max(uCA - 0.25, 0.0);
        if (offPx > lim) off *= lim / offPx;
        vec3 col;
        if (uZoom > 0.001) {
          col = vec3(0.0);
          for (int i = 0; i < 12; i++) {
            float k = 1.0 - uZoom * 0.22 * float(i) / 11.0;
            vec2 q = 0.5 + dc * k;
            col += vec3(src(q - off).r, src(q).g, src(q + off).b);
          }
          col /= 12.0;
        } else {
          col = vec3(src(uv - off).r, src(uv).g, src(uv + off).b);
        }
        if (uSunVis > 0.0) col += flare(uv);
        col = film(col * uExposure);
        float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
        col = mix(col, col * col * (3.0 - 2.0 * col), 0.1);                    // a little contrast
        col *= mix(vec3(0.97, 1.0, 1.04), vec3(1.015, 1.0, 0.985), smoothstep(0.05, 0.7, l)); // cool shadows, a little warmth in the light
        col = pow(max(col, 0.0), vec3(1.0 / 2.2));
        col *= 1.0 - uVignette * smoothstep(0.15, 0.95, dot(dc * vec2(uAspect, 1.0), dc * vec2(uAspect, 1.0)) * 1.6 / max(uAspect, 1.0));
        float g = grainAt(0.0) - 0.5;
        col += g * uGrain * (0.35 + 0.65 * (1.0 - abs(l * 2.0 - 1.0)));      // grain, strongest in the midtones
        col = col * (1.0 - vec3(0.016, 0.024, 0.043)) + vec3(0.016, 0.024, 0.043); // space is #04060b, not black
        col = mix(vec3(0.016, 0.024, 0.043), col, uFade);
        col = mix(col, vec3(1.0), uFlash);
        col += (grainAt(7919.0) - 0.5) / 255.0;                       // dither the gradients
        gl_FragColor = vec4(col, 1.0);
      }`,
  });

  const blank = c => { const t = new THREE.DataTexture(new Uint8Array(c), 1, 1, THREE.RGBAFormat); t.needsUpdate = true; return t; };

  // an image fetched with its bytes counted, for a preloader that moves with the download
  async function fetchImage(url, onBytes) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    const total = +r.headers.get('content-length') || 0;
    let blob;
    if (r.body && total) {
      const reader = r.body.getReader(), parts = [];
      let got = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onBytes(got, total); }
      blob = new Blob(parts);
    } else { blob = await r.blob(); onBytes(1, 1); }
    const img = new Image(), src = URL.createObjectURL(blob);
    img.src = src;
    try { await img.decode(); } catch (e) {
      // a host whose content policy refuses blob: images: take it by its URL, now in the cache
      const again = new Image();
      again.src = url;
      await again.decode();
      return again;
    } finally { setTimeout(() => URL.revokeObjectURL(src), 0); }
    return img;
  }
  // a texture, drawn down to maxW for the tier, to spare the GPU's memory
  function texture(img, renderer, maxW, mip = true) {
    let src = img;
    if (img.width > maxW) {
      const cv = document.createElement('canvas');
      cv.width = maxW; cv.height = Math.round(img.height * maxW / img.width);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      src = cv;
    }
    const t = new THREE.Texture(src);
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    t.wrapS = THREE.RepeatWrapping;
    if (!mip) { t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; }
    t.needsUpdate = true;
    URL.revokeObjectURL(img.src);
    return t;
  }

  // stars: the catalogue's 9,096, coloured by spectral class, and a dusting of fainter ones
  // (seeded, so the sky is the same each visit) crowding towards the Milky Way
  function starField(cat) {
    const CLASS = [[0.62, 0.71, 1.0], [0.68, 0.76, 1.0], [0.82, 0.86, 1.0], [0.98, 0.97, 1.0], [1.0, 0.95, 0.86], [1.0, 0.82, 0.62], [1.0, 0.7, 0.48]];
    const pos = [], col = [], size = [];
    const add = (ra, dec, mag, cls) => {
      const v = ll(dec, ra, 900);
      pos.push(v.x, v.y, v.z);
      const b = Math.pow(10, -0.4 * (mag - 1.0));
      const k = Math.min(6, 0.07 + 0.95 * Math.pow(b, 0.55));
      col.push(...CLASS[cls].map(x => x * k));
      size.push(Math.min(6.5, 1.25 + 2.3 * Math.pow(b, 0.32)));
    };
    const s = cat ? cat.stars : [];
    for (let i = 0; i < s.length; i += 4) add(s[i] / 100, s[i + 1] / 100, s[i + 2] / 100, s[i + 3]);
    let seed = 20261029;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 16000; i++) {
      // a direction in galactic coordinates, kept more often near the plane, turned to equatorial
      const l = rnd() * 360, sb = rnd() * 2 - 1, b = Math.asin(sb) / RAD;
      if (rnd() > 0.28 + 0.72 * Math.exp(-Math.abs(b) / 9)) { i--; continue; }
      const gx = Math.cos(b * RAD) * Math.cos(l * RAD), gy = Math.cos(b * RAD) * Math.sin(l * RAD), gz = Math.sin(b * RAD);
      const ex = GAL[0] * gx + GAL[3] * gy + GAL[6] * gz, ey = GAL[1] * gx + GAL[4] * gy + GAL[7] * gz, ez = GAL[2] * gx + GAL[5] * gy + GAL[8] * gz;
      add(Math.atan2(ey, ex) / RAD, Math.asin(ez) / RAD, 6.6 + 2.6 * Math.pow(rnd(), 0.5), Math.floor(2 + rnd() * 5));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('aSize', new THREE.Float32BufferAttribute(size, 1));
    const m = new THREE.ShaderMaterial({ uniforms: { uPx: { value: 1 }, uBright: { value: 1 } }, vertexShader: STAR_VS, fragmentShader: STAR_FS,
      transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending });
    const p = new THREE.Points(g, m);
    p.frustumCulled = false;
    p.renderOrder = -9;
    return p;
  }

  function quad(corners) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('corner', new THREE.Float32BufferAttribute(corners, 2));
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Array(corners.length / 2 * 3).fill(0), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    return g;
  }

  // canvas: the WebGL canvas; month 1..12 picks the Blue Marble; q: the tier's settings
  // (OEQuality.TIERS); onProgress(0..1, label); onLost() and onRestored() for a lost context
  // a picture of the Earth no wider than the view uploads: a phone's tier draws 2048 px, and was sent 4096 (4.5 MB for
  // 1.3) to shrink on the page. The halves are pipeline/fetch_earth.py `halves`
  const sized = (name, w) => (w <= 2048 ? name.replace('.jpg', '-2k.jpg') : name);
  function create({ canvas, month, q = window.OEQuality.TIERS.high, onProgress = () => {}, onLost = () => {}, onRestored = () => {} }) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', alpha: false });
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setClearColor(0x04060b, 1);
    // a shader the GPU will not compile is recorded, so the title can fall back instead of drawing nothing
    const shaderErrors = [];
    renderer.debug.onShaderError = (gl, program, vs, fs) => {
      const log = s => (gl.getShaderInfoLog(s) || '').trim().slice(0, 300);
      shaderErrors.push({ vs: log(vs), fs: log(fs), program: (gl.getProgramInfoLog(program) || '').trim().slice(0, 300) });
      console.error('earth: shader failed to compile', shaderErrors[shaderErrors.length - 1]);
    };
    // three.js restores its own state on a restored context; the title only needs telling
    let losses = 0;
    const lost = e => { e.preventDefault(); losses++; onLost(losses); }, restored = () => onRestored(losses);
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', restored);
    let pr = 1, prCap = q.prMax;
    renderer.setPixelRatio(pr);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.004, 2000);
    const sun = new THREE.Vector3(1, 0, 0);
    const uSunE = { value: 2.3 };
    const ready = { value: 0 };
    const tex = { day: blank([0, 0, 0, 255]), surf: blank([0, 255, 0, 255]), clouds: blank([0, 0, 0, 255]), mw: blank([0, 0, 0, 255]) };
    const W = q.tex;

    // sky, stars and the moon
    const galM = new THREE.Matrix3();
    const sky = new THREE.Mesh(new THREE.IcosahedronGeometry(1000, 4), new THREE.ShaderMaterial({
      uniforms: { uMW: { value: tex.mw }, uGal: { value: galM }, uSun: { value: sun }, uMWI: { value: 0.32 }, uSunDisc: { value: 16 }, uReady: { value: 0 }, uCam: { value: camera.position } },
      vertexShader: SKY_VS, fragmentShader: SKY_FS, side: THREE.BackSide, depthWrite: false, depthTest: false }));
    sky.renderOrder = -10;
    const skyDisc = sky.material.uniforms.uSunDisc;
    sky.frustumCulled = false;
    scene.add(sky);
    const starHolder = new THREE.Group();
    scene.add(starHolder);
    let stars = null;
    const moon = new THREE.Mesh(new THREE.SphereGeometry(MOON_R, 48, 24), new THREE.ShaderMaterial({
      uniforms: { uSun: { value: sun }, uSunE }, vertexShader: MOON_VS, fragmentShader: MOON_FS }));
    scene.add(moon);

    // the earth, its clouds and its air
    const shared = { uSun: { value: sun }, uCam: { value: camera.position }, uSunE, uReady: ready, uCloudU: { value: 0.0 } };
    const earthU = Object.assign({}, shared, {
      uDay: { value: tex.day }, uSurf: { value: tex.surf }, uClouds: { value: tex.clouds }, uTexel: { value: new THREE.Vector2(1 / W, 2 / W) },
      uLightsMap: { value: tex.surf }, uLightsTexel: { value: new THREE.Vector2(1 / W, 2 / W) },
      // a coarser lights map averages each city over a bigger texel, and the curve would crush the
      // averages: a gentler curve keeps the same share of the night lit (measured against the 8K map)
      uLights: { value: 3.4 }, uLightsGamma: { value: W >= 4096 ? 1.8 : 1.55 }, uCloudH: { value: 0.0016 }, uRelief: { value: q.tex < 4096 ? 0.9 : 1.6 }, uFocus: { value: new THREE.Vector3(1, 0, 0) },
      uFocusAmt: { value: 0 }, uTime: { value: 0 } });
    const earth = new THREE.Mesh(new THREE.SphereGeometry(1, q.seg, q.seg / 2),
      new THREE.ShaderMaterial({ uniforms: earthU, vertexShader: EARTH_VS, fragmentShader: EARTH_FS, extensions: { derivatives: true } }));
    scene.add(earth);
    const clouds = new THREE.Mesh(new THREE.SphereGeometry(CLOUD, q.seg * 0.75, q.seg * 0.375), new THREE.ShaderMaterial({
      uniforms: Object.assign({}, shared, { uClouds: earthU.uClouds }), vertexShader: EARTH_VS, fragmentShader: CLOUD_FS,
      transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }));
    clouds.renderOrder = 2;
    scene.add(clouds);
    const atmoU = { uSun: shared.uSun, uCam: shared.uCam, uSunE, uSunDisc: null, uBetaR: { value: new THREE.Vector3(14.5, 33.8, 82) }, uBetaM: { value: 18 },
      uHR: { value: 0.0034 }, uHM: { value: 0.0009 }, uG: { value: 0.8 }, uGain: { value: 3.0 } };
    atmoU.uSunDisc = skyDisc;
    const atmo = new THREE.Mesh(new THREE.SphereGeometry(ATMO, 160, 80), new THREE.ShaderMaterial({
      uniforms: atmoU, defines: { ATMO_N: q.atmo[0], ATMO_NL: q.atmo[1] }, vertexShader: ATMO_VS, fragmentShader: ATMO_FS, side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }));
    atmo.renderOrder = 5;
    scene.add(atmo);

    // the cities
    const beams = new THREE.Group();
    beams.renderOrder = 3;
    scene.add(beams);
    const ringGeo = quad([-1, -1, 1, -1, 1, 1, -1, 1]);
    const time = { value: 0 };
    function addCity(lat, lon, color = [2.4, 1.25, 0.5]) {
      const base = ll(lat, lon), axis = base.clone().normalize(), c = new THREE.Vector3(...color);
      const uI = { value: 0 };
      const rm = new THREE.Mesh(ringGeo, new THREE.ShaderMaterial({ uniforms: { uBase: { value: base }, uAxis: { value: axis }, uS: { value: 0.03 }, uColor: { value: c }, uI, uTime: time },
        vertexShader: RING_VS, fragmentShader: RING_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, extensions: { derivatives: true } }));
      rm.frustumCulled = false; rm.renderOrder = 3; beams.add(rm);
      return { base, axis, intensity: uI, ring: rm.material.uniforms };
    }

    // post: HDR (half float) with the tier's MSAA, bloom where the tier affords it, the lens.
    // Without a half-float target the scene is drawn in 8 bits, and the sun clips. Those 8 bits
    // are sRGB-encoded (the GPU encodes and decodes them), so the darks keep their precision: in
    // plain linear 8 bits the lens's tone curve lifts the sun's faint glow into a stack of
    // concentric bands, each edged red and green by the chromatic fringes.
    const ldr = () => ({ type: THREE.UnsignedByteType, colorSpace: THREE.SRGBColorSpace });
    const rt = new THREE.WebGLRenderTarget(2, 2, Object.assign(q.hdr ? { type: THREE.HalfFloatType } : ldr(), { samples: q.samples }));
    // without the pass, a stand-in keeps the director's strength settings harmless
    const bloom = q.bloom ? new THREE.UnrealBloomPass(new THREE.Vector2(256, 256), 0.22, 0.88, 1.5) : { strength: 0, enabled: false, dispose() {} };
    const lens = new THREE.ShaderPass(LENS());
    // the scene, the bloom's chain at half size and the lens, the one full-size pass, which adds the bloom as it reads
    // (lens.js stack, issue 375: the bloom's blend was a full-size pass of its own)
    const composer = OELens.stack(renderer, scene, camera, { target: rt, bloom: q.bloom ? bloom : null, lens });
    const LU = lens.uniforms;

    let w = 1, h = 1;
    function resize(cw, ch) {
      w = Math.max(1, cw); h = Math.max(1, ch);
      pr = Math.min(prCap, window.OEQuality.pixelRatio(q, w, h));
      renderer.setPixelRatio(pr); composer.setPixelRatio(pr);
      renderer.setSize(w, h, false); composer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      LU.uAspect.value = w / h;
      LU.uPx.value.set(w * pr, h * pr);
      if (stars) stars.material.uniforms.uPx.value = pr;
    }

    // the sun and the sky for a UTC time
    let gm = 0;
    function setTime(utcMs) {
      const sub = window.Sun.subsolar(utcMs);
      ll(sub.lat, sub.lon, 1, sun);
      gm = gmst(utcMs);
      const t = gm * RAD, c = Math.cos(t), s = Math.sin(t);
      // world (earth-fixed) -> celestial (turned back by the sidereal time) -> equatorial -> galactic
      const R = new THREE.Matrix3().set(c, 0, s, 0, 1, 0, -s, 0, c);
      const P = new THREE.Matrix3().set(1, 0, 0, 0, 0, -1, 0, 1, 0);
      const G = new THREE.Matrix3().set(...GAL);
      galM.copy(G).multiply(P).multiply(R);
      starHolder.rotation.y = -t;
      const m = moonRaDec(utcMs);
      ll(m.dec / RAD, m.ra / RAD - gm, MOON_D, moon.position);
      return sub;
    }

    // loading: the sky first (small), then the night side, the day and the clouds
    let full = Promise.resolve();
    async function load(base = 'assets/earth/') {
      // The title starts on what it cannot do without: the stars, the Milky Way, the night side and a small day side
      // (1.8 MB; 0.9 on a phone). The month's own day side, the clouds and the fine lights (4.2 MB more; 0.9 on a phone) are
      // asked for once those are in, so that they take none of the connection the opening is waiting on, and take their
      // places as they arrive behind it: the bar counts the first four only. Before, it counted all seven and
      // the title waited for the last byte, so a visitor with everything cached but the new month's picture (or one
      // slow file) sat at 77% with nothing to say why.
      const surfFile = sized('surface.jpg', W);
      const files = [['stars.json', 155e3], ['milkyway.jpg', 150e3], ['surface.jpg', 1.36e6], ['day-lo.jpg', 110e3],
        [`day-${String(month).padStart(2, '0')}.jpg`, 0], ['clouds.jpg', 0], ['lights.jpg', 0]];
      const total = files.reduce((a, f) => a + f[1], 0), got = files.map(() => 0);
      let all = false;   // every byte in: the title's "fetched" stage for the telemetry (telemetry.js markOf)
      const tick = (i, b, t) => {
        got[i] = files[i][1] * Math.min(1, b / (t || 1));
        const f = got.reduce((a, x) => a + x, 0) / total;
        if (!all && f > 0.999) { all = true; try { performance.mark('oe:fetched', { detail: { view: 'globe', city: '' } }); } catch (e) { /* no User Timing */ } }
        onProgress(f, files[i][0]);
      };
      const cat = await fetch(base + files[0][0]).then(r => r.json()).catch(() => null);
      tick(0, 1, 1);
      stars = starField(cat);
      stars.material.uniforms.uPx.value = pr;
      starHolder.add(stars);
      const mw = fetchImage(base + files[1][0], (b, t) => tick(1, b, t)).then(img => {
        tex.mw = texture(img, renderer, 2048, false);
        sky.material.uniforms.uMW.value = tex.mw;
        sky.material.uniforms.uReady.value = 1;
      });
      const surf = fetchImage(base + surfFile, (b, t) => tick(2, b, t)).then(img => {
        // a small copy of the lights, for the director to find where the night is brightest
        const cv = document.createElement('canvas');
        cv.width = 512; cv.height = 256;
        const g = cv.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, 512, 256);
        const px = g.getImageData(0, 0, 512, 256).data;
        lights = new Uint8Array(512 * 256);
        for (let i = 0; i < lights.length; i++) lights[i] = px[i * 4];
        tex.surf = texture(img, renderer, W);
        earthU.uSurf.value = tex.surf;
        if (!tex.lights) earthU.uLightsMap.value = tex.surf;
      });
      let fine = false; // (the month's day side is in: the small one never takes its place back)
      const dayLo = fetchImage(base + files[3][0], (b, t) => tick(3, b, t)).then(img => { if (fine) return; tex.day = texture(img, renderer, 1024); earthU.uDay.value = tex.day; });
      const up = t => { try { renderer.initTexture(t); } catch (e) { /* uploaded at its first draw */ } };
      const essentials = Promise.all([mw, surf, dayLo]), next = file => essentials.then(() => fetchImage(base + file, () => {}));
      const day = next(sized(files[4][0], W)).then(img => { const old = tex.day; fine = true; tex.day = texture(img, renderer, W); up(tex.day); earthU.uDay.value = tex.day; if (old && old.dispose) old.dispose(); });
      const cl = next(sized(files[5][0], q.clouds)).then(img => {
        tex.clouds = texture(img, renderer, q.clouds);
        tex.clouds.format = THREE.RedFormat; // grey, read as .r: a byte a texel on the GPU, not four (43 MB to 11 at 4096 x 2048)
        up(tex.clouds);
        earthU.uClouds.value = tex.clouds;
      });
      // the lights at 8192 x 4096, one channel, where the screen is big enough to show them
      const li = !q.lights8k || renderer.capabilities.maxTextureSize < 8192 ? null : next(files[6][0]).then(img => {
        const t = new THREE.Texture(img);
        t.format = THREE.RedFormat;
        t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        t.wrapS = THREE.RepeatWrapping;
        t.needsUpdate = true;
        tex.lights = t;
        up(t);
        earthU.uLightsMap.value = t;
        earthU.uLightsGamma.value = 2.1;
        earthU.uLightsTexel.value.set(1 / img.width, 1 / img.height);
      }).catch(() => null);
      await essentials;
      // upload now rather than on the first frame that shows them
      for (const t of [tex.surf, tex.day]) if (t) renderer.initTexture(t);
      // (the rest, behind the opening: api.full for a film or a check that wants the whole earth before its first frame)
      full = Promise.all([day.catch(() => null), cl.catch(() => null), li]);
    }

    // the night lights (0..1) at a point of the globe, once the surface has loaded
    let lights = null;
    function lightsAt(v) {
      if (!lights) return 0;
      const { lat, lon } = latlon(v);
      const x = Math.min(511, Math.floor((lon + 180) / 360 * 512)), y = Math.min(255, Math.floor((90 - lat) / 180 * 256));
      return lights[y * 512 + x] / 255;
    }

    // where the sun is on screen, and how much of its disc clears the limb
    const _v = new THREE.Vector3();
    function sunOnScreen() {
      const C = camera.position, d = C.length();
      const toEarth = _v.copy(C).multiplyScalar(-1 / d);
      const limb = Math.asin(Math.min(1, 1.006 / d)), sep = Math.acos(Math.max(-1, Math.min(1, toEarth.dot(sun))));
      const clear = sep - limb; // radians between the sun and the top of the dense air at the limb (negative: behind it)
      _v.copy(C).addScaledVector(sun, 50).project(camera);
      const inFront = camera.getWorldDirection(new THREE.Vector3()).dot(sun) > 0;
      const edge = Math.max(Math.abs(_v.x), Math.abs(_v.y));
      const vis = inFront ? Math.max(0, Math.min(1, (clear + 0.003) / 0.012)) * Math.max(0, Math.min(1, (1.35 - edge) / 0.35)) : 0;
      return { uv: [(_v.x + 1) / 2, (_v.y + 1) / 2], vis, clear };
    }

    // dynamic resolution: if frames run long, render fewer pixels; at the floor, drop the bloom
    let acc = 0, n = 0, settled = false;
    const steps = [];
    function adapt(dt) {
      if (settled || document.hidden) return;
      acc += dt; n++;
      if (acc < 1.2) return;
      const ms = acc / n * 1000;
      acc = 0; n = 0;
      if (ms > 26 && pr > 0.75) { prCap = Math.max(0.75, pr - 0.25); resize(w, h); steps.push(`${ms.toFixed(0)} ms: ${pr.toFixed(2)}x`); }
      else if (ms > 34 && bloom.enabled) { bloom.enabled = false; steps.push(`${ms.toFixed(0)} ms: no bloom`); }
      else if (ms < 18) settled = true;
    }
    // a pipeline that draws nothing (an incomplete target, a shader the driver miscompiles) shows
    // as black: draw the sunlit side once, read the middle of the frame back, and see
    const _px = new Uint8Array(4);
    function selfTest() {
      const gl = renderer.getContext();
      if (gl.isContextLost()) return { ok: false, why: 'context lost' };
      if (shaderErrors.length) return { ok: false, why: 'shader' };
      const keep = { pos: camera.position.clone(), q: camera.quaternion.clone(), fov: camera.fov, view: camera.view ? Object.assign({}, camera.view) : null };
      const e = { exp: LU.uExposure.value, fade: LU.uFade.value, ready: ready.value };
      camera.clearViewOffset();
      camera.position.copy(sun).multiplyScalar(3); camera.lookAt(0, 0, 0); camera.fov = 32; camera.updateProjectionMatrix();
      LU.uExposure.value = 1; LU.uFade.value = 1; ready.value = 1;
      while (gl.getError()) { /* clear */ }
      composer.render(0);
      renderer.setRenderTarget(null);
      gl.readPixels(Math.floor(gl.drawingBufferWidth / 2), Math.floor(gl.drawingBufferHeight / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, _px);
      const err = gl.getError();
      camera.position.copy(keep.pos); camera.quaternion.copy(keep.q); camera.fov = keep.fov;
      if (keep.view && keep.view.enabled) camera.setViewOffset(keep.view.fullWidth, keep.view.fullHeight, keep.view.offsetX, keep.view.offsetY, keep.view.width, keep.view.height);
      camera.updateProjectionMatrix();
      LU.uExposure.value = e.exp; LU.uFade.value = e.fade; ready.value = e.ready;
      const rgb = [_px[0], _px[1], _px[2]];
      // the sunlit Earth is never this dark; space is #04060b
      const ok = !err && Math.max(...rgb) > 40 && !shaderErrors.length;
      return { ok, rgb, why: ok ? '' : err ? `GL error ${err}` : shaderErrors.length ? 'shader' : 'black' };
    }
    // one step down without starting again: an 8-bit target with no MSAA, no bloom, fewer
    // steps through the air and at most 1x pixels; the textures stay
    let degraded = false;
    function degrade() {
      if (degraded) return false;
      degraded = true;
      if (q.bloom) { composer.removePass(bloom); bloom.dispose(); }
      bloom.enabled = false;
      composer.reset(new THREE.WebGLRenderTarget(2, 2, Object.assign(ldr(), { samples: 0 })));
      Object.assign(atmo.material.defines, { ATMO_N: 8, ATMO_NL: 4 });
      atmo.material.needsUpdate = true;
      shaderErrors.length = 0;
      prCap = Math.min(prCap, 1);
      resize(w, h);
      steps.push('degraded: 8-bit, no MSAA, no bloom');
      return true;
    }
    function stats() {
      return { tier: Object.assign({}, q, degraded ? { hdr: false, samples: 0, bloom: false } : {}), pixelRatio: pr, size: [w, h], gpuMB: Math.round(window.OEQuality.gpuBytes(Object.assign({}, q, { bloom: bloom.enabled }), w, h, pr) / 1048576),
        steps: steps.slice(), losses, shaderErrors: shaderErrors.slice(), textures: renderer.info.memory.textures };
    }

    let last = performance.now();
    function render(t = performance.now()) {
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      adapt(dt);
      time.value = t / 1000;
      earthU.uTime.value = t / 1000;
      LU.uTime.value = t / 1000;
      shared.uCloudU.value = (shared.uCloudU.value + dt * 0.00035) % 1;
      sky.position.copy(camera.position);
      starHolder.position.copy(camera.position);
      const s = sunOnScreen();
      LU.uSunUv.value.set(s.uv[0], s.uv[1]);
      LU.uSunVis.value = s.vis;
      // the flare warms as the sun sinks into the air at the limb
      LU.uFlareTint.value.setRGB(1, 0.62 + 0.3 * Math.min(1, Math.max(0, s.clear / 0.05)), 0.38 + 0.5 * Math.min(1, Math.max(0, s.clear / 0.05)));
      composer.render(dt);
      return s;
    }

    function dispose() {
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
      composer.dispose?.();
      bloom.dispose();
      rt.dispose();
      for (const t of Object.values(tex)) t.dispose();
      scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
      renderer.dispose();
      renderer.forceContextLoss(); // give the GPU its memory back before the city takes it
    }

    return { renderer, scene, camera, sun, earth: earthU, atmo: atmoU, lens: LU, bloom, sky: sky.material.uniforms, ready, uSunE,
      get stars() { return stars; }, get full() { return full; }, resize, setTime, load, render, addCity, dispose, sunOnScreen, lightsAt, selfTest, stats, degrade,
      get pixelRatio() { return pr; } };
  }

  // the same interface with nothing drawn, for a device that cannot draw the Earth: the camera
  // and the sun still move, so the menu works the same over a still picture
  function still() {
    const camera = new THREE.PerspectiveCamera(32, 1, 0.004, 2000), sun = new THREE.Vector3(1, 0, 0);
    const uniforms = init => new Proxy({}, { get: (o, k) => (k in o ? o[k] : (o[k] = { value: init(k) })) });
    const none = { uv: [0.5, 0.5], vis: 0, clear: 0 };
    return {
      renderer: null, camera, sun, still: true, pixelRatio: 1, stars: null,
      earth: uniforms(k => (k === 'uFocus' ? new THREE.Vector3() : 0)), lens: uniforms(() => 0), atmo: uniforms(() => 0), sky: uniforms(() => 0),
      bloom: { strength: 0, enabled: false }, ready: { value: 0 }, uSunE: { value: 0 },
      resize(w, h) { camera.aspect = Math.max(1, w) / Math.max(1, h); camera.updateProjectionMatrix(); },
      setTime(utcMs) { const s = window.Sun.subsolar(utcMs); ll(s.lat, s.lon, 1, sun); return s; },
      load: async () => {}, render: () => none, sunOnScreen: () => none, addCity: () => ({ intensity: { value: 0 } }), lightsAt: () => 0,
      selfTest: () => ({ ok: true }), degrade: () => false, stats: () => ({ tier: null }), dispose() {},
    };
  }

  return { create, still, ll, latlon, gmst, ATMO };
})();
