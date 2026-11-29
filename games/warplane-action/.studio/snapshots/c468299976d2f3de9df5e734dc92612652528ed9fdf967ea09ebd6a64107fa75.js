/* Warplane Action — 3D low-poly carrier-based fighter shooter (three.js).
 * Classic script: the page provides window.THREE and
 * window.GAME = { title, rules, slots: { slot: { tile, custom } }, assets }.
 *
 * phase (host-visible): title -> playing -> won / lost.
 * stage (internal, while playing): takeoff (land runway) -> combat (over
 * land->sea) -> landing (carrier arrestment).
 * Everything is flat-shaded low-poly geometry built in code; slot art files
 * are only used when the user marks a slot custom (then camera-facing sprite). */
(function () {
  'use strict';

  var GAME = window.GAME || {};
  var canvas = document.getElementById('game');
  var parentWindow = window.parent && window.parent !== window ? window.parent : null;

  function post(message) {
    if (!parentWindow) return;
    message.source = 'dsh-game-studio';
    try { parentWindow.postMessage(message, '*'); } catch (e) { /* host may be gone */ }
  }
  function reportError(text) { post({ type: 'error', message: String(text).slice(0, 300) }); }
  window.addEventListener('error', function (event) { reportError(event.message || event.error || 'error'); });
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason;
    reportError((reason && reason.message) || reason || 'unhandled rejection');
  });

  /* 1. RULES */
  var DEFAULTS = {
    duration: 70,
    hearts: 3,
    jetSpeed: 26,
    jetSize: 3.6,
    scrollSpeed: 55,
    fireInterval: 0.15,
    bulletSpeed: 120,
    enemyBulletSpeed: 52,
    fighterHp: 2,
    gunshipHp: 6,
    bomberHp: 14,
    fortressHp: 40,
    bossAtTime: 22,
    shieldSeconds: 7,
    spawnEvery: 1.7,
    maxEnemies: 5,
    pickupSize: 2.6,
    landingTime: 25,
    takeoffTime: 4.5,
    seed: 11,
    palette: {
      skyTopDay: '#2f7fd0', skyBottomDay: '#bfe3f2', skyTopNight: '#0a1226', skyBottomNight: '#1d2c50',
      fogDay: '#a8cfe0', fogNight: '#14203a',
      waterDay: '#1a6fa8', waterNight: '#0e2a48', landGrass: '#6bab5c', landDirt: '#8b6446',
      sand: '#e2cd96', runway: '#565d66', accent: '#ffc463'
    }
  };
  function merge(fallback, value) {
    if (typeof fallback === 'number') return typeof value === 'number' && isFinite(value) ? value : fallback;
    if (typeof fallback === 'string') return typeof value === 'string' && value ? value : fallback;
    if (typeof fallback === 'boolean') return typeof value === 'boolean' ? value : fallback;
    var out = {};
    for (var key in fallback) out[key] = merge(fallback[key], value && typeof value === 'object' ? value[key] : undefined);
    return out;
  }
  var R = merge(DEFAULTS, GAME.rules || {});
  var SLOTS = GAME.slots || {};
  var ASSETS = GAME.assets || {};
  var TITLE = GAME.title || 'Warplane Action';
  function customArt(slot) { return !!(SLOTS[slot] && SLOTS[slot].custom && ASSETS[slot]); }

  /* 2. RENDERER */
  var THREE = window.THREE;
  var renderer;
  try {
    if (!THREE) throw new Error('the three.js runtime is missing');
    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: false, alpha: true, powerPreference: 'high-performance' });
  } catch (error) {
    var note = document.createElement('div');
    note.textContent = 'This game needs WebGL, which is not available here (' + (error && error.message || error) + ').';
    note.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:24px;color:#fff;font:16px system-ui,sans-serif;text-align:center;background:#1d2550';
    document.body.appendChild(note);
    reportError('WebGL unavailable: ' + (error && error.message || error));
    window.__gameState = function () { return { phase: 'error', score: 0, renderer: 'none' }; };
    return;
  }
  // Software renderers (sandbox/CI) get shadows off and pixelRatio 1;
  // real GPUs keep the full-quality path.
  var LOW_END = false;
  try {
    var glCtx = renderer.getContext();
    var dbgExt = glCtx.getExtension('WEBGL_debug_renderer_info');
    var gpuName = dbgExt ? String(glCtx.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL)) : '';
    LOW_END = /swiftshader|llvmpipe|softpipe|software/i.test(gpuName);
  } catch (e) { LOW_END = false; }
  renderer.setPixelRatio(LOW_END ? 0.75 : Math.min(2, window.devicePixelRatio || 1));
  if (LOW_END) renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = !LOW_END;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.setClearColor(0x000000, 0);

  var scene = new THREE.Scene();
  scene.fog = new THREE.Fog(R.palette.fogDay, 70, 250);
  var camera = new THREE.PerspectiveCamera(55, 1, 0.1, 600);

  /* 3. HELPERS */
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function rand(a, b) { return a + Math.random() * ((b || 0) - (a || 0)); }
  function radialTexture(stops, size) {
    var c = document.createElement('canvas');
    c.width = c.height = size || 128;
    var g = c.getContext('2d');
    var grad = g.createRadialGradient(c.width / 2, c.height / 2, 0, c.width / 2, c.height / 2, c.width / 2);
    for (var i = 0; i < stops.length; i++) grad.addColorStop(stops[i][0], stops[i][1]);
    g.fillStyle = grad;
    g.fillRect(0, 0, c.width, c.height);
    var texture = new THREE.CanvasTexture(c);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }
  var GLOW = radialTexture([[0, 'rgba(255,230,160,1)'], [0.25, 'rgba(255,196,99,0.55)'], [1, 'rgba(255,170,60,0)']]);
  var SMOKE = radialTexture([[0, 'rgba(255,255,255,0.85)'], [0.5, 'rgba(255,255,255,0.35)'], [1, 'rgba(255,255,255,0)']]);
  var FLASH = radialTexture([[0, 'rgba(255,240,200,1)'], [0.35, 'rgba(255,170,80,0.8)'], [1, 'rgba(255,120,40,0)']]);
  function matte(hex) { return new THREE.MeshPhongMaterial({ color: hex, flatShading: true, shininess: 14 }); }

  /** Merge every opaque mesh of a group into ONE draw call (vertex colours),
   * exactly like the voxel template does for characters. Nodes tagged
   * userData.keep (flames, glows, wakes) survive as-is with world transforms
   * baked, so per-frame animation of the group still works. */
  function mergeGroup(root) {
    root.updateMatrixWorld(true);
    var pos = [], nor = [], col = [], idx = [];
    var keepNodes = [];
    root.traverse(function (n) {
      if (n === root) return;
      if (n.userData && n.userData.keep) {
        var wp = n.getWorldPosition(new THREE.Vector3());
        keepNodes.push({ node: n, x: wp.x, y: wp.y, z: wp.z });
        return;
      }
      if (!n.isMesh) return;
      var g2 = n.geometry.clone();
      g2.applyMatrix4(n.matrixWorld);
      var base = pos.length / 3;
      var pa = g2.attributes.position, na = g2.attributes.normal;
      var c = n.material.color || new THREE.Color('#ffffff');
      for (var v = 0; v < pa.count; v++) {
        pos.push(pa.getX(v), pa.getY(v), pa.getZ(v));
        nor.push(na.getX(v), na.getY(v), na.getZ(v));
        col.push(c.r, c.g, c.b);
      }
      var ix = g2.index ? g2.index.array : null;
      if (ix) for (var k = 0; k < ix.length; k++) idx.push(base + ix[k]);
      else for (var k2 = 0; k2 < pa.count; k2++) idx.push(base + k2);
    });
    var merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    merged.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    merged.setIndex(idx);
    var mesh = new THREE.Mesh(merged, new THREE.MeshPhongMaterial({ vertexColors: true, flatShading: true, shininess: 14 }));
    mesh.castShadow = true;
    var children = root.children.slice();
    children.forEach(function (n) { root.remove(n); });
    root.add(mesh);
    keepNodes.forEach(function (k) {
      k.node.position.set(k.x, k.y, k.z);
      root.add(k.node);
    });
    return root;
  }

  /* 4. LOW-POLY MODEL BUILDERS — every aircraft faces -Z (forward). */
  function buildJet(minimal) {
    var g = new THREE.Group();
    var body = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.62, 3.4, 8), matte('#a9b4bf'));
    body.rotation.x = -Math.PI / 2; body.position.z = 0.2; g.add(body);
    var nose = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.6, 8), matte('#b8c2cc'));
    nose.rotation.x = -Math.PI / 2; nose.position.z = -2.4; g.add(nose);
    var tailCone = new THREE.Mesh(new THREE.ConeGeometry(0.62, 1.4, 8), matte('#8d97a2'));
    tailCone.rotation.x = Math.PI / 2; tailCone.position.z = 2.6; g.add(tailCone);
    var wing = new THREE.Mesh(new THREE.BoxGeometry(7.4, 0.14, 2.3), matte('#9aa5b0'));
    wing.position.set(0, -0.08, 0.7); wing.rotation.y = 0; g.add(wing);
    var wingTipL = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.1, 1.2), matte('#8d97a2'));
    wingTipL.position.set(-3.6, -0.02, 1.0); g.add(wingTipL);
    var wingTipR = wingTipL.clone(); wingTipR.position.x = 3.6; g.add(wingTipR);
    var stab = new THREE.Mesh(new THREE.BoxGeometry(3.3, 0.12, 1.1), matte('#9aa5b0'));
    stab.position.set(0, 0.12, 2.5); g.add(stab);
    var finL = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.25, 1.5), matte('#8d97a2'));
    finL.position.set(-0.5, 0.68, 2.35); finL.rotation.z = 0.13; g.add(finL);
    var finR = finL.clone(); finR.position.x = 0.5; finR.rotation.z = -0.13; g.add(finR);
    var canopy = new THREE.Mesh(new THREE.SphereGeometry(0.5, 10, 8, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshPhongMaterial({ color: '#63d8ea', flatShading: true, shininess: 60, transparent: true, opacity: 0.92 }));
    canopy.scale.set(1, 0.75, 2.1); canopy.position.set(0, 0.4, -0.75); g.add(canopy);
    var intakeL = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.55, 1.8), matte('#8d97a2'));
    intakeL.position.set(-0.78, -0.18, -0.2); g.add(intakeL);
    var intakeR = intakeL.clone(); intakeR.position.x = 0.78; g.add(intakeR);
    var flame = null;
    if (!minimal) {
      flame = new THREE.Mesh(new THREE.ConeGeometry(0.4, 1.6, 8), new THREE.MeshBasicMaterial({ color: '#ffb347', transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }));
      flame.rotation.x = -Math.PI / 2; flame.position.z = 3.6;
      flame.userData.keep = true;
      g.add(flame);
      g.userData.flame = flame;
      g.userData.lights = navLights(g, 3.2);
    }
    return g;
  }
  function navLights(g, span) {
    var portL = new THREE.Sprite(new THREE.SpriteMaterial({ map: GLOW, color: '#ff5d6c', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    portL.scale.set(0.9, 0.9, 1); portL.position.set(-span * 0.5, 0.15, 0.7);
    var starL = new THREE.Sprite(new THREE.SpriteMaterial({ map: GLOW, color: '#7ce8a0', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    starL.scale.set(0.9, 0.9, 1); starL.position.set(span * 0.5, 0.15, 0.7);
    portL.userData.keep = starL.userData.keep = true;
    g.add(portL, starL);
    portL.visible = starL.visible = false;
    return [portL, starL];
  }
  function buildFighter() {
    var g = new THREE.Group();
    var body = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.6, 2.8, 8), matte('#a84048'));
    body.rotation.x = -Math.PI / 2; g.add(body);
    var nose = new THREE.Mesh(new THREE.ConeGeometry(0.4, 1.4, 8), matte('#8f3438'));
    nose.rotation.x = -Math.PI / 2; nose.position.z = -2.0; g.add(nose);
    var wing = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.14, 1.9), matte('#8f3438'));
    wing.position.set(0, -0.06, 0.6); g.add(wing);
    var fin = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.0, 1.2), matte('#6e282c'));
    fin.position.set(0, 0.55, 1.7); g.add(fin);
    var canopy = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshPhongMaterial({ color: '#ffb347', flatShading: true, shininess: 50 }));
    canopy.scale.set(1, 0.7, 1.8); canopy.position.set(0, 0.34, -0.5); g.add(canopy);
    g.userData.lights = navLights(g, 2.8);
    return g;
  }
  function buildGunship() {
    var g = new THREE.Group();
    var body = new THREE.Mesh(new THREE.ConeGeometry(1.5, 5.4, 7), matte('#8f3438'));
    body.rotation.x = -Math.PI / 2; body.position.z = -0.4; g.add(body);
    var podL = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 3.0, 8), matte('#6e282c'));
    podL.rotation.x = -Math.PI / 2; podL.position.set(-1.9, 0.25, 0.6); g.add(podL);
    var podR = podL.clone(); podR.position.x = 1.9; g.add(podR);
    var wing = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.2, 2.0), matte('#7d2f38'));
    wing.position.set(0, 0, 0.9); g.add(wing);
    var gunL = new THREE.Mesh(new THREE.SphereGeometry(0.36, 8, 6), matte('#2e333b'));
    gunL.position.set(-1.9, -0.2, -1.0); g.add(gunL);
    var gunR = gunL.clone(); gunR.position.x = 1.9; g.add(gunR);
    g.userData.lights = navLights(g, 3.2);
    return g;
  }
  function buildBomber() {
    var g = new THREE.Group();
    var body = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 1.0, 5.2, 9), matte('#5a2730'));
    body.rotation.x = -Math.PI / 2; g.add(body);
    var nose = new THREE.Mesh(new THREE.SphereGeometry(0.75, 9, 7), matte('#4d1d24'));
    nose.position.z = -2.6; g.add(nose);
    var wing = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.22, 2.8), matte('#4d1d24'));
    wing.position.set(0, 0.15, 0.4); g.add(wing);
    for (var i = 0; i < 4; i++) {
      var nac = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 1.7, 8), matte('#2e333b'));
      nac.rotation.x = -Math.PI / 2;
      nac.position.set(i < 2 ? -3.9 + i * 1.5 : 2.4 + (i - 2) * 1.5, -0.25, -0.3);
      g.add(nac);
    }
    var fin = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.7, 1.9), matte('#4d1d24'));
    fin.position.set(0, 1.0, 2.4); g.add(fin);
    var bomb = new THREE.Mesh(new THREE.CapsuleGeometry(0.35, 1.4, 4, 8), matte('#3a414c'));
    bomb.rotation.x = -Math.PI / 2; bomb.position.set(0, -0.8, 0.4); g.add(bomb);
    g.userData.lights = navLights(g, 5.0);
    return g;
  }
  function buildFortress() {
    var g = new THREE.Group();
    var hull = new THREE.Mesh(new THREE.BoxGeometry(6.4, 2.6, 10.5), matte('#7d2f38'));
    g.add(hull);
    var deck = new THREE.Mesh(new THREE.BoxGeometry(7.4, 0.7, 11.5), matte('#4d1d24'));
    deck.position.y = 1.4; g.add(deck);
    var wing = new THREE.Mesh(new THREE.BoxGeometry(15.5, 0.4, 3.6), matte('#4d1d24'));
    wing.position.set(0, 0.6, 1.5); g.add(wing);
    for (var i = 0; i < 4; i++) {
      var eng = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 2.6, 8), matte('#2e333b'));
      eng.rotation.x = -Math.PI / 2;
      eng.position.set(i < 2 ? -6.2 + i * 1.9 : 4.3 + (i - 2) * 1.9, 0.2, 1.5);
      g.add(eng);
    }
    var tower = new THREE.Mesh(new THREE.BoxGeometry(1.9, 2.1, 2.4), matte('#612428'));
    tower.position.set(0, 2.8, 2.6); g.add(tower);
    var gunL = new THREE.Mesh(new THREE.SphereGeometry(0.62, 8, 6), matte('#20242b'));
    gunL.position.set(-2.5, -1.2, -3.4); g.add(gunL);
    var gunR = gunL.clone(); gunR.position.x = 2.5; g.add(gunR);
    var eye = new THREE.Mesh(new THREE.SphereGeometry(0.55, 10, 8), new THREE.MeshBasicMaterial({ color: '#ffb347' }));
    eye.position.set(0, -0.8, -5.0); g.add(eye);
    g.userData.lights = navLights(g, 7.0);
    return g;
  }
  function buildCrate(kind) {
    var g = new THREE.Group();
    var boxColor = kind === 'shield' ? '#7d8ba0' : '#a8763e';
    var box = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.4, 1.7), matte(boxColor));
    g.add(box);
    var band = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.28, 1.78), matte('#5f411f'));
    g.add(band);
    var canopyColor = kind === 'shield' ? '#3a6fa8' : '#7c8a4a';
    var canopy = new THREE.Mesh(new THREE.SphereGeometry(1.65, 10, 7, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshPhongMaterial({ color: canopyColor, flatShading: true, side: THREE.DoubleSide, shininess: 8 }));
    canopy.position.y = 2.3; g.add(canopy);
    for (var i = 0; i < 4; i++) {
      var line = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.5, 4), matte('#4a3a28'));
      var a = i * Math.PI / 2 + Math.PI / 4;
      line.position.set(Math.cos(a) * 0.85, 1.5, Math.sin(a) * 0.85);
      line.rotation.z = Math.cos(a) * 0.42; line.rotation.x = -Math.sin(a) * 0.42;
      g.add(line);
    }
    var glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: GLOW, color: kind === 'shield' ? '#8fd3ff' : '#ffd66b', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    glow.scale.set(4.4, 4.4, 1); glow.position.y = 1.1;
    glow.userData.keep = true;
    g.add(glow);
    g.userData.glow = glow;
    return g;
  }
  function buildCarrier() {
    var g = new THREE.Group();
    var hull = new THREE.Mesh(new THREE.BoxGeometry(13, 2.4, 30), matte('#4e5660'));
    hull.position.y = 1.2; g.add(hull);
    var bow = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 6.4, 8, 3), matte('#4e5660'));
    bow.rotation.x = -Math.PI / 2; bow.position.z = -18.6; g.add(bow);
    var deck = new THREE.Mesh(new THREE.BoxGeometry(14.6, 0.5, 29), matte('#5a636e'));
    deck.position.y = 2.65; deck.receiveShadow = true; g.add(deck);
    var deckBow = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 7.2, 7.4, 3), matte('#5a636e'));
    deckBow.rotation.x = -Math.PI / 2; deckBow.position.set(0, 2.65, -21.6); g.add(deckBow);
    var strip = new THREE.Mesh(new THREE.BoxGeometry(7.4, 0.06, 26), matte('#4e5660'));
    strip.position.set(0.4, 2.92, -2); strip.rotation.y = -0.12; g.add(strip);
    var dash;
    for (var i = 0; i < 9; i++) {
      dash = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.07, 2.1), matte('#e8e4d8'));
      dash.position.set(0.4 - i * 0.62, 2.98, -12.5 + i * 2.7);
      dash.rotation.y = -0.12;
      g.add(dash);
    }
    var edge = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.07, 24), matte('#e3b53c'));
    edge.position.set(-3.3, 2.98, -1.6); edge.rotation.y = -0.12; g.add(edge);
    var island = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.6, 7.5), matte('#6d7683'));
    island.position.set(5.6, 4.2, 3.5); g.add(island);
    var bridge = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.0, 3.0), matte('#3a414b'));
    bridge.position.set(5.6, 5.6, 2.2); g.add(bridge);
    var mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 3.4, 6), matte('#2e343d'));
    mast.position.set(5.6, 7.4, 4.6); g.add(mast);
    var radar = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 6), matte('#cfd4da'));
    radar.position.set(5.6, 9.2, 4.6); g.add(radar);
    var wake = new THREE.Mesh(new THREE.PlaneGeometry(17, 13), new THREE.MeshBasicMaterial({ map: SMOKE, color: '#dff1f7', transparent: true, opacity: 0.55, depthWrite: false }));
    wake.rotation.x = -Math.PI / 2; wake.position.set(0, 0.08, 20);
    wake.userData.keep = true;
    g.add(wake);
    for (var j = 0; j < 5; j++) {
      var pj = buildJet(true);
      pj.scale.setScalar(0.42);
      pj.position.set(-5.2 + (j % 2) * 0.9, 3.1, 9.5 - j * 2.3);
      pj.rotation.y = 0.18;
      g.add(pj);
    }
    mergeGroup(g);
    return g;
  }
  function buildIsland(small) {
    var g = new THREE.Group();
    var rad = small ? rand(6, 10) : rand(9, 15);
    var sand = new THREE.Mesh(new THREE.ConeGeometry(rad, rand(1.8, 2.6), 9), matte(R.palette.sand));
    sand.position.y = 0.6; sand.receiveShadow = true; g.add(sand);
    var grass = new THREE.Mesh(new THREE.ConeGeometry(rad * 0.62, rand(1.2, 2.0), 9), matte(R.palette.landGrass));
    grass.position.y = 1.9; g.add(grass);
    var palms = 1 + Math.floor(rand(0, 3));
    for (var p = 0; p < palms; p++) {
      var trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 1.7, 5), matte('#6b4a32'));
      trunk.position.set(rand(-rad * 0.3, rad * 0.3), 3.0, rand(-rad * 0.3, rad * 0.3));
      g.add(trunk);
      var frond = new THREE.Mesh(new THREE.ConeGeometry(1.0, 0.8, 6), matte('#3f7d4a'));
      frond.position.set(trunk.position.x, 4.0, trunk.position.z);
      g.add(frond);
    }
    mergeGroup(g);
    return g;
  }

  /* Factory map used by the game and the studio's character renders. */
  var FACTORIES = { jet: buildJet, fighter: buildFighter, gunship: buildGunship, bomber: buildBomber, fortress: buildFortress, pickup: function () { return buildCrate('coin'); }, shield: function () { return buildCrate('shield'); }, carrier: buildCarrier };
  var ENEMY_SPEC = {
    fighter: { size: 3.1, hp: R.fighterHp, vz: 46, y: 9.5, r: 1.9, score: 100, amp: 9, swf: 1.6, fireEvery: [2.0, 3.2] },
    gunship: { size: 4.3, hp: R.gunshipHp, vz: 24, y: 8.0, r: 2.6, score: 250, amp: 3.5, swf: 0.7, fireEvery: [2.2, 3.1] },
    bomber: { size: 5.4, hp: R.bomberHp, vz: 17, y: 12.5, r: 3.3, score: 600, amp: 0, swf: 0, fireEvery: [3.0, 3.0] },
    fortress: { size: 9.5, hp: R.fortressHp, vz: 20, y: 13.0, r: 5.4, score: 1500, amp: 12, swf: 0.35, fireEvery: [3.8, 3.8] }
  };

  function makeBody(slot, size) {
    var node = FACTORIES[slot]();
    if (size) node.scale.setScalar(size / 5.4);
    mergeGroup(node);
    node.traverse(function (n) { if (n.isMesh) { n.castShadow = true; } });
    scene.add(node);
    return node;
  }

  /* 5. WORLD */
  var WATER_Y = 0;
  var water = new THREE.Mesh(new THREE.CircleGeometry(260, 40), LOW_END ? new THREE.MeshBasicMaterial({ color: R.palette.waterDay }) : new THREE.MeshPhongMaterial({ color: R.palette.waterDay, flatShading: false, shininess: 70, specular: '#264a66' }));
  water.rotation.x = -Math.PI / 2;
  water.position.y = WATER_Y;
  water.receiveShadow = true;
  scene.add(water);

  // Land + runway: one slab that slides +z and is left behind after the coast.
  var runway = new THREE.Group();
  var slab = new THREE.Mesh(new THREE.BoxGeometry(150, 0.9, 340), matte(R.palette.landGrass));
  slab.position.set(0, 0.45, -140);
  slab.receiveShadow = true;
  runway.add(slab);
  var beach = new THREE.Mesh(new THREE.BoxGeometry(150, 0.7, 16), matte(R.palette.sand));
  beach.position.set(0, 0.35, -316);
  runway.add(beach);
  var asphalt = new THREE.Mesh(new THREE.BoxGeometry(13, 0.12, 150), matte(R.palette.runway));
  asphalt.position.set(0, 0.95, -50);
  asphalt.receiveShadow = true;
  runway.add(asphalt);
  var edgeL = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.13, 150), matte('#e8e4d8'));
  edgeL.position.set(-6.3, 0.97, -50); runway.add(edgeL);
  var edgeR = edgeL.clone(); edgeR.position.x = 6.3; runway.add(edgeR);
  for (var d = 0; d < 16; d++) {
    var dash = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.13, 3.2), matte('#e8e4d8'));
    dash.position.set(0, 0.97, -118 + d * 8.6);
    runway.add(dash);
  }
  for (var pk = 0; pk < 6; pk++) {
    var key = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.13, 5), matte('#e8e4d8'));
    key.position.set(-5 + pk * 2, 0.97, 20);
    runway.add(key);
  }
  var towerB = new THREE.Mesh(new THREE.BoxGeometry(3, 2.6, 3), matte('#c9b8a0'));
  towerB.position.set(-14, 2.2, 6); runway.add(towerB);
  var towerTop = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.4, 3.6), matte('#8a5a3c'));
  towerTop.position.set(-14, 3.7, 6); runway.add(towerTop);
  for (var tr = 0; tr < 26; tr++) {
    var tx = (tr % 2 ? -1 : 1) * rand(12, 60), tz = rand(-290, 24);
    if (Math.abs(tx) < 12 && tz > -135) continue;
    var trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.4, 2.2, 5), matte('#6b4a32'));
    trunk.position.set(tx, 2.0, tz); runway.add(trunk);
    var crown = new THREE.Mesh(new THREE.ConeGeometry(1.7, 2.4, 7), matte(tr % 3 ? '#3f7d4a' : '#4b8f50'));
    crown.position.set(tx, 4.2, tz); runway.add(crown);
  }
  mergeGroup(runway);
  runway.children[0].castShadow = false;
  runway.children[0].receiveShadow = true;
  scene.add(runway);

  // Islands in the open sea.
  var islands = [];
  function spawnIsland() {
    var node = buildIsland(Math.random() < 0.5);
    node.position.set(rand(-52, 52), 0, -290);
    node.rotation.y = rand(0, Math.PI * 2);
    scene.add(node);
    islands.push(node);
  }

  // Foam streaks (one instanced draw call) and clouds give the scroll speed cues.
  var STREAKS = 22;
  var streakMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#cfe9f5', transparent: true, opacity: 0.4, depthWrite: false }), STREAKS);
  streakMesh.frustumCulled = false;
  scene.add(streakMesh);
  var streaks = [];
  for (var st = 0; st < STREAKS; st++) streaks.push({ x: rand(-90, 90), z: rand(-220, 40), len: rand(1.4, 3.4) });
  function updateStreaks() {
    for (var i = 0; i < STREAKS; i++) {
      var s = streaks[i];
      dummy.position.set(s.x, 0.07, s.z);
      dummy.rotation.set(-Math.PI / 2, 0, 0);
      dummy.scale.set(1, s.len, 1);
      dummy.updateMatrix();
      streakMesh.setMatrixAt(i, dummy.matrix);
    }
    streakMesh.instanceMatrix.needsUpdate = true;
  }
  var clouds = [];
  for (var cl = 0; cl < 6; cl++) {
    var puff = new THREE.Sprite(new THREE.SpriteMaterial({ map: SMOKE, color: '#ffffff', transparent: true, opacity: 0.75, depthWrite: false }));
    puff.scale.set(rand(14, 26), rand(6, 11), 1);
    puff.position.set(rand(-90, 90), rand(24, 38), rand(-260, 30));
    scene.add(puff);
    clouds.push(puff);
  }

  /* 6. LIGHTS + SKY */
  var hemi = new THREE.HemisphereLight('#bcd8ff', '#3a4a58', 1.05);
  scene.add(hemi);
  var sun = new THREE.DirectionalLight('#fff1d8', 2.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = sun.shadow.camera.bottom = -34;
  sun.shadow.camera.right = sun.shadow.camera.top = 34;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 120;
  sun.shadow.bias = -0.0008;
  scene.add(sun, sun.target);
  var starGeo = new THREE.BufferGeometry(), starPos = [];
  for (var sp = 0; sp < 220; sp++) {
    var theta = rand(0, Math.PI * 2), phi = 0.10 + rand(0, 0.5);
    starPos.push(Math.cos(theta) * Math.cos(phi) * 190, Math.sin(phi) * 190, Math.sin(theta) * Math.cos(phi) * 190);
  }
  starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
  var stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: '#fff4dc', size: 1.5, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.9 }));
  stars.visible = false;
  scene.add(stars);
  var moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: radialTexture([[0, '#fffbe8'], [0.42, '#fff1c2'], [0.5, 'rgba(255,230,170,0.35)'], [1, 'rgba(255,220,150,0)']]), fog: false, depthWrite: false }));
  moon.scale.set(22, 22, 1);
  moon.visible = false;
  scene.add(moon);

  /* 7. PLAYER + ENTITIES */
  var jet = { x: 0, y: 1.15, z: 0, vx: 0, vy: 0, tilt: 0, onGround: true, node: makeBody('jet', R.jetSize) };
  var bubble = new THREE.Mesh(new THREE.SphereGeometry(2.6, 14, 10), new THREE.MeshBasicMaterial({ color: '#9fe8ff', transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending }));
  bubble.visible = false;
  jet.node.add(bubble);

  var enemies = [], pickups = [];

  // Pooled instances: player tracers, enemy rounds, sparks, smoke puffs.
  var dummy = new THREE.Object3D();
  function makePool(count, geometry, material) {
    var mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.frustumCulled = false;
    scene.add(mesh);
    var arr = [];
    for (var i = 0; i < count; i++) {
      arr.push({ life: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 1, color: null });
      dummy.position.set(0, -999, 0);
      dummy.scale.setScalar(0.0001);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    return { mesh: mesh, arr: arr };
  }
  function hideInstance(pool, i) {
    dummy.position.set(0, -999, 0);
    dummy.scale.setScalar(0.0001);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    pool.mesh.setMatrixAt(i, dummy.matrix);
  }
  var tracers = makePool(64, new THREE.BoxGeometry(0.18, 0.18, 2.6), new THREE.MeshBasicMaterial({ color: '#ffe08a' }));
  var rounds = makePool(48, new THREE.SphereGeometry(0.42, 8, 6), new THREE.MeshBasicMaterial({ color: '#ff6a4a' }));
  var sparks = makePool(130, new THREE.BoxGeometry(0.34, 0.34, 0.34), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  var puffs = [];
  for (var pf = 0; pf < 26; pf++) {
    var puffS = new THREE.Sprite(new THREE.SpriteMaterial({ map: SMOKE, color: '#ffffff', transparent: true, opacity: 0, depthWrite: false }));
    puffS.visible = false;
    scene.add(puffS);
    puffs.push({ sprite: puffS, life: 0, max: 1, vx: 0, vy: 0, vz: 0, size: 1 });
  }
  var flashes = [];
  for (var fl = 0; fl < 8; fl++) {
    var flashS = new THREE.Sprite(new THREE.SpriteMaterial({ map: FLASH, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    flashS.visible = false;
    scene.add(flashS);
    flashes.push({ sprite: flashS, life: 0 });
  }

  function burst(x, y, z, count, tint, spread) {
    var made = 0;
    for (var i = 0; i < sparks.arr.length && made < count; i++) {
      var p = sparks.arr[i];
      if (p.life > 0) continue;
      var a = rand(0, Math.PI * 2), up = rand(1, 8);
      p.life = rand(0.4, 0.9); p.x = x; p.y = y; p.z = z;
      p.vx = Math.cos(a) * rand(2, spread || 12); p.vz = Math.sin(a) * rand(2, spread || 12) + 8; p.vy = up;
      p.size = rand(0.5, 1.4);
      p.color = tint || (Math.random() < 0.7 ? '#ff9c4a' : '#3a3f46');
      made++;
    }
    for (var f = 0; f < flashes.length; f++) {
      if (flashes[f].life > 0) continue;
      flashes[f].life = 0.22;
      flashes[f].sprite.position.set(x, y, z);
      flashes[f].sprite.scale.set(rand(5, 8), rand(5, 8), 1);
      flashes[f].sprite.visible = true;
      break;
    }
  }
  function addPuff(x, y, z, size, life, color) {
    for (var i = 0; i < puffs.length; i++) {
      var p = puffs[i];
      if (p.life > 0) continue;
      p.life = p.max = life; p.vx = rand(-1, 1); p.vy = rand(0.5, 2); p.vz = rand(-1, 1) + 10;
      p.size = size;
      p.sprite.position.set(x, y, z);
      p.sprite.material.color.set(color || '#ffffff');
      p.sprite.visible = true;
      return;
    }
  }

  /* 8. AUDIO */
  var audio = null, muted = false;
  function ensureAudio() {
    if (audio) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audio = new AC();
      if (audio.state === 'suspended') { var p = audio.resume(); if (p && p.catch) p.catch(function () {}); }
    } catch (e) { audio = null; }
  }
  function blip(freq, duration, type, volume, slideTo) {
    if (muted || !audio) return;
    try {
      var now = audio.currentTime, osc = audio.createOscillator(), gain = audio.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), now + duration);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(volume || 0.07, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain).connect(audio.destination);
      osc.start(now); osc.stop(now + duration + 0.02);
    } catch (e) { /* audio is optional */ }
  }
  var sfx = {
    shoot: function () { blip(1050, 0.05, 'square', 0.02, 660); },
    boom: function () { blip(160, 0.3, 'sawtooth', 0.09, 55); },
    bigboom: function () { blip(110, 0.55, 'sawtooth', 0.12, 36); },
    pickup: function () { blip(940, 0.1, 'triangle', 0.06, 1400); },
    hurt: function () { blip(200, 0.26, 'sawtooth', 0.1, 70); },
    thud: function () { blip(90, 0.2, 'square', 0.12, 48); },
    airborne: function () { blip(520, 0.1, 'triangle', 0.07); setTimeout(function () { blip(780, 0.14, 'triangle', 0.07); }, 100); },
    win: function () { blip(660, 0.12, 'triangle', 0.07); setTimeout(function () { blip(880, 0.12, 'triangle', 0.07); }, 130); setTimeout(function () { blip(1100, 0.2, 'triangle', 0.08); }, 260); },
    lose: function () { blip(320, 0.45, 'sawtooth', 0.09, 70); }
  };

  /* 9. HUD — DOM layered over the canvas. */
  function el(tag, css, parent) {
    var node = document.createElement(tag);
    node.style.cssText = css;
    (parent || document.body).appendChild(node);
    return node;
  }
  var FONT = 'font-family:system-ui,-apple-system,"Segoe UI",sans-serif;';
  var hud = el('div', 'position:fixed;inset:0;pointer-events:none;user-select:none;color:#fff;' + FONT
    + 'font-size:clamp(14px,2.4vmin,22px);text-shadow:0 2px 6px rgba(0,0,0,.45)');
  var pillCss = 'position:absolute;top:2.2vmin;padding:.45em .9em;border-radius:999px;background:rgba(10,16,32,.42);'
    + 'border:1px solid rgba(255,255,255,.14);backdrop-filter:blur(6px);display:flex;gap:.6em;align-items:center;font-weight:700';
  var leftPill = el('div', pillCss + ';left:2.2vmin', hud);
  var heartsEl = el('span', 'color:#ff8a9a;letter-spacing:.08em', leftPill);
  var scoreEl = el('span', '', leftPill);
  var sortieEl = el('div', pillCss + ';left:50%;transform:translateX(-50%);font-size:.82em;color:#ffe2a8;display:none', hud);
  var timerEl = el('div', pillCss + ';right:2.2vmin;font-variant-numeric:tabular-nums', hud);
  var shieldEl = el('div', 'position:absolute;right:2.2vmin;top:calc(2.2vmin + 2.8em);padding:.3em .8em;border-radius:999px;'
    + 'background:rgba(120,220,255,.25);border:1px solid rgba(160,235,255,.5);font-size:.8em;font-weight:700;display:none', hud);
  var bossWrap = el('div', 'position:absolute;left:50%;transform:translateX(-50%);top:calc(2.2vmin + 5.4em);width:min(58vw,340px);'
    + 'height:14px;border-radius:9px;background:rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.25);display:none', hud);
  var bossFill = el('div', 'height:100%;width:100%;border-radius:8px;background:#ff6a4a', bossWrap);
  var bannerEl = el('div', 'position:absolute;left:50%;top:32%;transform:translate(-50%,-50%);text-align:center;width:92vw;'
    + 'font-weight:800;font-size:clamp(22px,5.4vmin,44px);color:#ffe2a8;text-shadow:0 2px 0 rgba(0,0,0,.55),0 4px 18px rgba(0,0,0,.4);opacity:0;transition:opacity .25s', hud);
  var joyBase = el('div', 'position:absolute;width:92px;height:92px;margin:-46px 0 0 -46px;border-radius:50%;'
    + 'border:2px solid rgba(255,255,255,.35);background:rgba(255,255,255,.08);display:none;pointer-events:none', hud);
  var joyKnob = el('div', 'position:absolute;left:50%;top:50%;width:40px;height:40px;margin:-20px 0 0 -20px;'
    + 'border-radius:50%;background:rgba(255,255,255,.55);box-shadow:0 2px 8px rgba(0,0,0,.35)', joyBase);
  var card = el('div', 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);text-align:center;width:min(86vw,560px);'
    + 'padding:1.4em 1.2em;border-radius:22px;background:rgba(10,14,30,.55);border:1px solid rgba(255,255,255,.16);backdrop-filter:blur(8px)', hud);
  var cardTitle = el('div', 'font-size:2.2em;font-weight:800;letter-spacing:.02em;color:#ffe2a8;line-height:1.15', card);
  var cardBody = el('div', 'margin-top:.55em;opacity:.95;line-height:1.5', card);
  var cardHint = el('div', 'margin-top:1em;font-weight:700;color:#fff3cf', card);
  function showCard(title, body, hint) {
    card.style.display = 'block';
    cardTitle.textContent = title;
    cardBody.textContent = body;
    cardHint.textContent = hint;
  }
  var bannerT = 0;
  function showBanner(text, life) {
    bannerEl.textContent = text;
    bannerEl.style.opacity = '1';
    bannerT = life || 2;
  }
  var hintEl = el('div', 'position:absolute;left:50%;bottom:9vmin;transform:translateX(-50%);width:92vw;text-align:center;'
    + 'font-size:.82em;font-weight:700;color:#bcd8ea;display:none', hud);

  /* 10. GAME STATE */
  var phase = 'title', stage = 'takeoff', paused = false;
  var score = 0, best = 0, hearts = R.hearts, timeLeft = R.duration;
  var level = 1, night = false, shieldT = 0, gunLevel = 1;
  var elapsed = 0, spawnTimer = 0, bomberClock = 18, bossSpawned = false;
  var invuln = 0, shakeT = 0, flow = 0, takeoffT = 0;
  var landingTimer = R.landingTime, touchdownT = -1, perfectLanding = false, carrierDone = false;
  var wonT = 0, endedAt = 0, fps = 60, fireTimer = 0.4, animT = 0, slowT = 0;
  var carrier = { node: null, cz: -240, target: 6, active: false, speed: 42 };
  var deckTop = 2.9;
  var rings = [];
  function buildRings() {
    for (var i = 0; i < 6; i++) {
      var ring = new THREE.Mesh(new THREE.RingGeometry(2.1, 2.7, 22), new THREE.MeshBasicMaterial({ color: '#9fe8ff', transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(0, deckTop + 0.4 + i * 2.2, -(16 + i * 22));
      ring.visible = false;
      rings.push(ring);
    }
  }
  buildRings();
  function setRings(on) {
    rings.forEach(function (r) {
      r.visible = on;
      if (on && !r.parent && carrier.node) carrier.node.add(r);
    });
  }
  try { best = Number(window.localStorage.getItem('dsh-game-studio:warplane:best')) || 0; } catch (e) { best = 0; }

  function setSky() {
    var top = night ? R.palette.skyTopNight : R.palette.skyTopDay;
    var bottom = night ? R.palette.skyBottomNight : R.palette.skyBottomDay;
    canvas.style.background = 'linear-gradient(to bottom,' + top + ' 0%,' + top + ' 30%,' + bottom + ' 100%)';
    scene.fog.color.set(night ? R.palette.fogNight : R.palette.fogDay);
    water.material.color.set(night ? R.palette.waterNight : R.palette.waterDay);
    hemi.intensity = night ? 0.5 : 1.05;
    sun.intensity = night ? 0.7 : 2.2;
    sun.color.set(night ? '#9fb6ff' : '#fff1d8');
    stars.visible = night;
    moon.visible = night;
  }

  function clearEntities() {
    enemies.forEach(function (e) { scene.remove(e.node); });
    pickups.forEach(function (p) { scene.remove(p.node); });
    islands.forEach(function (n) { scene.remove(n); });
    enemies = []; pickups = []; islands = [];
    if (carrier.node) { scene.remove(carrier.node); carrier.node = null; }
    carrier.active = false;
    setRings(false);
    for (var i = 0; i < tracers.arr.length; i++) { tracers.arr[i].life = 0; hideInstance(tracers, i); }
    for (var j = 0; j < rounds.arr.length; j++) { rounds.arr[j].life = 0; hideInstance(rounds, j); }
  }

  function setPhase(next) {
    phase = next;
    endedAt = performance.now();
    if (next !== 'playing' && drag) { drag = null; joyBase.style.display = 'none'; }
    if (next === 'title') {
      showCard(TITLE, 'Lepas landas dari pangkalan darat, bertempur di atas samudra, lalu mendarat di dek kapal induk.', 'Ketuk / tekan tombol untuk mulai');
      sortieEl.style.display = 'none';
    } else if (next === 'playing') {
      card.style.display = 'none';
      sortieEl.style.display = 'block';
    } else if (next === 'won') {
      showCard('MISI SUKSES', 'Skor ' + score + (perfectLanding ? ' — pendaratan sempurna di kapal induk!' : ' — selamat mendarat di kapal induk.') + ' Best: ' + best, 'Sortie ' + level + ' selesai — sortie ' + (level + 1) + ' dimulai...');
    } else if (next === 'lost') {
      showCard('JET HANCUR', 'Skor ' + score + '. Best: ' + best, 'Ketuk / tekan tombol untuk main lagi');
    }
    post({ type: 'state', phase: phase, score: score });
  }

  function startGame() {
    clearEntities();
    score = 0; hearts = R.hearts; timeLeft = R.duration;
    level = 1; night = false; shieldT = 0; gunLevel = 1;
    elapsed = 0; spawnTimer = 0; bomberClock = 18; bossSpawned = false;
    invuln = 0; shakeT = 0; fireTimer = 0.4; takeoffT = 0;
    landingTimer = R.landingTime; touchdownT = -1; perfectLanding = false; carrierDone = false;
    wonT = 0; paused = false; bannerT = 0;
    runway.position.z = 0;
    runway.visible = true;
    jet.x = 0; jet.y = 1.15; jet.z = 0; jet.vx = 0; jet.vy = 0; jet.tilt = 0; jet.onGround = true;
    stage = 'takeoff';
    setSky();
    bossWrap.style.display = 'none';
    showBanner('LEPAS LANDAS!', 2.2);
    blip(520, 0.12, 'triangle', 0.07, 780);
    setPhase('playing');
  }

  function startNextLevel() {
    level++;
    night = level >= 2;
    hearts = Math.min(R.hearts, hearts + 1);
    phase = 'playing';
    clearEntities();
    timeLeft = R.duration;
    elapsed = 0; spawnTimer = 0; bomberClock = 18; bossSpawned = false;
    invuln = 0; shieldT = 0; fireTimer = 0.4; takeoffT = 0;
    landingTimer = R.landingTime; touchdownT = -1; perfectLanding = false; carrierDone = false;
    wonT = 0; bannerT = 0;
    runway.position.z = 0;
    runway.visible = true;
    jet.x = 0; jet.y = 1.15; jet.z = 0; jet.vx = 0; jet.vy = 0; jet.tilt = 0; jet.onGround = true;
    stage = 'takeoff';
    bossWrap.style.display = 'none';
    setSky();
    showBanner('SORTIE ' + level + (night ? ' — MISI MALAM' : ''), 2.6);
    post({ type: 'state', phase: phase, score: score });
  }

  function finish(won) {
    if (score > best) { best = score; try { window.localStorage.setItem('dsh-game-studio:warplane:best', String(best)); } catch (e) { /* sandboxed */ } }
    if (won) { wonT = 2.4; sfx.win(); } else { sfx.lose(); }
    setPhase(won ? 'won' : 'lost');
  }
  function canRestart() { return performance.now() - endedAt > 700; }

  function enterLanding() {
    stage = 'landing';
    enemies.forEach(function (e) { scene.remove(e.node); });
    enemies = [];
    pickups.forEach(function (p) { scene.remove(p.node); });
    pickups = [];
    landingTimer = R.landingTime;
    touchdownT = -1;
    carrierDone = false;
    carrier.cz = -250;
    carrier.active = true;
    if (!carrier.node) carrier.node = makeBody('carrier', 0);
    carrier.node.visible = true;
    carrier.node.position.set(0, 0, carrier.cz);
    setRings(true);
    bossWrap.style.display = 'none';
    showBanner('KAPAL INDUK DI DEPAN!', 2.6);
    sfx.airborne();
  }

  function spawnEnemy(type) {
    var spec = ENEMY_SPEC[type];
    var lv = level - 1;
    var e = {
      type: type, hp: spec.hp + (type === 'fighter' ? lv : type === 'gunship' ? lv * 2 : type === 'bomber' ? lv * 2 : lv * 16),
      size: spec.size, r: spec.r, score: spec.score,
      x: rand(6, 30) * (Math.random() < 0.5 ? -1 : 1), y: spec.y + rand(-1, 1.5), z: -235,
      vz: spec.vz * (1 + lv * 0.12), baseX: 0, amp: spec.amp, swf: spec.swf,
      t: rand(0, 6), fireT: rand(spec.fireEvery[0], spec.fireEvery[1]) * (1 - Math.min(0.4, lv * 0.08)),
      burst: 0, burstT: 0, hurt: 0, maxHp: spec.hp + (type === 'fortress' ? lv * 16 : 0), node: makeBody(type, spec.size)
    };
    e.baseX = e.x;
    e.node.position.set(e.x, e.y, e.z);
    enemies.push(e);
    return e;
  }
  function spawnBomber() {
    spawnEnemy('bomber');
    showBanner('BOMBER BERAT MENDEKAT!', 2);
  }
  function spawnFortress() {
    spawnEnemy('fortress');
    showBanner('BENTENG TERBANG MENDEKAT!', 2.8);
    sfx.bigboom();
  }
  function dropCrate(x, y, z, kind) {
    pickups.push({ kind: kind, x: x, y: y, z: z, vy: -6, node: makeBody(kind === 'shield' ? 'shield' : 'pickup', R.pickupSize) });
  }
  function explode(e) {
    var big = e.type === 'bomber' || e.type === 'fortress';
    burst(e.x, e.y, e.z, big ? 30 : 16, null, big ? 18 : 12);
    addPuff(e.x, e.y, e.z, big ? 8 : 4.5, 0.9, '#e8e2d8');
    score += e.score;
    if (big) { shakeT = 0.5; sfx.bigboom(); } else sfx.boom();
    if (e.type === 'fortress') {
      dropCrate(e.x - 3, e.y, e.z, 'shield');
      dropCrate(e.x + 3, e.y, e.z, 'gun');
    } else if (big || Math.random() < 0.4) {
      dropCrate(e.x, e.y, e.z, big && Math.random() < 0.5 ? 'gun' : null);
    }
  }
  function removeEnemy(i) {
    var e = enemies[i];
    scene.remove(e.node);
    enemies.splice(i, 1);
  }
  function hurtJet() {
    if (invuln > 0 || shieldT > 0) return;
    hearts--;
    invuln = 1.5;
    shakeT = 0.4;
    sfx.hurt();
    burst(jet.x, jet.y, jet.z, 12, '#ff8a6e', 10);
    if (hearts <= 0) {
      hearts = 0;
      burst(jet.x, jet.y, jet.z, 30, '#ffcf5e', 16);
      sfx.bigboom();
      finish(false);
    }
  }

  /* 11. INPUT */
  var keys = {};
  var KEYMAP = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
  var auto = { up: false, down: false, left: false, right: false };
  window.addEventListener('keydown', function (event) {
    ensureAudio();
    if (event.code === 'KeyM') { muted = !muted; return; }
    if (phase === 'playing' && event.code === 'KeyP') { paused = !paused; showPause(); return; }
    if (KEYMAP[event.code]) { keys[KEYMAP[event.code]] = true; event.preventDefault(); }
    if (phase !== 'playing' && canRestart()) { startGame(); }
  });
  window.addEventListener('keyup', function (event) { if (KEYMAP[event.code]) keys[KEYMAP[event.code]] = false; });
  window.addEventListener('blur', function () { keys = {}; drag = null; joyBase.style.display = 'none'; if (phase === 'playing') { paused = true; showPause(); } });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { keys = {}; drag = null; if (phase === 'playing') { paused = true; showPause(); } }
  });
  function showPause() {
    if (paused) showCard('Jeda', 'Ketuk atau tekan P untuk lanjut', '');
    else card.style.display = 'none';
  }
  var drag = null;
  canvas.addEventListener('pointerdown', function (event) {
    ensureAudio();
    canvas.focus();
    if (phase !== 'playing') { if (canRestart()) startGame(); return; }
    if (paused) { paused = false; showPause(); return; }
    if (!drag) {
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0 };
      joyBase.style.display = 'block';
      joyBase.style.left = event.clientX + 'px';
      joyBase.style.top = event.clientY + 'px';
      try { canvas.setPointerCapture(event.pointerId); } catch (e) { /* not captured */ }
    }
  });
  canvas.addEventListener('pointermove', function (event) {
    if (!drag || event.pointerId !== drag.id) return;
    drag.dx = event.clientX - drag.x;
    drag.dy = event.clientY - drag.y;
    var r = 42, d = Math.hypot(drag.dx, drag.dy);
    var kx = d > r ? drag.dx / d * r : drag.dx;
    var ky = d > r ? drag.dy / d * r : drag.dy;
    joyKnob.style.transform = 'translate(' + kx.toFixed(1) + 'px,' + ky.toFixed(1) + 'px)';
  });
  function endDrag(event) {
    if (drag && event.pointerId === drag.id) { drag = null; joyBase.style.display = 'none'; }
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  function inputDir() {
    var x = (keys.right || auto.right ? 1 : 0) - (keys.left || auto.left ? 1 : 0);
    var y = (keys.up || auto.up ? 1 : 0) - (keys.down || auto.down ? 1 : 0);
    if (drag) {
      var len = Math.hypot(drag.dx, drag.dy);
      if (len > 10) { x = drag.dx / len; y = -drag.dy / len; }
    }
    var mag = Math.hypot(x, y);
    return mag > 0 ? { x: x / mag, y: y / mag } : { x: 0, y: 0 };
  }

  /* 12. FIRING */
  function firePlayer(dt) {
    fireTimer -= dt;
    if (fireTimer > 0) return;
    fireTimer = R.fireInterval;
    var made = 0;
    for (var i = 0; i < tracers.arr.length && made < (gunLevel === 1 ? 1 : gunLevel === 2 ? 2 : 3); i++) {
      var b = tracers.arr[i];
      if (b.life > 0) continue;
      if (gunLevel === 1) { b.x = jet.x; b.y = jet.y - 0.1; }
      else if (gunLevel === 2) { b.x = jet.x + (made === 0 ? -1.3 : 1.3); b.y = jet.y - 0.1; }
      else { b.x = jet.x + (made === 0 ? 0 : made === 1 ? -1.5 : 1.5); b.y = jet.y - (made === 0 ? 0.1 : 0.25); }
      b.z = jet.z - 2.6;
      b.vx = gunLevel === 3 && made > 0 ? (made === 1 ? -10 : 10) : 0;
      b.vy = 0; b.vz = -R.bulletSpeed;
      b.life = 3;
      made++;
    }
    burst(jet.x, jet.y, jet.z - 2.8, 2, '#ffe08a', 3);
    sfx.shoot();
  }
  function fireAimed(e, spread) {
    for (var i = 0; i < rounds.arr.length; i++) {
      var b = rounds.arr[i];
      if (b.life > 0) continue;
      var dx = jet.x - e.x, dy = jet.y - e.y, dz = jet.z - e.z;
      var d = Math.max(1, Math.sqrt(dx * dx + dy * dy + dz * dz));
      var sp = R.enemyBulletSpeed;
      b.vx = dx / d * sp + rand(-2, 2);
      b.vy = dy / d * sp;
      b.vz = dz / d * sp + flow * 0.25;
      if (spread) { b.vx += Math.sin(spread) * sp; b.vz += (Math.cos(spread) - 1) * sp; }
      b.x = e.x; b.y = e.y - 0.6; b.z = e.z + e.r;
      b.life = 6;
      return;
    }
  }

  /* 13. UPDATE */
  function moveJet(dt, speedScale) {
    var input = inputDir();
    var speed = R.jetSpeed * (speedScale || 1);
    if (stage === 'landing') {
      jet.vx = input.x * speed * 0.85;
      jet.vy += (input.y * speed * 0.55 - jet.vy) * Math.min(1, dt * 3);
      if (input.y === 0 && !jet.onGround) jet.vy -= 4.5 * dt;
    } else {
      jet.vx = input.x * speed;
      jet.vy = input.y * speed * 0.62;
    }
    jet.x = clamp(jet.x + jet.vx * dt, -36, 36);
    // Combat happens in one altitude band (like the 2D plane view); the sky
    // opens up during takeoff and the approach.
    var yLo = stage === 'combat' ? 6.5 : 1.0;
    var yHi = stage === 'combat' ? 14 : 30;
    jet.y = clamp(jet.y + jet.vy * dt, yLo, yHi);
    jet.tilt += ((jet.vx / (speed || 1)) * 0.5 - jet.tilt) * Math.min(1, dt * 6);
  }

  function updateTakeoff(dt) {
    takeoffT += dt;
    var p = clamp(takeoffT / R.takeoffTime, 0, 1);
    flow = R.scrollSpeed * (1 - (1 - p) * (1 - p));
    runway.position.z += flow * dt;
    jet.x = clamp(jet.x + jet.vx * dt, -4.6, 4.6);
    jet.y = 1.15 + 2.4 * p * p;
    jet.tilt = 0;
    if (Math.random() < 0.5) addPuff(jet.x + rand(-1, 1), 1.2, jet.z + 2.4, rand(0.7, 1.3), 0.6, '#d9d2c4');
    if (takeoffT >= R.takeoffTime) {
      stage = 'combat';
      jet.onGround = false;
      jet.vy = 9;
      elapsed = 0;
      invuln = 1.2;
      showBanner('AIRBORNE — BERTEMPU!', 2.4);
      sfx.airborne();
    }
  }

  function updateCombat(dt) {
    elapsed += dt;
    timeLeft -= dt;
    if (timeLeft <= 0) { timeLeft = 0; enterLanding(); return; }
    flow = R.scrollSpeed + 12 * Math.min(1, elapsed / 50);
    moveJet(dt, 1);
    firePlayer(dt);
    if (invuln > 0) invuln -= dt;
    if (shakeT > 0) shakeT -= dt;

    runway.position.z += flow * dt;
    if (runway.position.z > 420) runway.visible = false;
    for (var is = islands.length - 1; is >= 0; is--) {
      islands[is].position.z += flow * dt;
      if (islands[is].position.z > 60) { scene.remove(islands[is]); islands.splice(is, 1); }
    }
    if (runway.position.z > 330 && Math.random() < dt * 0.35) spawnIsland();
    for (var s2 = 0; s2 < streaks.length; s2++) {
      streaks[s2].z += flow * dt * 1.15;
      if (streaks[s2].z > 50) { streaks[s2].x = rand(-90, 90); streaks[s2].z = rand(-260, -180); streaks[s2].len = rand(1.4, 3.4); }
    }
    updateStreaks();
    for (var c2 = 0; c2 < clouds.length; c2++) {
      clouds[c2].position.z += flow * dt * 0.8;
      if (clouds[c2].position.z > 40) { clouds[c2].position.set(rand(-90, 90), rand(24, 38), rand(-280, -200)); }
    }

    // Spawning.
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawnEnemy(Math.random() < 0.62 ? 'fighter' : 'gunship');
      spawnTimer = Math.max(0.95, R.spawnEvery - 0.6 * Math.min(1, elapsed / 50)) / (1 + (level - 1) * 0.12);
    }
    bomberClock -= dt;
    if (bomberClock <= 0) {
      var hasBomber = false;
      for (var b3 = 0; b3 < enemies.length; b3++) if (enemies[b3].type === 'bomber') hasBomber = true;
      if (!hasBomber) spawnBomber();
      bomberClock = 22;
    }
    if (!bossSpawned && timeLeft <= R.bossAtTime) { spawnFortress(); bossSpawned = true; }

    var drift = flow * 0.4;
    for (var i = enemies.length - 1; i >= 0; i--) {
      var e = enemies[i];
      e.t += dt;
      if (e.hurt > 0) e.hurt -= dt;
      e.z += (e.vz + drift) * dt;
      var spec = ENEMY_SPEC[e.type];
      if (e.type === 'fighter') {
        e.baseX += clamp(jet.x - e.baseX, -7, 7) * dt * 0.7;
        e.x = e.baseX + Math.sin(e.t * e.swf) * e.amp;
        e.y = spec.y + Math.sin(e.t * 1.3) * 1.6;
        e.fireT -= dt;
        if (e.fireT <= 0 && e.z > -180 && e.z < -12) { fireAimed(e, 0); e.fireT = rand(spec.fireEvery[0], spec.fireEvery[1]) / (1 + (level - 1) * 0.12); }
      } else if (e.type === 'gunship') {
        e.baseX += clamp(jet.x - e.baseX, -5, 5) * dt * 0.5;
        e.x = e.baseX + Math.sin(e.t * e.swf) * e.amp;
        e.fireT -= dt;
        if (e.burst > 0) {
          e.burstT -= dt;
          if (e.burstT <= 0) { fireAimed(e, 0); e.burst--; e.burstT = 0.14; }
        } else if (e.fireT <= 0 && e.z > -180 && e.z < -10) {
          e.burst = 2; e.burstT = 0; e.fireT = rand(spec.fireEvery[0], spec.fireEvery[1]) / (1 + (level - 1) * 0.12);
        }
      } else if (e.type === 'fortress') {
        if (e.z < -62) { /* still approaching */ }
        else {
          e.z += (-62 - e.z) * Math.min(1, dt * 1.2);
          e.baseX += clamp(jet.x - e.baseX, -4.5, 4.5) * dt * 0.35;
          e.x = e.baseX + Math.sin(e.t * e.swf) * e.amp;
          e.fireT -= dt;
          if (e.burst > 0) {
            e.burstT -= dt;
            if (e.burstT <= 0) { fireAimed(e, rand(-0.3, 0.3)); e.burst--; e.burstT = 0.18; }
          } else if (e.fireT <= 0 && e.z > -180) {
            for (var s3 = -2; s3 <= 2; s3++) fireAimed(e, s3 * 0.3);
            e.burst = 2 + Math.min(3, level - 1);
            e.burstT = 0.6;
            e.fireT = 3.8 / (1 + (level - 1) * 0.1);
          }
        }
      } else { // bomber
        e.x += clamp(jet.x - e.x, -3, 3) * dt * 0.4;
        e.fireT -= dt;
        if (e.fireT <= 0 && e.z > -180 && e.z < -10) {
          fireAimed(e, -0.3); fireAimed(e, 0); fireAimed(e, 0.3);
          e.fireT = 3.0;
        }
      }
      if (e.z > 24) { removeEnemy(i); continue; }
      e.node.position.set(e.x, e.y + Math.sin(e.t * 2.2) * 0.25, e.z);
      e.node.rotation.y = Math.PI + clamp((jet.x - e.x) * 0.012, -0.3, 0.3);
      e.node.rotation.z = e.type === 'fighter' ? Math.cos(e.t * e.swf) * 0.24 : 0;
    }

    // Player tracers.
    for (var t3 = 0; t3 < tracers.arr.length; t3++) {
      var b4 = tracers.arr[t3];
      if (b4.life <= 0) { hideInstance(tracers, t3); continue; }
      b4.life -= dt;
      b4.x += b4.vx * dt; b4.y += b4.vy * dt; b4.z += b4.vz * dt;
      if (b4.z < -270 || b4.life <= 0) { b4.life = 0; hideInstance(tracers, t3); continue; }
      dummy.position.set(b4.x, b4.y, b4.z);
      dummy.rotation.set(Math.PI / 2, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      tracers.mesh.setMatrixAt(t3, dummy.matrix);
      for (var j4 = enemies.length - 1; j4 >= 0; j4--) {
        var e4 = enemies[j4];
        var dx4 = b4.x - e4.x, dy4 = b4.y - e4.y, dz4 = b4.z - e4.z;
        if (dx4 * dx4 + dy4 * dy4 + dz4 * dz4 < (e4.r + 0.9) * (e4.r + 0.9)) {
          b4.life = 0;
          e4.hp -= 1;
          e4.hurt = 0.12;
          burst(b4.x, b4.y, b4.z, 4, '#ffd66b', 5);
          if (e4.hp <= 0) { explode(e4); removeEnemy(j4); }
          break;
        }
      }
    }
    tracers.mesh.instanceMatrix.needsUpdate = true;

    // Enemy rounds.
    for (var r3 = 0; r3 < rounds.arr.length; r3++) {
      var eb = rounds.arr[r3];
      if (eb.life <= 0) { hideInstance(rounds, r3); continue; }
      eb.life -= dt;
      eb.x += eb.vx * dt; eb.y += eb.vy * dt; eb.z += eb.vz * dt;
      if (eb.z > 30 || eb.z < -280 || Math.abs(eb.x) > 80 || eb.y < 0.2 || eb.life <= 0) { eb.life = 0; hideInstance(rounds, r3); continue; }
      var ddx = eb.x - jet.x, ddy = eb.y - jet.y, ddz = eb.z - jet.z;
      if (invuln <= 0 && stage === 'combat' && ddx * ddx + ddy * ddy + ddz * ddz < 1.9) {
        eb.life = 0;
        hideInstance(rounds, r3);
        hurtJet();
        continue;
      }
      dummy.position.set(eb.x, eb.y, eb.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      rounds.mesh.setMatrixAt(r3, dummy.matrix);
    }
    rounds.mesh.instanceMatrix.needsUpdate = true;

    // Enemy bodies vs jet.
    if (invuln <= 0) {
      for (var k4 = enemies.length - 1; k4 >= 0; k4--) {
        var en = enemies[k4];
        var bx = en.x - jet.x, by = en.y - jet.y, bz = en.z - jet.z;
        if (bx * bx + by * by + bz * bz < (en.r + 1.6) * (en.r + 1.6)) {
          en.hp -= 4;
          if (en.hp <= 0) { explode(en); removeEnemy(k4); }
          hurtJet();
          break;
        }
      }
    }

    // Supply crates.
    for (var p3 = pickups.length - 1; p3 >= 0; p3--) {
      var pk = pickups[p3];
      pk.y += pk.vy * dt;
      pk.z += flow * 0.35 * dt;
      if (pk.y < 1.0) pk.y = 1.0;
      pk.node.position.set(pk.x, pk.y, pk.z);
      pk.node.rotation.y += dt * 1.4;
      if (pk.z > 30) { scene.remove(pk.node); pickups.splice(p3, 1); continue; }
      var px = pk.x - jet.x, py = pk.y - jet.y, pz = pk.z - jet.z;
      if (stage === 'combat' && px * px + py * py + pz * pz < 11) {
        scene.remove(pk.node);
        pickups.splice(p3, 1);
        var text = '+150';
        if (pk.kind === 'gun') {
          if (gunLevel < 3) { gunLevel++; text = 'MERIAM ×' + gunLevel; }
          else { score += 200; text = '+200'; }
        } else if (pk.kind === 'shield') {
          shieldT = R.shieldSeconds; text = 'PERISAI!';
        } else {
          score += 150;
        }
        showBanner(text, 1.1);
        burst(pk.x, pk.y, pk.z, 10, '#ffd66b', 8);
        sfx.pickup();
      }
    }

    if (shieldT > 0) shieldT = Math.max(0, shieldT - dt);
    var boss = null;
    for (var b5 = 0; b5 < enemies.length; b5++) if (enemies[b5].type === 'fortress') boss = enemies[b5];
    if (boss) {
      bossWrap.style.display = 'block';
      bossFill.style.width = Math.max(0, boss.hp / boss.maxHp * 100) + '%';
    } else bossWrap.style.display = 'none';
  }

  function updateLanding(dt) {
    flow = 30;
    if (invuln > 0) invuln -= dt;
    if (shakeT > 0) shakeT -= dt;
    runway.position.z += flow * dt;
    for (var s4 = 0; s4 < streaks.length; s4++) {
      streaks[s4].z += flow * dt;
      if (streaks[s4].z > 50) { streaks[s4].x = rand(-90, 90); streaks[s4].z = rand(-260, -180); streaks[s4].len = rand(1.4, 3.4); }
    }
    updateStreaks();
    for (var c4 = 0; c4 < clouds.length; c4++) {
      clouds[c4].position.z += flow * dt * 0.8;
      if (clouds[c4].position.z > 40) clouds[c4].position.set(rand(-90, 90), rand(24, 38), rand(-280, -200));
    }

    // The carrier slides in and holds just ahead of the jet.
    if (carrier.active) {
      if (carrier.cz < carrier.target) {
        carrier.cz = Math.min(carrier.target, carrier.cz + carrier.speed * dt);
        carrierDone = carrier.cz >= carrier.target;
        if (carrierDone && Math.random() < 0.3) addPuff(rand(-10, 10), 0.3, carrier.cz + 22, rand(2, 4), 0.9, '#dff1f7');
      }
      carrier.node.position.set(0, 0, carrier.cz);
    }

    if (touchdownT >= 0) {
      touchdownT += dt;
      jet.x += (0 - jet.x) * Math.min(1, dt * 5);
      jet.y += (deckTop + 0.75 - jet.y) * Math.min(1, dt * 5);
      jet.tilt *= Math.exp(-dt * 6);
      jet.node.position.set(jet.x, jet.y, jet.z);
      jet.node.rotation.set(0, 0, jet.tilt);
      if (Math.random() < 0.4) addPuff(jet.x + rand(-1, 1), jet.y - 0.6, jet.z + 2, rand(0.6, 1.2), 0.6, '#ffffff');
      if (touchdownT >= 1.5) {
        if (perfectLanding) { score += 500; }
        finish(true);
      }
      return;
    }

    landingTimer -= dt;
    if (landingTimer <= 0) {
      showBanner('BAHAN BAKAR HABIS!', 2);
      hearts--;
      if (hearts <= 0) { hearts = 0; finish(false); return; }
      landingTimer = R.landingTime;
      jet.y = Math.max(jet.y, 10);
      jet.vy = 0;
      carrier.cz = -70;
      carrierDone = false;
      return;
    }

    moveJet(dt, 0.6);

    var bandMin = carrier.cz - 9, bandMax = carrier.cz - 3;
    var inBand = carrier.active && bandMin <= jet.z && jet.z <= bandMax;
    if (inBand && jet.y <= deckTop + 0.3) {
      if (Math.abs(jet.x) < 5.5 && jet.vy > -9) {
        touchdownT = 0;
        jet.onGround = true;
        perfectLanding = Math.abs(jet.x) < 2.2;
        score += perfectLanding ? 1500 : 1000;
        showBanner(perfectLanding ? 'PERFECT!' : 'TD!', 1.6);
        burst(jet.x, deckTop + 0.4, jet.z, 14, '#e8e4d8', 9);
        shakeT = 0.3;
        sfx.thud();
        return;
      }
      sfx.hurt();
      showBanner(Math.abs(jet.x) < 8 ? 'TERLALU CEPAT!' : 'GARIS TERLEWAT!', 1.8);
      jet.y = Math.max(jet.y, 10);
      jet.vy = 0;
      carrier.cz = -70;
      carrierDone = false;
      return;
    }
    if (jet.y < deckTop + 0.3 && !inBand) {
      // Descended onto nothing: sea if off the deck, deck edge if close.
      if (Math.abs(jet.x) > 8 || carrier.cz < 0) {
        burst(jet.x, 0.6, jet.z, 20, '#cfeaf5', 12);
        sfx.hurt();
        hearts--;
        if (hearts <= 0) { hearts = 0; finish(false); return; }
        showBanner('JATUH DI LAUT!', 2);
        jet.y = 10;
        jet.vy = 0;
        carrier.cz = -70;
        carrierDone = false;
        return;
      }
      showBanner('GARIS TERLEWAT!', 1.8);
      jet.y = 10;
      jet.vy = 0;
      carrier.cz = -70;
      carrierDone = false;
      return;
    }
  }

  function update(dt, now) {
    animT += dt;
    if (phase === 'won') { wonT -= dt; if (wonT <= 0) startNextLevel(); }
    // Pooled particles animate in every phase.
    for (var i = 0; i < sparks.arr.length; i++) {
      var p = sparks.arr[i];
      if (p.life > 0) {
        p.life -= dt;
        p.vy -= 9 * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if (p.y < 0.2) p.y = 0.2;
      }
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(animT * 3 + i, animT * 2, 0);
      dummy.scale.setScalar(p.life > 0 ? p.size * Math.min(1, p.life * 2.4) : 0.0001);
      dummy.updateMatrix();
      sparks.mesh.setMatrixAt(i, dummy.matrix);
      if (p.color) { sparks.mesh.setColorAt(i, new THREE.Color(p.color)); p.color = null; }
    }
    sparks.mesh.instanceMatrix.needsUpdate = true;
    if (sparks.mesh.instanceColor) sparks.mesh.instanceColor.needsUpdate = true;
    for (var f = 0; f < flashes.length; f++) {
      var fl2 = flashes[f];
      if (fl2.life > 0) {
        fl2.life -= dt;
        fl2.sprite.material.opacity = Math.max(0, fl2.life / 0.22);
        if (fl2.life <= 0) fl2.sprite.visible = false;
      }
    }
    for (var q = 0; q < puffs.length; q++) {
      var pf2 = puffs[q];
      if (pf2.life > 0) {
        pf2.life -= dt;
        pf2.sprite.position.x += pf2.vx * dt;
        pf2.sprite.position.y += pf2.vy * dt;
        pf2.sprite.position.z += (pf2.vz + flow * 0.4) * dt;
        var k = pf2.life / pf2.max;
        pf2.sprite.material.opacity = k * 0.75;
        pf2.sprite.scale.setScalar(pf2.size * (1.6 - k));
        if (pf2.life <= 0) pf2.sprite.visible = false;
      }
    }

    if (phase === 'playing' && !paused) {
      if (stage === 'takeoff') updateTakeoff(dt);
      else if (stage === 'combat') updateCombat(dt);
      else if (stage === 'landing') updateLanding(dt);
    }

    // Jet presentation.
    var blink = invuln > 0 && Math.floor(animT * 10) % 2 === 0;
    jet.node.visible = !blink;
    if (touchdownT < 0) {
      jet.node.position.set(jet.x, jet.y, jet.z);
      jet.node.rotation.set(stage === 'takeoff' ? -0.12 * Math.min(1, takeoffT / 2) : clamp(-jet.vy * 0.012, -0.3, 0.3), 0, jet.tilt);
    }
    jet.node.userData.flame.visible = !jet.onGround;
    jet.node.userData.flame.scale.set(1, rand(0.8, 1.5), 1);
    bubble.visible = shieldT > 0;
    bubble.material.opacity = 0.16 + Math.sin(animT * 8) * 0.06;
    var lights = jet.node.userData.lights;
    if (lights) lights.forEach(function (l, idx) { l.visible = night && Math.floor(animT * 2.5 + idx) % 2 === 0; });
    if (!jet.onGround && stage !== 'landing' && Math.random() < 0.45) {
      addPuff(jet.x + rand(-0.5, 0.5), jet.y - 0.2, jet.z + 3.4, rand(0.5, 1.0), 0.55, 'rgba(255,255,255,1)');
    }
    enemies.forEach(function (e) {
      var ls = e.node.userData.lights;
      if (ls) ls.forEach(function (l, idx) { l.visible = night && Math.floor(animT * 2.5 + idx + 1) % 2 === 0; });
    });

    if (bannerT > 0) {
      bannerT -= dt;
      if (bannerT <= 0.25) bannerEl.style.opacity = '0';
    }
    // Glide-path rings breathe while the approach is live.
    if (stage === 'landing' && carrier.active) {
      var pulse = 0.4 + Math.abs(Math.sin(animT * 2.2)) * 0.3;
      rings.forEach(function (r) { r.material.opacity = pulse; });
    }
  }

  /* 14. CAMERA */
  var camX = 0, camY = 8;
  function placeCamera(dt) {
    camX = lerp(camX, jet.x * 0.55, Math.min(1, dt * 4));
    camY = lerp(camY, jet.y + 5.4, Math.min(1, dt * 4));
    var shX = shakeT > 0 ? rand(-1, 1) * shakeT * 1.6 : 0;
    var shY = shakeT > 0 ? rand(-1, 1) * shakeT * 1.6 : 0;
    camera.position.set(camX + shX, camY + shY, jet.z + 13.5);
    camera.lookAt(jet.x * 0.85, jet.y - 0.4, jet.z - 16);
    sun.position.set(jet.x - 20, jet.y + 26, jet.z + 10);
    sun.target.position.set(jet.x, 0, jet.z - 10);
    moon.position.set(camX + 55, camY + 34, jet.z - 170);
    stars.position.set(camX, 0, jet.z);
    water.position.set(jet.x, WATER_Y, jet.z - 40);
    scene.fog.near = 70;
    scene.fog.far = 250;
  }

  function resize() {
    var width = window.innerWidth || 1, heightPx = window.innerHeight || 1;
    renderer.setSize(width, heightPx, false);
    camera.aspect = width / heightPx;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  /* 15. LOOP */
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    if (dt > 0) fps = lerp(fps, 1 / dt, 0.05);
    try {
      update(dt, now);
      placeCamera(dt);
      heartsEl.textContent = '♥'.repeat(Math.max(0, hearts)) + '♡'.repeat(Math.max(0, R.hearts - hearts));
      scoreEl.textContent = '✦ ' + score;
      var shown = stage === 'landing' ? landingTimer : timeLeft;
      var seconds = Math.ceil(Math.max(0, shown));
      timerEl.textContent = (stage === 'landing' ? 'BBM ' : '') + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
      shieldEl.style.display = shieldT > 0 ? 'block' : 'none';
      shieldEl.textContent = 'PERISAI ' + Math.ceil(shieldT) + 's';
      sortieEl.textContent = 'SORTIE ' + level + (night ? ' · MALAM' : '');
      var approachHint = stage === 'landing' && touchdownT < 0 && phase === 'playing';
      hintEl.style.display = approachHint ? 'block' : 'none';
      if (approachHint) hintEl.textContent = night ? 'Ikuti cincin panduan — turun ke garis tengah dek, pelan!' : 'Turun mengikuti cincin, tangkap garis tengah dek pelan!';
      renderer.render(scene, camera);
      // Quality guard for CPU-rendered environments.
      if (fps < 32 && now > 6000) {
        slowT += dt;
        if (slowT > 2 && sun.castShadow) { sun.castShadow = false; renderer.shadowMap.enabled = false; }
      } else slowT = 0;
    } catch (error) {
      reportError(error && error.message || error);
    }
  }
  setSky();
  setPhase('title');
  requestAnimationFrame(frame);

  function heroOnScreen() {
    var v = new THREE.Vector3(jet.x, jet.y, jet.z).project(camera);
    return Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1;
  }

  /* 16. CHARACTER RENDERS — close-ups for the studio's thumbnails. */
  var renderer3 = null;
  function renderSlots(size) {
    size = size || 256;
    if (!renderer3) {
      var c = document.createElement('canvas');
      renderer3 = new THREE.WebGLRenderer({ canvas: c, antialias: true, alpha: true, preserveDrawingBuffer: true });
      renderer3.setClearColor(0x000000, 0);
      renderer3.toneMapping = renderer.toneMapping;
      renderer3.toneMappingExposure = renderer.toneMappingExposure;
    }
    renderer3.setPixelRatio(1);
    renderer3.setSize(size, size, false);
    var out = {};
    Object.keys(FACTORIES).forEach(function (slot) {
      if (!SLOTS[slot] || customArt(slot)) return;
      var stage = new THREE.Scene();
      stage.add(new THREE.HemisphereLight('#c9d2ff', '#5b4434', 1.6));
      var key = new THREE.DirectionalLight('#ffe2c4', 2.2);
      key.position.set(-4, 6, 5);
      stage.add(key);
      var model = FACTORIES[slot]();
      stage.add(model);
      var box = new THREE.Box3().setFromObject(model), center = box.getCenter(new THREE.Vector3()), extent = box.getSize(new THREE.Vector3());
      var cam = new THREE.PerspectiveCamera(30, 1, 0.1, 500);
      var distance = Math.max(extent.x, extent.y, extent.z) / (2 * Math.tan(15 * Math.PI / 180)) * 1.22;
      cam.position.copy(center).add(new THREE.Vector3(0.6, 0.5, 1.05).normalize().multiplyScalar(distance));
      cam.lookAt(center);
      renderer3.render(stage, cam);
      out[slot] = renderer3.domElement.toDataURL('image/png');
      model.traverse(function (n) { if (n.geometry) n.geometry.dispose(); if (n.material) n.material.dispose(); });
    });
    return out;
  }
  window.__renderSlots = renderSlots;
  setTimeout(function () {
    if (!parentWindow) return;
    try { post({ type: 'renders', renders: renderSlots(256) }); } catch (error) { reportError('character renders failed: ' + (error && error.message || error)); }
  }, 400);

  /* 17. STATE + AUTOPILOT */
  window.__gameState = function () {
    return {
      phase: phase, stage: stage, paused: paused, score: score, best: best,
      level: level, night: night, shield: Math.round(shieldT * 100) / 100, gunLevel: gunLevel,
      time: Math.round((stage === 'landing' ? landingTimer : timeLeft) * 100) / 100,
      hearts: hearts,
      hero: { x: Math.round(jet.x * 100) / 100, y: Math.round(jet.z * 100) / 100 },
      jet: { x: Math.round(jet.x * 100) / 100, y: Math.round(jet.y * 100) / 100, z: Math.round(jet.z * 100) / 100, vy: Math.round(jet.vy * 100) / 100 },
      enemies: enemies.map(function (e) { return { x: Math.round(e.x * 10) / 10, y: Math.round(e.y * 10) / 10, z: Math.round(e.z * 10) / 10, type: e.type, hp: e.hp }; }),
      ebullets: (function () {
        var out = [];
        for (var i = 0; i < rounds.arr.length; i++) {
          var b = rounds.arr[i];
          if (b.life > 0 && b.z > jet.z - 120 && b.z < jet.z + 10) out.push({ x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, z: Math.round(b.z * 10) / 10 });
        }
        return out;
      })(),
      carrier: { z: Math.round(carrier.cz * 10) / 10, active: carrier.active, settled: carrierDone },
      deck: { top: deckTop, bandMin: Math.round((carrier.cz - 9) * 10) / 10, bandMax: Math.round((carrier.cz - 3) * 10) / 10 },
      fps: Math.round(fps), renderer: 'webgl', heroOnScreen: heroOnScreen()
    };
  };

  window.__autoplay = function (state) {
    auto.up = false; auto.down = false; auto.left = false; auto.right = false;
    if (!state || phase !== 'playing') return;
    if (stage === 'takeoff') return;
    var j = state.jet;
    if (stage === 'combat') {
      var list = state.enemies || [];
      // 1) Incoming rounds first: sidestep the nearest threat.
      var bullets = state.ebullets || [];
      var bullet = null, bBest = 1e9;
      for (var b2 = 0; b2 < bullets.length; b2++) {
        var rb = bullets[b2];
        var away = rb.z - j.z;
        if (away > 4 && away < 90 && Math.abs(rb.x - j.x) < 6.5 && Math.abs(rb.y - j.y) < 4) {
          var bd = away + Math.abs(rb.x - j.x) * 2;
          if (bd < bBest) { bBest = bd; bullet = rb; }
        }
      }
      if (bullet) {
        if (bullet.x >= j.x - 0.5) auto.left = true; else auto.right = true;
        auto.up = j.y < 12.6;
        auto.down = !auto.up;
        return;
      }
      // Wider net while the boss is up: its spread bursts are lethal up close.
      var bossUp = false;
      for (var bo = 0; bo < list.length; bo++) if (list[bo].type === 'fortress') bossUp = true;
      var dodge = null, dodgeD = 1e9;
      // 2) Dodge enemies sitting in the flight path (same plane, like the 2D view).
      for (var i = 0; i < list.length; i++) {
        var e = list[i];
        var rise = j.z - e.z;
        if (rise > (bossUp ? -130 : -95) && rise < 12 && Math.abs(e.x - j.x) < (bossUp ? 10 : 8)) {
          var dd = -rise + Math.abs(e.x - j.x);
          if (dd < dodgeD) { dodgeD = dd; dodge = e; }
        }
      }
      if (dodge) {
        if (dodge.x >= j.x - 1) auto.left = true; else auto.right = true;
        auto.up = j.y < 12.6;
        auto.down = !auto.up;
        return;
      }
      var target = null, bestD = 1e9;
      for (var k = 0; k < list.length; k++) {
        var en = list[k];
        var d2 = Math.abs(en.x - j.x) + (j.z - en.z > 130 ? 0 : 500) + (en.type === 'fortress' ? -45 : (en.type === 'bomber' ? -60 : 0));
        if (d2 < bestD) { bestD = d2; target = en; }
      }
      if (target) {
        if (target.x < j.x - 2.2) auto.left = true;
        else if (target.x > j.x + 2.2) auto.right = true;
        var dz = j.z - target.z;
        if (dz < 26 && Math.abs(target.x - j.x) < 6) {
          // Too close: climb briefly over it.
          auto.up = j.y < 13.2;
          auto.down = !auto.up;
        } else {
          auto.up = j.y < 10.5;
          auto.down = j.y > 12.5;
        }
      } else {
        auto.left = j.x > 8;
        auto.right = j.x < -8;
        auto.up = j.y < 10.5;
        auto.down = j.y > 12.5;
      }
    } else if (stage === 'landing') {
      if (touchdownT >= 0) return;
      var cx = 0;
      if (j.x < cx - 0.8) auto.right = true;
      else if (j.x > cx + 0.8) auto.left = true;
      var cz = state.carrier ? state.carrier.z : -250;
      if (!state.carrier || !state.carrier.settled) {
        // High hold until the deck is near, then step down the glide path.
        if (cz > -42) {
          if (j.y > 4.4) auto.down = true; else if (j.y < 3.8) auto.up = true;
        } else {
          if (j.y > 11) auto.down = true; else if (j.y < 9) auto.up = true;
        }
        return;
      }
      if (j.y > 3.6) auto.down = true;
      else if (j.y < 3.2) auto.up = true;
    }
  };
})();
