// Neon: the light a city's big LED screens throw on the street, the crowd and the buildings
// across from them, in the colour of what they are playing now.
//
// The screens (pipeline/screens.py, world.js "led_screen") play their programmes on the GPU. Here
// the same programme is followed on the CPU: the mean colour of each keyframe in the sheet is read
// once, and every frame each screen's current keyframe, brightness and hours give its colour. The
// nearest screens (by their size and distance from the camera) each drive one of a fixed set of
// three.js RectAreaLights, the area light three.js evaluates with linearly transformed cosines
// (Heitz, Dupuy, Hill and Neubelt, SIGGRAPH 2016; three.js's LTC tables, MIT): a screen lights
// what is in front of it with the right falloff and spread, never what is behind it, and its
// reflection in a wet street (wet.js) is the screen's own rectangle. A light moving from one screen
// to another fades out and in. (The rectangle is evaluated in closed form, not with three.js's tables: lean(), below.) The number of lights is the tier's (high 8, medium 4, low none,
// web/quality.js): it is fixed for the session, so no material recompiles as the camera moves.
// The street's static pools of the screens' light (night.js uGlowMap) stay for the far city and
// the low tier.
'use strict';
window.OENeon = (function () {
  const COUNT = { high: 8, medium: 4, low: 0 };
  // The screens are drawn dimmer than they are, so that their pictures read after the tone curve; the
  // light they throw is that of the real panels (some 1,000 nits after dark against a lamp-lit street)
  const SPILL = 13;

  // the n-th clip of a playlist (a bit mask over the clips), counting round: world.js scrClip
  function scrClip(mask, n) {
    let found = 0;
    for (let i = 0; i < 24; i++) if (Math.floor(mask / 2 ** i) % 2 === 1) { if (found === n) return i; found++; }
    return 0;
  }

  // the screens of one programme from their meshes: centre, outward normal, size, programme
  function screensOf(entry) {
    const g = entry.mesh.geometry, pos = g.attributes.position, uv = g.attributes.uv, nor = g.attributes.normal, S = entry.m.screens || [];
    if (!uv || !nor) return [];
    const acc = new Map();
    for (let i = 0; i < pos.count; i++) {
      const id = Math.floor(uv.getX(i));
      if (!S[id]) continue;
      let a = acc.get(id);
      if (!a) acc.set(id, a = { min: new THREE.Vector3(Infinity, Infinity, Infinity), max: new THREE.Vector3(-Infinity, -Infinity, -Infinity), n: new THREE.Vector3() });
      const p = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(entry.mesh.matrixWorld);
      a.min.min(p); a.max.max(p);
      a.n.x += nor.getX(i); a.n.z += nor.getZ(i);
    }
    const out = [];
    for (const [id, a] of acc) {
      const s = S[id], h = s[8] || (a.max.y - a.min.y), w = Math.max(1, (s[0] || 1) * h);
      if (a.n.lengthSq() < 1e-6) continue;
      a.n.y = 0; a.n.normalize();
      out.push({ id, entry, c: a.min.clone().add(a.max).multiplyScalar(0.5), n: a.n.clone(), w: Math.min(w, a.min.distanceTo(a.max) + 0.5), h,
        phase: s[1], mask: s[2], clips: Math.max(1, s[3]), on: s[4], off: s[5], bright: s[6], sync: s[7], col: new THREE.Color(0, 0, 0), area: w * h });
    }
    return out;
  }

  // the mean linear colour of every keyframe in a programme's sheet
  function cellMeans(m, img) {
    const [cols, rows] = m.sheet, ch = m.sheet[3], K = 8, cv = document.createElement('canvas');
    cv.width = cols * K; cv.height = Math.max(K, Math.round(K / ch));
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, cv.width, cv.height);
    const px = g.getImageData(0, 0, cv.width, cv.height).data, out = [];
    const L = v => Math.pow(v / 255, 2.2);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      let R = 0, G = 0, B = 0;
      for (let y = r * K; y < (r + 1) * K && y < cv.height; y++) for (let x = c * K; x < (c + 1) * K; x++) {
        const k = 4 * (y * cv.width + x); R += L(px[k]); G += L(px[k + 1]); B += L(px[k + 2]);
      }
      out.push(new THREE.Color(R / (K * K), G / (K * K), B / (K * K)));
    }
    return out;
  }

  // Wd: the world (world.js); tier: 'high' | 'medium' | 'low'; gain: a city's own scale on the light;
  // fill: light cards over a plaza after dark (game.look.fill: [{at: [x, y], z: height over the
  // ground, w, h metres, colour, k, aim: [x, y, z over the ground] for a card that does not face straight down}]), the light its shopfronts, floodlights and signs put on the
  // middle of a square that no street lamp stands in (Shibuya's scramble); ground(x, y): the ground's height
  // The area light's cost. three.js evaluates a rectangle with linearly transformed cosines: two table lookups, a
  // matrix and four clipped edge integrals, twice (diffuse and specular), for every light at every pixel a lit
  // material covers. With ten lights that was most of a night frame: an Apple M3 drew the same street in 22 ms by
  // day and 60 to 100 ms after dark, at any resolution (telemetry, November 2026). What the eye is given by a
  // screen across a street is its colour on the paving and the crowd, falling off with distance and facing, and a
  // soft highlight where a wet surface faces it; the screen's own picture in the wet street is the mirror's
  // (mirror.js), not this light's. So the rectangle is evaluated in closed form here instead:
  //   diffuse   the form factor of the rectangle seen from the point, A cos(light) / (pi d^2 + A), towards the
  //             point of the rectangle nearest the surface (exact far off, bounded by 1 close to);
  //   specular  Karis's representative point (Real Shading in Unreal Engine 4, SIGGRAPH 2013): the point of
  //             the rectangle nearest the reflected ray, one GGX lobe towards it, its energy kept as the
  //             lobe is widened by the light's size.
  // A few dozen operations a light, no texture: the two LTC tables also leave the sixteen texture units an
  // Apple or a phone GPU has to a material's own layers. ?arealight=ltc brings three.js's own back, to compare.
  const LTC = /[?&]arealight=ltc\b/.test(location.search);
  const LEAN = `
	void RE_Direct_RectArea_Physical( const in RectAreaLight rectAreaLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
		if ( rectAreaLight.color.r + rectAreaLight.color.g + rectAreaLight.color.b <= 0.0 ) return; // (a screen that is off, and every one of them by day)
		vec3 oeC = rectAreaLight.position;
		float oeLw = length( rectAreaLight.halfWidth ), oeLh = length( rectAreaLight.halfHeight );
		vec3 oeU = rectAreaLight.halfWidth / oeLw, oeV = rectAreaLight.halfHeight / oeLh, oeN = - cross( oeU, oeV );
		vec3 oeD = geometryPosition - oeC;
		float oeSide = dot( oeD, oeN );
		if ( oeSide <= 0.0 ) return;
		float oeA = 4.0 * oeLw * oeLh;
		vec3 oeP = oeC + oeU * ( clamp( dot( oeD, oeU ), - oeLw, oeLw ) * 0.75 ) + oeV * ( clamp( dot( oeD, oeV ), - oeLh, oeLh ) * 0.75 );
		vec3 oeL = oeP - geometryPosition;
		float oeD2 = dot( oeL, oeL );
		oeL *= inversesqrt( oeD2 );
		float oeW = oeA * saturate( - dot( oeL, oeN ) ) / ( PI * oeD2 + oeA );
		reflectedLight.directDiffuse += rectAreaLight.color * material.diffuseContribution * ( oeW * saturate( dot( geometryNormal, oeL ) ) );
		vec3 oeR = reflect( - geometryViewDir, geometryNormal );
		float oeRn = dot( oeR, oeN );
		vec3 oeS = oeP;
		if ( oeRn < - 1e-4 ) {
			vec3 oeH = oeD + oeR * ( - oeSide / oeRn );
			oeS = oeC + oeU * clamp( dot( oeH, oeU ), - oeLw, oeLw ) + oeV * clamp( dot( oeH, oeV ), - oeLh, oeLh );
		}
		vec3 oeLs = oeS - geometryPosition;
		float oeDs2 = dot( oeLs, oeLs );
		oeLs *= inversesqrt( oeDs2 );
		float oeWs = oeA * saturate( - dot( oeLs, oeN ) ) / ( PI * oeDs2 + oeA );
		float oeA2 = pow2( pow2( material.roughness ) );
		float oeK = oeA2 / ( oeA2 + 0.25 * oeWs );
		reflectedLight.directSpecular += rectAreaLight.color * min( vec3( 4.0 ), ( PI * oeWs * oeK * saturate( dot( geometryNormal, oeLs ) ) ) * BRDF_GGX( oeLs, geometryViewDir, geometryNormal, material ) ); // (bounded: no pixel of a rough wet surface sparks)
	}
`;
  let leaned = null;
  // three.js's shader chunks with the rectangle's closed form in place of the LTC one (once; before the lights exist,
  // so no program has been built with the other)
  function lean() {
    if (leaned != null) return leaned;
    const C = THREE.ShaderChunk, src = C.lights_physical_pars_fragment, i = src.indexOf('void RE_Direct_RectArea_Physical'), DECL = /uniform sampler2D ltc_1;\s*uniform sampler2D ltc_2;/;
    let k = -1; // (the function's own closing brace)
    for (let q = i < 0 ? src.length : src.indexOf('{', i), depth = 0; q < src.length; q++) { if (src[q] === '{') depth++; else if (src[q] === '}' && --depth === 0) { k = q; break; } }
    if (k < 0 || !/BRDF_GGX\s*\(/.test(src.slice(0, i)) || !DECL.test(C.lights_pars_begin)) { console.warn('area lights: three.js has changed its rectangle chunk'); return (leaned = false); }
    C.lights_physical_pars_fragment = src.slice(0, i) + LEAN.trim() + src.slice(k + 1);
    C.lights_pars_begin = C.lights_pars_begin.replace(DECL, '');
    return (leaned = true);
  }

  async function create(Wd, renderer, { tier = 'low', gain = 1, fill = [], ground = () => 0 } = {}) {
    const n = COUNT[tier] || 0, info = Wd.screens;
    const none = { lights: [], screens: [], cards: [], update() {}, count: 0 };
    if (!n || !info || (!info.meshes.length && !fill.length)) return none;
    if (LTC) {
      try {
        const lib = await import('three/addons/lights/RectAreaLightUniformsLib.js');
        lib.RectAreaLightUniformsLib.init();
      } catch (e) { console.warn('area lights unavailable:', e); return none; }
    } else if (!lean()) return none;
    const screens = [];
    for (const e of info.meshes) { e.mesh.updateMatrixWorld(true); screens.push(...screensOf(e)); }
    const cards = fill.map(f => {
      const L = new THREE.RectAreaLight(new THREE.Color(f.colour || '#ffd9b0').convertSRGBToLinear(), 0, f.w || 60, f.h || 60);
      const gz = ground(f.at[0], f.at[1]);
      L.position.set(f.at[0], gz + (f.z || 30), -f.at[1]);
      if (f.aim) L.lookAt(f.aim[0], gz + (f.aim[2] || 0), -f.aim[1]); // (a card that lights something from its side: a statue)
      else L.lookAt(f.at[0], gz - 10, -f.at[1]);
      L.userData.k = f.k ?? 1;
      Wd.world.add(L);
      return L;
    });
    // each programme's keyframe colours, once its sheet has loaded
    const means = new Map();
    const lights = [];
    for (let i = 0; i < Math.min(n, screens.length); i++) {
      const L = new THREE.RectAreaLight(0x000000, 0, 1, 1);
      L.userData = { screen: null, w: 0 };
      Wd.world.add(L);
      lights.push(L);
    }
    const look = new THREE.Vector3(), tmp = new THREE.Color();
    let last = -1;
    // (every sheet as soon as it is in, one a frame, not when a light first goes to it: by then a desktop may hold the
    // picture as blocks, which nothing here can read: tex.js late)
    const cold = [...new Set(screens.map(s => s.entry))];
    const readable = img => img && img.width > 0 && img.complete !== false && (img instanceof HTMLImageElement || img instanceof HTMLCanvasElement || (typeof ImageBitmap === 'function' && img instanceof ImageBitmap));
    function warm() {
      const i = cold.findIndex(e => means.has(e.m) || readable(e.mat.map && e.mat.map.image));
      if (i < 0) return;
      const [e] = cold.splice(i, 1);
      if (!means.has(e.m)) means.set(e.m, cellMeans(e.m, e.mat.map.image));
    }
    function colourOf(s, t, hour, night) {
      const m = s.entry.m, cm = means.get(m);
      if (!cm) return null;
      const F = m.frames || 1, D = (m.frame_s || 4) * F, tt = t + s.phase, k = Math.floor(tt / D);
      let clip = scrClip(s.mask, ((k % s.clips) + s.clips) % s.clips), ct = tt / D - k;
      const [sc, sp, sl] = m.sync || [-1, 1e9, 0], st = ((t % sp) + sp) % sp;
      if (s.sync > 0.5 && sc >= 0 && st < sl) { clip = sc; ct = st / sl; }
      const c = cm[Math.min(cm.length - 1, clip * F + Math.floor(ct * F))];
      if (!c) return null;
      const on = s.on < s.off ? hour >= s.on && hour <= s.off : hour >= s.on || hour <= s.off;
      return tmp.copy(c).multiplyScalar(on ? s.bright * (2.4 + (1 - 2.4) * night) : 0);
    }
    if (screens.length && Wd.night && Wd.night.setGlowScale) Wd.night.setGlowScale(0.3);
    const api = {
      lights, screens, cards, count: lights.length,
      // per frame: each screen's colour now, and the lights on the nearest
      update(camera, dt) {
        const t = info.clock.t.value, hour = info.clock.hour.value, night = info.night.value;
        for (const L of cards) L.intensity = L.userData.k * night;
        if (last < 0) last = t;
        if (cold.length) warm();
        const cp = camera.position;
        for (const s of screens) s.score = cp.distanceTo(s.c) / Math.sqrt(s.area);
        const want = screens.filter(s => s.n.dot(look.copy(cp).sub(s.c)) > -0.3 * cp.distanceTo(s.c) || cp.distanceTo(s.c) < 30)
          .sort((a, b) => a.score - b.score).slice(0, lights.length);
        const k = 1 - Math.exp(-dt / 0.35);
        for (const L of lights) if (L.userData.screen && !want.includes(L.userData.screen)) L.userData.want = 0; else L.userData.want = 1;
        for (const s of want) {
          if (lights.some(L => L.userData.screen === s)) continue;
          const free = lights.find(L => !L.userData.screen) || lights.find(L => L.userData.want === 0 && L.userData.w < 0.02);
          if (!free) continue;
          Object.assign(free.userData, { screen: s, w: 0, want: 1 });
          free.position.copy(s.c).addScaledVector(s.n, 0.25);
          free.width = s.w; free.height = s.h;
          free.lookAt(look.copy(s.c).addScaledVector(s.n, 10));
          free.color.setRGB(0, 0, 0);
        }
        for (const L of lights) {
          const u = L.userData, s = u.screen;
          if (!s) { L.intensity = 0; continue; }
          u.w += ((u.want ? 1 : 0) - u.w) * k * 2;
          if (!u.want && u.w < 0.01) { u.screen = null; L.intensity = 0; continue; }
          const c = colourOf(s, t, hour, night);
          if (c) s.col.lerp(c, k); // the light eases between keyframes, as a wall's glow does
          L.color.copy(s.col);
          // (in the sun a screen lights little round it, and in full daylight nothing: a light of no intensity is passed
          // over in the shaders, lens.js loopAreaLights)
          L.intensity = u.w * gain * SPILL * (0.06 * Math.min(1, night / 0.05) + 0.94 * night);
        }
      },
    };
    return api;
  }
  return { create, COUNT };
})();
