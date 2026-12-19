/* Warplane Action — Dogfight Edition (three.js).
 * Ace-Combat-style momentum flight vs fighter jets + AAA/SAM sites,
 * 16 selectable aircraft, gun / AAM / SEAD / flares, HP bar+numbers,
 * biome rotation per wave (sea → mountains → city → storm → night).
 *
 * phase: title -> hangar -> playing -> lost / won  (lost offers
 * continue-or-restart). Provided by the host: window.THREE and
 * window.GAME = { title, rules, slots, assets }.
 *
 * Controls (Ace Combat layout): stick = pitch+roll (expert), throttle,
 * gun, missile (lock-on), SEAD, flare (unlimited, 1.3s cd), high-G. */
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
  function reportError(text) {
    var msg = String(text).slice(0, 300);
    post({ type: 'error', message: msg });
    try { console.error('[game] ' + msg); } catch (e) { /* no console */ }
  }
  window.addEventListener('error', function (event) { reportError(event.message || event.error || 'error'); });
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason;
    reportError((reason && reason.message) || reason || 'unhandled rejection');
  });

  /* 1. RULES */
  var DEFAULTS = {
    hp: 100, gunAmmo: 600, gunRate: 0.085, gunDamage: 5,
    aamCount: 6, aamDamage: 40, aamLockTime: 1.2,
    seadCount: 4, seadDamage: 100,
    flareCooldown: 1.3,
    waveCount: 5, enemyCount: 5, aaaCount: 3, samCount: 2,
    enemyGunDamage: 4, aaaDamage: 4, samDamage: 35,
    missileSpeed: 175, aaRange: 900,
    physics: {
      gravity: 9.81, liftK: 0.008, dragK: 0.004, highGDrag: 0.00075,
      pitchRate: 1.35, rollRate: 2.1, bankTurn: 2.6,
      stallSpeed: 48, thrust: 2.55, alignRate: 0.55, ceiling: 780
    },
    combat: {
      gunSpeed: 430, enemyGunSpeed: 400, aaaSpeed: 330,
      aaaRange: 720, samRange: 1500, samLockTime: 1.6,
      enemyAamCooldown: 4.5, missileTurn: 2.1, seadTurn: 1.4,
      enemyFlareCd: 2.5, siteCapAaa: 6, siteCapSam: 4, aceHp: 300
    },
    seed: 11,
    palette: {
      skyTopDay: '#2f7fd0', skyBottomDay: '#bfe3f2',
      skyTopNight: '#0a1226', skyBottomNight: '#1d2c50',
      fogDay: '#a8cfe0', fogNight: '#14203a',
      waterDay: '#1a6fa8', waterNight: '#0e2a48',
      landGrass: '#6bab5c', landDirt: '#8b6446',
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
  // detect software GL BEFORE creating the renderer so MSAA can be enabled only on real GPUs
  var LOW_END = false;
  try {
    var probeCv = document.createElement('canvas');
    var probeGl = probeCv.getContext('webgl2') || probeCv.getContext('webgl');
    if (probeGl) {
      var dbgExt = probeGl.getExtension('WEBGL_debug_renderer_info');
      var gpuName = dbgExt ? String(probeGl.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL)) : '';
      LOW_END = /swiftshader|llvmpipe|softpipe|software/i.test(gpuName);
      var loseCtx = probeGl.getExtension('WEBGL_lose_context');
      if (loseCtx) loseCtx.loseContext();
    }
  } catch (e) { LOW_END = false; }
  try {
    if (!THREE) throw new Error('the three.js runtime is missing');
    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: !LOW_END, alpha: true, powerPreference: 'high-performance' });
  } catch (error) {
    var note = document.createElement('div');
    note.textContent = 'This game needs WebGL, which is not available here (' + (error && error.message || error) + ').';
    note.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:24px;color:#fff;font:16px system-ui,sans-serif;text-align:center;background:#1d2550';
    document.body.appendChild(note);
    reportError('WebGL unavailable: ' + (error && error.message || error));
    window.__gameState = function () { return { phase: 'error', score: 0, renderer: 'none' }; };
    return;
  }
  renderer.setPixelRatio(LOW_END ? 0.75 : Math.min(2, window.devicePixelRatio || 1));
  renderer.toneMapping = LOW_END ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = !LOW_END;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.setClearColor(0x000000, 0);

  var scene = new THREE.Scene();
  scene.fog = new THREE.Fog(R.palette.fogDay, 120, 1400);
  var camera = new THREE.PerspectiveCamera(58, 1, 0.5, 4200);
  // crisp rendering at any window size / orientation (was: never resized → stretched blur)
  function applySize() {
    var w = Math.max(1, window.innerWidth || 1), h = Math.max(1, window.innerHeight || 1);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', applySize);
  window.addEventListener('orientationchange', function () { setTimeout(applySize, 80); });
  applySize();

  /* 3. HELPERS */
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function wrapPi(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
  var _seed = R.seed >>> 0;
  function rnd() { _seed = (_seed + 0x6D2B79F5) >>> 0; var t = _seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
  function rr(a, b) { return a + rnd() * (b - a); }
  function hash2(x, y) { var s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); }
  function noise2(x, y) {
    var xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    return lerp(lerp(hash2(xi, yi), hash2(xi + 1, yi), u), lerp(hash2(xi, yi + 1), hash2(xi + 1, yi + 1), u), v);
  }
  function fbm(x, y) {
    var v = 0, a = 0.5, fx = x, fy = y;
    for (var i = 0; i < 4; i++) { v += a * noise2(fx, fy); fx *= 2.03; fy *= 1.97; a *= 0.5; }
    return v;
  }
  var V3 = THREE.Vector3;
  function tmpV() { return new V3(); }
  var _t1 = new V3(), _t2 = new V3(), _t3 = new V3(), _t4 = new V3();

  /* 3.5 AUDIO — procedural WebAudio SFX + engine drone (no external files;
   * OpenGame asset protocol: generate assets in code when possible). */
  var AC = null, master = null, eng = null, noiseBuffer = null, lastWarnBeep = 0;
  var muted = false;
  try { muted = localStorage.getItem('wpa_mute') === '1'; } catch (e) {}
  function audioInit() {
    if (AC) { if (AC.state === 'suspended') { try { AC.resume(); } catch (e) {} } return; }
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      AC = new Ctx();
      master = AC.createGain();
      master.gain.value = muted ? 0 : 0.4;
      master.connect(AC.destination);
      var len = Math.floor(AC.sampleRate * 0.5);
      noiseBuffer = AC.createBuffer(1, len, AC.sampleRate);
      var data = noiseBuffer.getChannelData(0);
      for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      // continuous engine drone (gain driven by throttle in engineUpdate)
      var o1 = AC.createOscillator(); o1.type = 'sawtooth';
      var o2 = AC.createOscillator(); o2.type = 'square';
      var flt = AC.createBiquadFilter(); flt.type = 'lowpass';
      flt.frequency.value = 320; flt.Q.value = 3;
      eng = AC.createGain(); eng.gain.value = 0;
      o1.frequency.value = 55; o2.frequency.value = 56.8;
      o1.connect(flt); o2.connect(flt); flt.connect(eng); eng.connect(master);
      o1.start(); o2.start();
      eng.o1 = o1; eng.o2 = o2; eng.f = flt;
      bgmEnsure();
    } catch (e) { AC = null; }
  }
  function sfxNoise(dur, vol, type, f0, f1) {
    if (!AC || !noiseBuffer) return;
    try {
      var src = AC.createBufferSource(); src.buffer = noiseBuffer;
      var flt = AC.createBiquadFilter(); flt.type = type || 'lowpass';
      flt.frequency.setValueAtTime(f0 || 1200, AC.currentTime);
      if (f1) flt.frequency.exponentialRampToValueAtTime(Math.max(40, f1), AC.currentTime + dur);
      var g = AC.createGain();
      g.gain.setValueAtTime(vol, AC.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, AC.currentTime + dur);
      src.connect(flt); flt.connect(g); g.connect(master);
      src.start(); src.stop(AC.currentTime + dur + 0.03);
    } catch (e) { /* audio is best-effort */ }
  }
  function sfxTone(freq, dur, vol, type, slideTo) {
    if (!AC) return;
    try {
      var o = AC.createOscillator(); o.type = type || 'square';
      o.frequency.setValueAtTime(freq, AC.currentTime);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), AC.currentTime + dur);
      var g = AC.createGain();
      g.gain.setValueAtTime(vol, AC.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, AC.currentTime + dur);
      o.connect(g); g.connect(master);
      o.start(); o.stop(AC.currentTime + dur + 0.03);
    } catch (e) { /* audio is best-effort */ }
  }
  var sfx = {
    gun: function (v) { sfxNoise(0.07, v || 0.22, 'bandpass', 2400, 800); },
    launch: function () { sfxNoise(0.55, 0.25, 'bandpass', 1000, 180); sfxTone(320, 0.45, 0.07, 'sawtooth', 80); },
    boom: function (v) { sfxNoise(0.9, v || 0.45, 'lowpass', 1000, 60); sfxTone(75, 0.55, (v || 0.45) * 0.6, 'sine', 28); },
    lock: function () { sfxTone(1180, 0.09, 0.16, 'square'); },
    flare: function () { sfxNoise(0.55, 0.25, 'highpass', 3200); },
    warn: function () {
      sfxTone(960, 0.1, 0.18, 'square');
      setTimeout(function () { sfxTone(960, 0.1, 0.18, 'square'); }, 150);
    },
    hit: function () { sfxNoise(0.05, 0.18, 'highpass', 4200); },
    click: function () { sfxTone(680, 0.05, 0.14, 'square'); }
  };
  function engineUpdate() {
    if (!AC || !eng) return;
    try {
      var on = phase === 'playing' && player && player.alive;
      var t = on ? player.throttle : 0;
      var target = on ? 0.09 + t * 0.11 : 0;
      eng.gain.value += (target - eng.gain.value) * 0.08;
      var fr = 46 + t * 120 + (on ? clamp(player.vel.length() / 9, 0, 26) : 0);
      eng.o1.frequency.value = fr;
      eng.o2.frequency.value = fr * 1.031;
      eng.f.frequency.value = 240 + t * 720;
    } catch (e) { /* audio is best-effort */ }
  }
  // unlock audio on the first user gesture (browser autoplay policy)
  ['pointerdown', 'keydown', 'touchstart'].forEach(function (evt) {
    window.addEventListener(evt, function () { audioInit(); }, { passive: true });
  });
  document.addEventListener('visibilitychange', function () {
    if (!AC) return;
    try { if (document.hidden) AC.suspend(); else AC.resume(); } catch (e) {}
  });
  document.addEventListener('click', function (ev) {
    if (ev.target && ev.target.classList && ev.target.classList.contains('wpa-btn')) sfx.click();
  });

  /* BGM — ambient pads keyed to biome (fully procedural) */
  var bgm = { g: null, filt: null, oscs: [], root: 0 };
  var BGM_ROOT = { sea: 82.4, mountain: 73.4, city: 65.4, storm: 61.7, night: 55.0 };
  var BGM_MULT = [1, 1.5, 2, 2.9966]; // root, 5th, octave, 7th
  function bgmEnsure() {
    if (!AC || bgm.g) return;
    try {
      bgm.g = AC.createGain(); bgm.g.gain.value = 0;
      bgm.filt = AC.createBiquadFilter(); bgm.filt.type = 'lowpass';
      bgm.filt.frequency.value = 520; bgm.filt.Q.value = 1.1;
      for (var i = 0; i < BGM_MULT.length; i++) {
        var o = AC.createOscillator();
        o.type = i % 2 ? 'sine' : 'triangle';
        o.frequency.value = 82.4 * BGM_MULT[i];
        o.detune.value = (i - 1.5) * 7;
        o.connect(bgm.filt);
        o.start();
        bgm.oscs.push(o);
      }
      bgm.filt.connect(bgm.g); bgm.g.connect(master);
      var lfo = AC.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 0.05;
      var lg = AC.createGain(); lg.gain.value = 240;
      lfo.connect(lg); lg.connect(bgm.filt.frequency); lfo.start();
      bgm.root = 82.4;
    } catch (e) { bgm.g = null; }
  }
  function bgmUpdate() {
    if (!AC || !bgm.g) return;
    try {
      var want = (phase === 'playing') && !document.hidden && !muted;
      var t = want ? 0.055 : 0;
      bgm.g.gain.value += (t - bgm.g.gain.value) * 0.015;
      var r = BGM_ROOT[biome.key] || 82.4;
      if (Math.abs(r - bgm.root) > 0.5) {
        bgm.root = r;
        for (var i = 0; i < bgm.oscs.length; i++) {
          bgm.oscs[i].frequency.setTargetAtTime(r * BGM_MULT[i], AC.currentTime, 2.0);
        }
      }
    } catch (e) { /* audio is best-effort */ }
  }

  /* 4. AIRCRAFT CATALOG — 16 real fighter jets (researched list) */
  var JETS = [
    { key: 'f14',  name: 'F-14 Tomcat',      nation: 'US', hp: 120, speed: 158, turn: 0.92, agility: 0.95,
      m: { len: 19, span: 19, wing: 'sweep',  tails: 'twin', canard: false, eng: 2, c1: '#8f9aa8', c2: '#5d6672', nat: '#e8eef4' } },
    { key: 'f15',  name: 'F-15 Eagle',       nation: 'US', hp: 115, speed: 165, turn: 0.98, agility: 1.0,
      m: { len: 19, span: 13, wing: 'sweep',  tails: 'twin', canard: false, eng: 2, c1: '#9aa4ad', c2: '#666f78', nat: '#dfe7ee' } },
    { key: 'f16',  name: 'F-16 Falcon',      nation: 'US', hp: 90,  speed: 158, turn: 1.14, agility: 1.15,
      m: { len: 15, span: 10, wing: 'sweep',  tails: 'single', canard: false, eng: 1, c1: '#a9b2ba', c2: '#6d757d', nat: '#ffd24a' } },
    { key: 'fa18', name: 'F/A-18 Super Hornet', nation: 'US', hp: 100, speed: 152, turn: 1.1, agility: 1.1,
      m: { len: 18, span: 13, wing: 'sweep',  tails: 'twinCant', canard: false, eng: 2, c1: '#8e99a5', c2: '#5a646f', nat: '#e6edf3' } },
    { key: 'f22',  name: 'F-22 Raptor',      nation: 'US', hp: 110, speed: 170, turn: 1.12, agility: 1.18,
      m: { len: 19, span: 13, wing: 'diamond', tails: 'twinCant', canard: false, eng: 2, c1: '#6d747c', c2: '#464c53', nat: '#aab4bd' } },
    { key: 'f35',  name: 'F-35 Lightning II', nation: 'US', hp: 105, speed: 150, turn: 1.06, agility: 1.05,
      m: { len: 16, span: 11, wing: 'diamond', tails: 'twinCant', canard: false, eng: 1, c1: '#575e66', c2: '#3a4046', nat: '#99a3ad' } },
    { key: 'a10',  name: 'A-10 Thunderbolt', nation: 'US', hp: 150, speed: 118, turn: 0.9,  agility: 0.85,
      m: { len: 16, span: 17, wing: 'straight', tails: 'twin', canard: false, eng: 2, c1: '#7d846f', c2: '#4e5347', nat: '#c8cfb8', gun: true } },
    { key: 'mig29', name: 'MiG-29 Fulcrum', nation: 'RU', hp: 95,  speed: 155, turn: 1.1,  agility: 1.1,
      m: { len: 17, span: 11, wing: 'sweep',  tails: 'twin', canard: false, eng: 2, c1: '#7f8fa3', c2: '#4d5a6b', nat: '#cfe0f0' } },
    { key: 'su27',  name: 'Su-27 Flanker',   nation: 'RU', hp: 115, speed: 160, turn: 1.05, agility: 1.05,
      m: { len: 21, span: 15, wing: 'sweep',  tails: 'twin', canard: false, eng: 2, c1: '#6f93b8', c2: '#3f5f80', nat: '#b9d4ea' } },
    { key: 'su35',  name: 'Su-35 Flanker-E', nation: 'RU', hp: 120, speed: 168, turn: 1.12, agility: 1.16,
      m: { len: 22, span: 15, wing: 'sweep',  tails: 'twin', canard: false, eng: 2, c1: '#7fa3c6', c2: '#486a8c', nat: '#d3e5f5' } },
    { key: 'su57',  name: 'Su-57 Felon',     nation: 'RU', hp: 110, speed: 168, turn: 1.1,  agility: 1.14,
      m: { len: 20, span: 14, wing: 'diamond', tails: 'twinCant', canard: true, eng: 2, c1: '#5d666f', c2: '#394047', nat: '#98a2ab' } },
    { key: 'typhoon', name: 'Eurofighter Typhoon', nation: 'EU', hp: 100, speed: 162, turn: 1.14, agility: 1.16,
      m: { len: 16, span: 11, wing: 'delta', tails: 'single', canard: true, eng: 2, c1: '#99a3ab', c2: '#616a72', nat: '#dfe7ed' } },
    { key: 'rafale', name: 'Dassault Rafale', nation: 'EU', hp: 100, speed: 160, turn: 1.13, agility: 1.15,
      m: { len: 15, span: 11, wing: 'delta', tails: 'single', canard: true, eng: 2, c1: '#8794a1', c2: '#535f6b', nat: '#cdd8e2' } },
    { key: 'gripen', name: 'Saab JAS 39 Gripen', nation: 'EU', hp: 85, speed: 150, turn: 1.16, agility: 1.18,
      m: { len: 14, span: 9,  wing: 'delta', tails: 'single', canard: true, eng: 1, c1: '#93a0ad', c2: '#5c6773', nat: '#e9f0f6' } },
    { key: 'mirage', name: 'Mirage 2000',    nation: 'EU', hp: 88,  speed: 156, turn: 1.12, agility: 1.12,
      m: { len: 15, span: 9,  wing: 'delta', tails: 'single', canard: false, eng: 1, c1: '#7e8da0', c2: '#4d5a6a', nat: '#c6d3e0' } },
    { key: 'j20',   name: 'J-20 Mighty Dragon', nation: 'CN', hp: 108, speed: 166, turn: 1.05, agility: 1.08,
      m: { len: 21, span: 13, wing: 'delta', tails: 'twinCant', canard: true, eng: 2, c1: '#4f565e', c2: '#33383e', nat: '#8f99a3' } }
  ];
  var JET_BY_KEY = {};
  JETS.forEach(function (j) { JET_BY_KEY[j.key] = j; });

  /* 5. LOW-POLY JET BUILDER */
  var sharedBox = new THREE.BoxGeometry(1, 1, 1);
  var sharedWedge = (function () {
    // nose wedge: box tapered to front via custom geometry
    var g = new THREE.BufferGeometry();
    var v = [
      -0.5, -0.5, 0.5,   0.5, -0.5, 0.5,   0.5, 0.5, 0.5,  -0.5, 0.5, 0.5,
      -0.16, -0.3, -0.5, 0.16, -0.3, -0.5, 0.16, 0.3, -0.5, -0.16, 0.3, -0.5
    ];
    var idx = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0];
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  })();
  var matCache = {};
  function mat(color) {
    if (!matCache[color]) matCache[color] = new THREE.MeshStandardMaterial({ color: color, roughness: 0.62, metalness: 0.32, flatShading: true });
    return matCache[color];
  }
  function matEmissive(color, emissive) {
    var k = color + '|' + emissive;
    if (!matCache[k]) matCache[k] = new THREE.MeshStandardMaterial({ color: color, roughness: 0.5, metalness: 0.3, emissive: emissive, emissiveIntensity: 0.85, flatShading: true });
    return matCache[k];
  }
  function box(w, h, d, material, x, y, z) {
    var m = new THREE.Mesh(sharedBox, material);
    m.scale.set(w, h, d); m.position.set(x || 0, y || 0, z || 0);
    return m;
  }
  function wedge(w, h, d, material, x, y, z) {
    var m = new THREE.Mesh(sharedWedge, material);
    m.scale.set(w, h, d); m.position.set(x || 0, y || 0, z || 0);
    return m;
  }

  /* Build one jet; forward = -Z. Returns Group with userData.flame. */
  /* Open-source CC0 fighter jet models — embedded by postbuild from jet-models.js
   * (see models/ATTRIBUTION.md: CC0 ysflight pack via OpenGameArt/open-skies). */
  var MODEL_BY_KEY = {
    f14: 'tomcat', f15: 'tomcat', fa18: 'tomcat', f22: 'tomcat', f35: 'tomcat',
    a10: 'tomcat', mig29: 'tomcat', su27: 'tomcat', su35: 'tomcat', su57: 'tomcat',
    f16: 'sabre',
    typhoon: 'typhoon', rafale: 'typhoon', gripen: 'typhoon', mirage: 'typhoon', j20: 'typhoon'
  };
  function b64ToU8(b64) {
    var bin = atob(b64), u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  function b64ToF32(b64) { var u = b64ToU8(b64); return new Float32Array(u.buffer, 0, u.byteLength >> 2); }

  // ---- EXTRA MODELS (iaf-reborn GLB, runtime-fetched; see models/ATTRIBUTION.md) ----
  function prF(v) { return typeof v === 'string' ? b64ToF32(v) : v; }
  function prU(v) { return typeof v === 'string' ? b64ToU8(v) : v; }
  function parseGLB(buf) {
    try {
      var dv = new DataView(buf);
      if (dv.getUint32(0, true) !== 0x46546c67) return null;
      var jsonLen = dv.getUint32(12, true);
      var json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
      var bin = null;
      var hdrs = [20 + ((jsonLen + 3) & ~3), 20 + jsonLen];
      for (var hi = 0; hi < hdrs.length && !bin; hi++) {
        var hh = hdrs[hi];
        if (hh + 8 <= buf.byteLength && dv.getUint32(hh + 4, true) === 0x004e4942) {
          bin = new Uint8Array(buf, hh + 8, Math.min(dv.getUint32(hh, true), buf.byteLength - hh - 8));
        }
      }
      if (!bin) return null;
      var accs = json.accessors || [];
      function rdAcc(i) {
        var a = accs[i]; if (!a) return null;
        var nv = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type] || 1;
        var cs = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[a.componentType] || 4;
        var va = (json.bufferViews || [])[a.bufferView || 0] || {};
        var abs = bin.byteOffset + (va.byteOffset || 0) + (a.byteOffset || 0);
        var stride = va.byteStride || (nv * cs);
        var n = a.count, ct = a.componentType, c, e;
        if (ct === 5126) {
          var f = new Float32Array(n * nv);
          if (stride === nv * 4 && abs % 4 === 0) f.set(new Float32Array(buf, abs, n * nv));
          else { var dw = new DataView(buf); for (e = 0; e < n; e++) for (c = 0; c < nv; c++) f[e * nv + c] = dw.getFloat32(abs + e * stride + c * 4, true); }
          return f;
        }
        if (ct === 5123 || ct === 5125 || ct === 5121) {
          var um = ct === 5125 ? 4 : ct === 5123 ? 2 : 1;
          if (stride === nv * um && abs % um === 0) {
            if (ct === 5125) return new Uint32Array(buf, abs, n * nv);
            if (ct === 5123) return new Uint16Array(buf, abs, n * nv);
            return new Uint8Array(buf, abs, n * nv);
          }
          var u = new (ct === 5125 ? Uint32Array : ct === 5123 ? Uint16Array : Uint8Array)(n * nv);
          var dw2 = new DataView(buf);
          for (e = 0; e < n; e++) for (c = 0; c < nv; c++) {
            u[e * nv + c] = um === 4 ? dw2.getUint32(abs + e * stride + c * 4, true)
              : um === 2 ? dw2.getUint16(abs + e * stride + c * 2, true)
              : dw2.getUint8(abs + e * stride + c);
          }
          return u;
        }
        return null;
      }
      var meshes = (json.meshes || []).map(function (mm) {
        return (mm.primitives || []).map(function (pp) {
          var pr = {};
          if (pp.attributes && pp.attributes.POSITION != null) pr.pos = rdAcc(pp.attributes.POSITION);
          if (pp.attributes && pp.attributes.NORMAL != null) pr.norm = rdAcc(pp.attributes.NORMAL);
          if (pp.attributes && pp.attributes.TEXCOORD_0 != null) pr.uv = rdAcc(pp.attributes.TEXCOORD_0);
          if (pp.indices != null) { pr.idx = rdAcc(pp.indices); pr.idxType = (accs[pp.indices] || {}).componentType; }
          pr.mat = pp.material || 0;
          return pr;
        });
      });
      var materials = (json.materials || []).map(function (mtr) {
        var pb = mtr.pbrMetallicRoughness || {};
        var cf = pb.baseColorFactor || [1, 1, 1, 1];
        return {
          color: [cf[0], cf[1], cf[2], cf[3]],
          metal: pb.metallicFactor != null ? pb.metallicFactor : 1,
          rough: pb.roughnessFactor != null ? pb.roughnessFactor : 1
        };
      });
      if (!materials.length) materials = [{ color: [1, 1, 1, 1], metal: 0.1, rough: 0.7 }];
      var nodes = (json.nodes || []).map(function (nn) {
        var r = {};
        if (nn.matrix && !nn.translation) {
          var m4 = new THREE.Matrix4().fromArray(nn.matrix);
          var p0 = new THREE.Vector3(), q0 = new THREE.Quaternion(), sc0 = new THREE.Vector3();
          m4.decompose(p0, q0, sc0);
          r.t = p0.toArray(); r.r = q0.toArray(); r.s = sc0.toArray();
        }
        if (nn.translation) r.t = nn.translation;
        if (nn.rotation) r.r = nn.rotation;
        if (nn.scale) r.s = nn.scale;
        if (nn.mesh != null) r.mesh = nn.mesh;
        if (nn.children) r.children = nn.children;
        return r;
      });
      if (!nodes.length) return null;
      var scene0 = (json.scene != null ? (json.scenes || [])[json.scene] : null) || (json.scenes || [])[0] || null;
      var roots = scene0 && scene0.nodes ? scene0.nodes : [0];
      var rootIdx = 0;
      if (roots.length > 1) { nodes.push({ children: roots.slice() }); rootIdx = nodes.length - 1; }
      else rootIdx = roots[0] || 0;
      return { nodes: nodes, root: rootIdx, meshes: meshes, materials: materials };
    } catch (e) { window.__WPA_GLB_ERR = String(e && e.stack || e); return null; }
  }
  function buildModelScene(F) {
    var mats = (F.materials && F.materials.length ? F.materials : [{ color: [1, 1, 1, 1], metal: 0, rough: 0.5 }]).map(function (mm) {
      var mt = new THREE.MeshStandardMaterial({
        color: new THREE.Color(mm.color[0], mm.color[1], mm.color[2]),
        metalness: mm.metal * 0.8, roughness: Math.max(0.25, mm.rough * 0.75),
        envMapIntensity: 1.2
      });
      if (mm.color[3] < 0.999) { mt.transparent = true; mt.opacity = mm.color[3]; }
      return mt;
    });
    function buildNode(nd) {
      var obj = new THREE.Object3D();
      if (nd.t) obj.position.set(nd.t[0], nd.t[1], nd.t[2]);
      if (nd.r) obj.quaternion.set(nd.r[0], nd.r[1], nd.r[2], nd.r[3]);
      if (nd.s) obj.scale.set(nd.s[0], nd.s[1], nd.s[2]);
      if (nd.mesh != null && F.meshes[nd.mesh]) {
        F.meshes[nd.mesh].forEach(function (pr) {
          if (!pr.pos) return;
          var geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(prF(pr.pos), 3));
          if (pr.norm) geo.setAttribute('normal', new THREE.BufferAttribute(prF(pr.norm), 3));
          if (pr.uv) geo.setAttribute('uv', new THREE.BufferAttribute(prF(pr.uv), 2));
          if (pr.idx) {
            var ib = prU(pr.idx);
            geo.setIndex(new THREE.BufferAttribute(
              pr.idxType === 5125 ? new Uint32Array(ib.buffer, ib.byteOffset, ib.byteLength >> 2)
                                  : new Uint16Array(ib.buffer, ib.byteOffset, ib.byteLength >> 1), 1));
          } else if (!pr.norm) geo.computeVertexNormals();
          var mesh = new THREE.Mesh(geo, mats[pr.mat] || mats[0]);
          mesh.castShadow = true; mesh.receiveShadow = true;
          obj.add(mesh);
        });
      }
      if (nd.children) nd.children.forEach(function (ci) { obj.add(buildNode(F.nodes[ci])); });
      return obj;
    }
    return buildNode(F.nodes[F.root]);
  }
  var extraModels = {};
  var extraPropsDone = false;
  var EXTRA_FILES = [
    ['air_f16', 'models/extra/f16i.glb'],
    ['air_mig29', 'models/extra/mig29.glb'],
    ['msl_aam', 'models/extra/aim120.glb'],
    ['msl_enemy', 'models/extra/aa11.glb'],
    ['msl_sead', 'models/extra/agm88.glb']
  ];
  var EXTRA_FILES_HI = [
    ['site_aaa', 'models/extra/zsu23_4.glb'],
    ['site_sam', 'models/extra/tor_m1.glb'],
    ['prop_truck', 'models/extra/ural4320.glb'],
    ['prop_shelter', 'models/extra/hardened_shelter.glb']
  ];
  function buildExtraTemplate(S, id) {
    var model = buildModelScene(S);
    var bb = new THREE.Box3().setFromObject(model);
    var ctr = bb.getCenter(new THREE.Vector3());
    var sz = bb.getSize(new THREE.Vector3());
    var wrap = new THREE.Group();
    if (id.indexOf('air_') === 0) {
      var m = JET_BY_KEY[id.slice(4)];
      model.position.set(-ctr.x, -ctr.y, -ctr.z);
      wrap.scale.setScalar((m && m.len ? m.len : 14) / Math.max(sz.z, 0.001));
    } else if (id.indexOf('msl_') === 0) {
      model.position.set(-ctr.x, -ctr.y, -ctr.z);
    } else {
      model.position.set(-ctr.x, -bb.min.y, -ctr.z); // sit on ground
    }
    wrap.add(model);
    return wrap;
  }
  function loadExtraModels() {
    if (LOW_END && location.search.indexOf('extras=1') < 0) return;
    var all = EXTRA_FILES.concat(EXTRA_FILES_HI);
    all.forEach(function (ef) {
      fetch(ef[1]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); }).then(function (buf) {
        var S = parseGLB(buf);
        if (!S) throw new Error('parseGLB: ' + (window.__WPA_GLB_ERR || '?'));
        var tpl = buildExtraTemplate(S, ef[0]);
        if (!tpl) throw new Error('template null');
        extraModels[ef[0]] = tpl;
        if (ef[0].indexOf('prop_') === 0) placeExtraProps();
      }).catch(function (e) {
        (window.__WPA_EXTRA_ERR = window.__WPA_EXTRA_ERR || []).push(ef[0] + ': ' + (e && e.message || e));
      });
    });
  }
  function placeExtraProps() {
    if (extraPropsDone || !extraModels.prop_truck || !extraModels.prop_shelter) return;
    extraPropsDone = true;
    var bk = biome && biome.key, spots = [];
    if (bk === 'sea' || bk === 'night') {
      spots = [['prop_shelter', 300, 812, 0.6], ['prop_truck', 258, 772, -1.2], ['prop_truck', -520, -668, 2.1], ['prop_shelter', -470, -740, 1.9]];
    } else if (bk === 'city') {
      spots = [['prop_truck', 130, -95, 1.57], ['prop_shelter', -165, 150, 0.3], ['prop_truck', -265, -45, 0.2], ['prop_shelter', 240, 190, -0.8]];
    } else if (bk === 'mountain') {
      spots = [['prop_truck', 235, 185, 0.7], ['prop_shelter', -195, 145, 2.4]];
    }
    spots.forEach(function (sp) {
      var tpl = extraModels[sp[0]];
      if (!tpl) return;
      var gy = groundHeight(sp[1], sp[2]);
      if (gy < 1.5) return; // not on land
      var c = tpl.clone();
      c.position.set(sp[1], gy, sp[2]);
      c.rotation.y = sp[3] || 0;
      c.traverse(function (n) { if (n.isMesh) n.castShadow = true; });
      c.userData.extraProp = sp[0];
      worldGroup.add(c);
    });
  }
  function buildModelJet(m, jetKey) {
    var xAir = extraModels['air_' + (jetKey || m.key)];
    if (xAir) {
      try {
        var pv = new THREE.Group();
        var hd = new THREE.Group();
        hd.add(xAir.clone());
        pv.add(hd);
        var exZ = m.len * 0.5;
        var fl = new THREE.Group();
        var fm = new THREE.MeshStandardMaterial({ color: '#ffb347', emissive: '#ff7b1c', emissiveIntensity: 2.2, transparent: true, opacity: 0.9, roughness: 1 });
        var f1 = new THREE.Mesh(new THREE.ConeGeometry(0.42, 2.6, 7), fm);
        f1.rotation.x = -Math.PI / 2; f1.position.z = exZ + 1.5;
        fl.add(f1);
        if (m.eng === 2) {
          var f2 = f1.clone(); f2.position.x = -0.75;
          var f3 = f1.clone(); f3.position.x = 0.75;
          fl.add(f2); fl.add(f3);
          f1.position.x = 0;
        }
        fl.visible = false;
        pv.add(fl);
        pv.userData.flame = fl;
        return pv;
      } catch (e) { window.__WPA_LAST_MODEL_ERR = String(e && e.stack || e); }
    }
    var D = window.__WPA_JET_MODELS;
    var fam = MODEL_BY_KEY[jetKey || m.key] || null;
    var F = D && fam ? D[fam] : null;
    if (!F) return null;
    try {
      var model = buildModelScene(F);
      var bbox = new THREE.Box3().setFromObject(model);
      var ctr = bbox.getCenter(new THREE.Vector3());
      var sz = bbox.getSize(new THREE.Vector3());
      var scale = m.len / Math.max(sz.z, 0.001);
      var holder = new THREE.Group();
      model.position.sub(ctr);
      holder.add(model);
      holder.scale.setScalar(scale);
      var pivot = new THREE.Group();
      pivot.add(holder);
      // nose fix on holder, NOT pivot: game overwrites pivot.rotation every frame (updateFlight sync)
      holder.rotation.y = Math.PI; // glTF nose +Z → game forward -Z
      // afterburner flame — same contract as the procedural jet (userData.flame)
      var exZ = m.len * 0.5;
      var flame = new THREE.Group();
      var fm = new THREE.MeshStandardMaterial({ color: '#ffb347', emissive: '#ff7b1c', emissiveIntensity: 2.2, transparent: true, opacity: 0.9, roughness: 1 });
      var f1 = new THREE.Mesh(new THREE.ConeGeometry(0.42, 2.6, 7), fm);
      f1.rotation.x = -Math.PI / 2; f1.position.z = exZ + 1.5;
      flame.add(f1);
      if (m.eng === 2) {
        var f2 = f1.clone(); f2.position.x = -0.75;
        var f3 = f1.clone(); f3.position.x = 0.75;
        flame.add(f2); flame.add(f3);
        f1.position.x = 0;
      }
      flame.visible = false;
      pivot.add(flame);
      pivot.userData.flame = flame;
      return pivot;
    } catch (e) {
      window.__WPA_LAST_MODEL_ERR = String(e && e.stack || e);
      return null; // fall back to procedural build
    }
  }

  window.__WPA_DEBUG = {
    die: function () { onPlayerDeath('debug'); },
    hurt: function () { if (player) damageCraft(player, 999, 'debug'); },
    win: function () { winRun(); },
    phase: function () { return phase; },
    fam: function (key) { return MODEL_BY_KEY[key] || '-'; },
    extra: function () { return Object.keys(extraModels).join(',') || '-'; },
    extraErr: function () { return (window.__WPA_EXTRA_ERR || []).join(' | ') || '-'; },
    siteFace: function () {
      if (!player) return '-';
      return sites.map(function (st) {
        var th = st.node.rotation.y;
        var fx = -Math.sin(th), fz = -Math.cos(th);
        var dx = player.pos.x - st.pos.x, dz = player.pos.z - st.pos.z;
        var L = Math.hypot(dx, dz) || 1;
        return st.type + ':' + ((fx * dx + fz * dz) / L).toFixed(2);
      }).join(' ') || '-';
    },
    enemyPos: function () { return enemies.map(function (e) { return Math.round(e.pos.x) + ',' + Math.round(e.pos.y) + ',' + Math.round(e.pos.z); }).join(' ') || '-'; },
    nextWave: function () { if (phase === 'playing') { if (wave >= R.waveCount) return 'last'; wave++; startWave(); return 'wave ' + wave; } return 'phase=' + phase; },
    state: function () {
      var g = player ? groundHeight(player.pos.x, player.pos.z) : null;
      var inB = 0;
      if (player) for (var i = 0; i < buildings.length; i++) {
        var b = buildings[i];
        if (Math.abs(player.pos.x - b.x) < b.w && Math.abs(player.pos.z - b.z) < b.d && player.pos.y < b.h) inB++;
      }
      var water = sites.filter(function (st) { return groundHeight(st.pos.x, st.pos.z) < -0.5; }).length;
      return JSON.stringify({
        wave: wave, biome: biome.key, hp: player ? Math.round(player.hp) : null,
        y: player ? Math.round(player.pos.y) : null, ground: g !== null ? Math.round(g) : null,
        insideBuilding: inB, sitesOnWater: water, sites: sites.length,
        thr: player ? player.throttle.toFixed(2) : null,
        lock: player && player.lockTarget ? (player.lockTarget.jet ? player.lockTarget.jet.key : 'site') : null
      });
    },
    tp: function (x, y, z, yaw) { if (player) { player.pos.set(x, y, z); if (yaw != null) { player.yaw = yaw; player.pitch = 0.05; player.roll = 0; } } },
    sitePos: function () { return sites.map(function (st) { return Math.round(st.pos.x) + ',' + Math.round(st.pos.z); }).join(' ') || '-'; },
    props: function () { var n = []; worldGroup.traverse(function (o) { if (o.userData && o.userData.extraProp) n.push(o.userData.extraProp); }); return n.join(',') || '-'; },
    siteMeshes: function () {
      return sites.map(function (st) {
        var n = 0; st.node.traverse(function (o) { if (o.isMesh) n++; });
        return st.type + ':' + n;
      }).join(' ') || '-';
    },
    model: function (key) {
      var j = JET_BY_KEY[key];
      try {
        var D = window.__WPA_JET_MODELS;
        var g = buildModelJet(j.m, key);
        if (!g) return 'NULL fam=' + (window.__WPA_DEBUG.fam(key)) + ' D=' + (!!D) + ' err=' + (window.__WPA_LAST_MODEL_ERR || '-');
        var meshes = 0; g.traverse(function (n) { if (n.isMesh) meshes++; });
        var bb = new THREE.Box3().setFromObject(g);
        var sz = bb.getSize(new THREE.Vector3());
        return 'OK meshes=' + meshes + ' size=' + sz.x.toFixed(1) + 'x' + sz.y.toFixed(1) + 'x' + sz.z.toFixed(1);
      } catch (e) { return 'THROW: ' + (e && e.message || e); }
    }
  };
  function buildJet(m, jetKey) {
    var viaModel = buildModelJet(m, jetKey);
    if (viaModel) return viaModel;
    var g = new THREE.Group();
    var body = mat(m.c1), dark = mat(m.c2), nat = mat(m.nat);
    var L = m.len, S = m.span;
    // fuselage: nose wedge + mid + tail taper
    var nose = wedge(1.5, 1.4, L * 0.3, body, 0, 0, -L * 0.35);
    g.add(nose);
    var mid = box(1.7, 1.5, L * 0.45, body, 0, 0, 0);
    g.add(mid);
    var tail = wedge(1.5, 1.3, L * 0.25, body, 0, 0, L * 0.35);
    tail.rotation.y = Math.PI;
    g.add(tail);
    // cockpit canopy
    var canopy = box(1.0, 0.55, L * 0.16, matEmissive('#25405e', '#0d1c30'), 0, 0.85, -L * 0.14);
    g.add(canopy);
    // wings
    var wingY = -0.15, wingZ = 0.05 * L;
    var wingThick = 0.22;
    if (m.wing === 'delta' || m.wing === 'diamond') {
      var wl = box(S * 0.5, wingThick, S * 0.44, body, -S * 0.25, wingY, wingZ + S * 0.06);
      wl.rotation.y = -0.62; g.add(wl);
      var wr = box(S * 0.5, wingThick, S * 0.44, body, S * 0.25, wingY, wingZ + S * 0.06);
      wr.rotation.y = 0.62; g.add(wr);
      if (m.wing === 'diamond') {
        var wl2 = box(S * 0.34, wingThick, S * 0.3, dark, -S * 0.34, wingY, wingZ + S * 0.2);
        wl2.rotation.y = -0.35; g.add(wl2);
        var wr2 = box(S * 0.34, wingThick, S * 0.3, dark, S * 0.34, wingY, wingZ + S * 0.2);
        wr2.rotation.y = 0.35; g.add(wr2);
      }
    } else if (m.wing === 'straight') {
      g.add(box(S, wingThick, S * 0.3, body, 0, wingY, wingZ + 1));
      g.add(box(S * 0.34, wingThick, S * 0.26, dark, -S * 0.36, wingY, wingZ + S * 0.24));
      g.add(box(S * 0.34, wingThick, S * 0.26, dark, S * 0.36, wingY, wingZ + S * 0.24));
    } else { // sweep
      var sw = box(S, wingThick, S * 0.42, body, 0, wingY, wingZ + S * 0.1);
      sw.rotation.y = 0.0; g.add(sw);
      var sl = box(S * 0.5, wingThick, S * 0.36, dark, -S * 0.26, wingY, wingZ + S * 0.26);
      sl.rotation.y = -0.5; g.add(sl);
      var sr = box(S * 0.5, wingThick, S * 0.36, dark, S * 0.26, wingY, wingZ + S * 0.26);
      sr.rotation.y = 0.5; g.add(sr);
      if (m.gun) { // A-10 nose cannon hint
        g.add(box(0.5, 0.5, 2.4, dark, -0.5, -0.5, -L * 0.5));
      }
    }
    // canards
    if (m.canard) {
      var cl = box(S * 0.3, 0.16, S * 0.16, dark, -S * 0.17, 0.25, -L * 0.24);
      cl.rotation.y = -0.5; g.add(cl);
      var cr = box(S * 0.3, 0.16, S * 0.16, dark, S * 0.17, 0.25, -L * 0.24);
      cr.rotation.y = 0.5; g.add(cr);
    }
    // tails
    var tailZ = L * 0.4;
    if (m.tails === 'twin' || m.tails === 'twinCant') {
      var cant = m.tails === 'twinCant' ? 0.34 : 0.06;
      var tl = box(0.18, 2.2, 2.6, dark, -1.1, 1.1, tailZ);
      tl.rotation.z = cant; g.add(tl);
      var tr = box(0.18, 2.2, 2.6, dark, 1.1, 1.1, tailZ);
      tr.rotation.z = -cant; g.add(tr);
      // horizontal stabs
      g.add(box(3.6, 0.16, 1.5, dark, -2.4, 0, tailZ + 0.4));
      g.add(box(3.6, 0.16, 1.5, dark, 2.4, 0, tailZ + 0.4));
    } else {
      g.add(box(0.2, 2.6, 2.8, dark, 0, 1.3, tailZ));
      g.add(box(4.6, 0.16, 1.6, dark, 0, 0, tailZ + 0.4));
    }
    // intakes
    if (m.eng === 2) {
      g.add(box(0.9, 0.9, 3.4, dark, -1.35, -0.35, -L * 0.05));
      g.add(box(0.9, 0.9, 3.4, dark, 1.35, -0.35, -L * 0.05));
    } else {
      g.add(box(1.1, 0.8, 3.0, dark, 0, -0.7, -L * 0.05));
    }
    // engine exhaust + flame
    var exZ = L * 0.5;
    if (m.eng === 2) {
      g.add(box(0.8, 0.8, 0.7, mat('#2b2f33'), -0.75, 0, exZ));
      g.add(box(0.8, 0.8, 0.7, mat('#2b2f33'), 0.75, 0, exZ));
    } else {
      g.add(box(1.0, 0.9, 0.7, mat('#2b2f33'), 0, 0, exZ));
    }
    var flame = new THREE.Group();
    var fm = new THREE.MeshStandardMaterial({ color: '#ffb347', emissive: '#ff7b1c', emissiveIntensity: 2.2, transparent: true, opacity: 0.9, roughness: 1 });
    var f1 = new THREE.Mesh(new THREE.ConeGeometry(0.42, 2.6, 7), fm);
    f1.rotation.x = -Math.PI / 2; f1.position.z = exZ + 1.5;
    flame.add(f1);
    if (m.eng === 2) {
      var f2 = f1.clone(); f2.position.x = -0.75;
      var f3 = f1.clone(); f3.position.x = 0.75;
      flame.add(f2); flame.add(f3);
      f1.position.x = 0;
    }
    flame.visible = false;
    g.add(flame);
    g.userData.flame = flame;
    // national accent stripe
    var stripe = box(1.75, 0.2, L * 0.3, nat, 0, 0.55, L * 0.06);
    g.add(stripe);
    return g;
  }

  /* Slot preview models (host contract) */
  var FACTORIES = {
    jet: function () { return buildJet(JET_BY_KEY.f16.m, 'f16'); },
    fighter: function () { return buildJet(JET_BY_KEY.mig29.m, 'mig29'); },
    gunship: function () { return buildJet(JET_BY_KEY.a10.m, 'a10'); },
    bomber: function () { return buildJet(JET_BY_KEY.su35.m, 'su35'); },
    fortress: function () { return buildJet(JET_BY_KEY.f14.m, 'f14'); },
    pickup: function () {
      var g = new THREE.Group();
      g.add(box(2.4, 2.4, 2.4, mat('#6f7681'), 0, 0, 0));
      g.add(box(2.5, 0.5, 2.5, mat('#ffc463'), 0, 0.4, 0));
      return g;
    },
    shield: function () {
      var g = new THREE.Group();
      g.add(box(2.2, 2.2, 2.2, mat('#3f7fd0'), 0, 0, 0));
      g.add(box(2.3, 0.4, 2.3, mat('#bfe3f2'), 0, 0.3, 0));
      return g;
    },
    carrier: function () { return buildCarrier().node; }
  };

  /* 6. WORLD / BIOMES */
  var worldGroup = new THREE.Group();
  scene.add(worldGroup);
  var skyUniforms = {
    top: { value: new THREE.Color(R.palette.skyTopDay) },
    bottom: { value: new THREE.Color(R.palette.skyBottomDay) }
  };
  var sky = new THREE.Mesh(
    new THREE.SphereGeometry(3800, 20, 12),
    new THREE.ShaderMaterial({
      uniforms: skyUniforms, side: THREE.BackSide, depthWrite: false, fog: false,
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying vec3 vP; void main(){ float h = normalize(vP).y * 0.5 + 0.5; gl_FragColor = vec4(mix(bottom, top, pow(h, 0.75)), 1.0); }'
    })
  );
  scene.add(sky);
  // visible sun/moon disc (atmosphere cue)
  var SUN_DIR = new V3(320, 520, 180).normalize();
  var sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeCloudTexture(), color: '#fff6cf', transparent: true,
    opacity: 0.95, depthWrite: false, fog: false
  }));
  sunSprite.scale.setScalar(260);
  scene.add(sunSprite);
  // procedural IBL (PMREM sky + sun ball) → realistic PBR reflections on jets & water
  if (!LOW_END) {
    try {
      var pmremGen = new THREE.PMREMGenerator(renderer);
      var envScene2 = new THREE.Scene();
      var envMat2 = new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false,
        uniforms: {
          uTop: { value: new THREE.Color('#4f8fd4') },
          uMid: { value: new THREE.Color('#dcebf7') },
          uBot: { value: new THREE.Color('#3f4a3c') }
        },
        vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: 'uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uBot; varying vec3 vP; void main(){ float h = normalize(vP).y; vec3 c = h > 0.0 ? mix(uMid, uTop, pow(h, 0.55)) : mix(uMid, uBot, pow(-h, 0.45)); gl_FragColor = vec4(c, 1.0); }'
      });
      envScene2.add(new THREE.Mesh(new THREE.SphereGeometry(60, 24, 16), envMat2));
      var sunBall2 = new THREE.Mesh(new THREE.SphereGeometry(3.2, 12, 8),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(16, 15, 13) }));
      sunBall2.position.copy(SUN_DIR).multiplyScalar(45);
      envScene2.add(sunBall2);
      scene.environment = pmremGen.fromScene(envScene2, 0.035).texture;
      pmremGen.dispose();
      envMat2.dispose();
    } catch (e) { scene.environment = null; }
  }

  var hemi = new THREE.HemisphereLight('#cfe4ff', '#3c4a3a', 1.05);
  scene.add(hemi);
  var sun = new THREE.DirectionalLight('#fff2dd', 1.6);
  sun.position.set(320, 520, 180);
  sun.castShadow = !LOW_END;
  var fill = new THREE.DirectionalLight('#bcd2ff', 0.35); // cool fill for depth (key+fill rig)
  fill.position.set(-300, 240, -260);
  scene.add(fill);
  if (sun.shadow) {
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 50; sun.shadow.camera.far = 1600;
    sun.shadow.camera.left = -420; sun.shadow.camera.right = 420;
    sun.shadow.camera.top = 420; sun.shadow.camera.bottom = -420;
    sun.shadow.bias = -0.0012;
  }
  scene.add(sun);
  scene.add(sun.target);

  var BIOMES = [
    { key: 'sea',      name: 'SAMUDRA',     skyT: '#2f7fd0', skyB: '#bfe3f2', fog: '#a8cfe0', water: '#1a6fa8', rain: 0, gust: 0, night: false },
    { key: 'mountain', name: 'PEGUNUNGAN',   skyT: '#3e86c8', skyB: '#d7e9f4', fog: '#b9d2e2', water: '#2f6f9e', rain: 0, gust: 0, night: false },
    { key: 'city',     name: 'PERKOTAAN',    skyT: '#8a6f5a', skyB: '#e8c9a0', fog: '#cbb394', water: '#3c6f8e', rain: 0, gust: 0, night: false },
    { key: 'storm',    name: 'BADAI',        skyT: '#232a38', skyB: '#59647a', fog: '#4a5468', water: '#1c3a52', rain: 1, gust: 1, night: false },
    { key: 'night',    name: 'MALAM LAUT',   skyT: '#0a1226', skyB: '#1d2c50', fog: '#14203a', water: '#0e2a48', rain: 0, gust: 0, night: true }
  ];
  var biome = BIOMES[0];
  var heightAt = function () { return 0; };
  var waterMesh = null, waterBase = null, waterAmp = 0.5;
  var buildings = [];   // {x,z,w,h} city collision
  var rainLines = null, rainPos = null;
  var cloudGroup = new THREE.Group();
  scene.add(cloudGroup);
  var lightningT = 0, lightningFlash = 0;
  var carrierScenery = null;

  function makeCloudTexture() {
    var c = document.createElement('canvas'); c.width = c.height = 128;
    var ctx = c.getContext('2d');
    var grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 62);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.45)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  }
  var cloudTex = makeCloudTexture();

  function clearWorld() {
    while (worldGroup.children.length) {
      var c = worldGroup.children[0];
      worldGroup.remove(c);
      c.traverse(function (n) {
        if (n.geometry && n.geometry !== sharedBox && n.geometry !== sharedWedge) n.geometry.dispose();
      });
    }
    buildings.length = 0;
    waterMesh = null; waterBase = null; rainLines = null; rainPos = null;
    carrierScenery = null;
    while (cloudGroup.children.length) cloudGroup.remove(cloudGroup.children[0]);
  }

  function terrainMesh(size, segs, heightFn, colorFn) {
    var geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);
    var pos = geo.attributes.position;
    var colors = new Float32Array(pos.count * 3);
    var col = new THREE.Color();
    for (var i = 0; i < pos.count; i++) {
      var x = pos.getX(i), z = pos.getZ(i);
      var h = heightFn(x, z);
      pos.setY(i, h);
      colorFn(x, h, z, col);
      colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    var mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0.02, flatShading: true }));
    mesh.receiveShadow = true;
    return mesh;
  }

  function addWater(colorHex, amp, yOff) {
    var geo = new THREE.PlaneGeometry(5200, 5200, 56, 56);
    geo.rotateX(-Math.PI / 2);
    var mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.22, metalness: 0.7, flatShading: true, transparent: true, opacity: 0.94 }));
    mesh.position.y = yOff || 0;
    mesh.receiveShadow = true;
    worldGroup.add(mesh);
    waterMesh = mesh;
    waterBase = Float32Array.from(geo.attributes.position.array);
    waterAmp = amp;
    return mesh;
  }

  function addClouds(count, yMin, yMax, tint) {
    for (var i = 0; i < count; i++) {
      var sm = new THREE.Sprite(new THREE.SpriteMaterial({ map: cloudTex, color: tint || '#ffffff', transparent: true, opacity: rr(0.35, 0.7), depthWrite: false, fog: false }));
      var s = rr(160, 420);
      sm.scale.set(s, s * 0.42, 1);
      sm.position.set(rr(-1800, 1800), rr(yMin, yMax), rr(-1800, 1800));
      sm.userData.drift = rr(1.5, 5);
      cloudGroup.add(sm);
    }
  }

  function buildCarrier() {
    var g = new THREE.Group();
    var hull = box(26, 6, 150, mat('#3d434b'), 0, 2, 0);
    g.add(hull);
    var deck = box(30, 1.4, 156, mat('#4b5158'), 0, 5.6, 0);
    g.add(deck);
    var island = box(7, 9, 20, mat('#596069'), 10, 11, 14);
    g.add(island);
    g.add(box(3, 6, 3, mat('#6a727b'), 10, 18, 10));
    // deck stripes
    for (var i = -3; i <= 3; i++) g.add(box(1.2, 0.2, 14, mat('#dfe7ee'), -6, 6.4, i * 20));
    var node = g;
    return { node: node, group: g };
  }

  function buildBiome(key) {
    clearWorld();
    biome = BIOMES.filter(function (b) { return b.key === key; })[0] || BIOMES[0];
    skyUniforms.top.value.set(biome.skyT);
    skyUniforms.bottom.value.set(biome.skyB);
    scene.fog.color.set(biome.fog);
    hemi.color.set(biome.night ? '#4a5a80' : '#cfe4ff');
    hemi.groundColor.set(biome.night ? '#0c1220' : '#3c4a3a');
    hemi.intensity = biome.night ? 0.45 : (biome.key === 'storm' ? 0.6 : 1.05);
    sun.intensity = biome.night ? 0.35 : (biome.key === 'storm' ? 0.5 : 1.6);
    sun.color.set(biome.night ? '#9fb4e8' : (biome.key === 'city' ? '#ffd9a8' : '#fff2dd'));

    if (key === 'sea' || key === 'night') {
      heightAt = function (x, z) {
        var h = -6;
        var islands = [[-500, -700, 340], [650, -400, 260], [-800, 500, 300], [300, 800, 220], [900, 300, 180]];
        for (var i = 0; i < islands.length; i++) {
          var is = islands[i];
          var d = Math.hypot(x - is[0], z - is[1]);
          if (d < is[2]) {
            var t = 1 - d / is[2];
            h = Math.max(h, t * t * (34 + 26 * fbm(x * 0.004 + i * 7, z * 0.004)));
          }
        }
        return h;
      };
      var sea = terrainMesh(4200, 90, heightAt, function (x, hh, z, col) {
        if (hh < 0.5) col.set('#c8b57a');
        else if (hh < 8) col.set('#6fae62');
        else if (hh < 22) col.set('#5d9455');
        else col.set('#8b9a7d');
      });
      worldGroup.add(sea);
      addWater(biome.water, key === 'night' ? 0.7 : 1.1);
      addClouds(key === 'night' ? 6 : 12, 140, 320, key === 'night' ? '#8fa0c8' : '#ffffff');
      // carrier scenery
      carrierScenery = buildCarrier();
      carrierScenery.group.position.set(240, 0, -950);
      carrierScenery.group.rotation.y = 0.4;
      worldGroup.add(carrierScenery.group);
    } else if (key === 'mountain') {
      heightAt = function (x, z) {
        var base = fbm(x * 0.0016, z * 0.0016);
        var ridge = Math.abs(fbm(x * 0.004 + 40, z * 0.004 + 40) - 0.5) * 2;
        var h = Math.pow(base, 1.6) * 300 + (1 - ridge) * 120 - 40;
        var flat = Math.max(0, 1 - Math.hypot(x, z) / 420);
        return h * (1 - flat * 0.85) - 8;
      };
      var mt = terrainMesh(4200, 110, heightAt, function (x, hh, z, col) {
        if (hh < 2) col.set('#3f6f8f');
        else if (hh < 14) col.set('#5e8f57');
        else if (hh < 70) col.set('#6b7f5a');
        else if (hh < 150) col.set('#7d7f74');
        else if (hh < 230) col.set('#9aa0a4');
        else col.set('#eef3f7');
      });
      worldGroup.add(mt);
      addWater('#2f6f9e', 0.8);
      addClouds(14, 180, 380, '#ffffff');
    } else if (key === 'city') {
      heightAt = function () { return 0; };
      var ground = terrainMesh(4200, 30, function () { return 0; }, function (x, hh, z, col) {
        col.set((Math.floor(x / 60) + Math.floor(z / 60)) % 2 === 0 ? '#7a7f85' : '#71767c');
      });
      worldGroup.add(ground);
      addWater('#3c6f8e', 0.6, -1.2); // sit below the flat city ground
      // instanced buildings
      var count = 260;
      var inst = new THREE.InstancedMesh(sharedBox, new THREE.MeshStandardMaterial({ color: '#9aa2ab', roughness: 0.8, metalness: 0.15, flatShading: true }), count);
      var winMat = new THREE.MeshStandardMaterial({ color: '#2b3038', emissive: '#ffd98a', emissiveIntensity: 0.55, roughness: 0.6, flatShading: true });
      var instW = new THREE.InstancedMesh(sharedBox, winMat, count);
      var dummy = new THREE.Object3D();
      var bi = 0;
      for (var gz = -1600; gz <= 1600 && bi < count; gz += 170) {
        for (var gx = -1600; gx <= 1600 && bi < count; gx += 170) {
          if (rnd() < 0.35) continue;
          var bx = gx + rr(-40, 40), bz = gz + rr(-40, 40);
          if (Math.hypot(bx, bz) < 260) continue; // spawn ring clear
          var w = rr(34, 74), d = rr(34, 74), h = rr(26, 150) * (Math.hypot(bx, bz) < 900 ? 1.25 : 0.7);
          dummy.position.set(bx, h / 2, bz);
          dummy.scale.set(w, h, d);
          dummy.rotation.y = 0;
          dummy.updateMatrix();
          inst.setMatrixAt(bi, dummy.matrix);
          dummy.position.set(bx, h * 0.62, bz);
          dummy.scale.set(w + 1.5, h * 0.5, d + 1.5);
          dummy.updateMatrix();
          instW.setMatrixAt(bi, dummy.matrix);
          buildings.push({ x: bx, z: bz, w: w / 2 + 3, h: h, d: d / 2 + 3 });
          bi++;
        }
      }
      inst.count = bi; instW.count = bi;
      inst.instanceMatrix.needsUpdate = true; instW.instanceMatrix.needsUpdate = true;
      inst.castShadow = !LOW_END; inst.receiveShadow = true;
      worldGroup.add(inst); worldGroup.add(instW);
      addClouds(8, 260, 420, '#e8d9c4');
    } else if (key === 'storm') {
      heightAt = function (x, z) { return -6 + fbm(x * 0.003, z * 0.003) * 8; };
      var seaS = terrainMesh(4200, 60, heightAt, function (x, hh, z, col) { col.set('#274d63'); });
      worldGroup.add(seaS);
      addWater('#1c3a52', 2.4);
      addClouds(22, 90, 260, '#3c4452');
      // rain
      var drops = 700;
      rainPos = new Float32Array(drops * 6);
      for (var ri = 0; ri < drops; ri++) {
        var rx = rr(-260, 260), ry = rr(-40, 220), rz = rr(-260, 260);
        rainPos[ri * 6] = rx; rainPos[ri * 6 + 1] = ry; rainPos[ri * 6 + 2] = rz;
        rainPos[ri * 6 + 3] = rx + 1.5; rainPos[ri * 6 + 4] = ry - 14; rainPos[ri * 6 + 5] = rz + 2;
      }
      var rg = new THREE.BufferGeometry();
      rg.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
      rainLines = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: '#9fb4d8', transparent: true, opacity: 0.5 }));
      rainLines.frustumCulled = false;
      scene.add(rainLines);
    }
    extraPropsDone = false;
    placeExtraProps();
  }

  function groundHeight(x, z) { return heightAt(x, z); }

  /* 7. EFFECT POOL (explosions, sparks, smoke, flares) */
  var fxPool = [];
  var sparkGeo = new THREE.IcosahedronGeometry(1, 0);
  var fxMats = {};
  function fxMat(color, additive) {
    var k = color + (additive ? '+a' : '');
    if (!fxMats[k]) fxMats[k] = new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 1, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending });
    return fxMats[k];
  }
  function spawnBurst(pos, color, n, speed, size, life, gravity) {
    for (var i = 0; i < n; i++) {
      var m = fxPool.filter(function (f) { return !f.alive; })[0];
      if (!m) {
        if (fxPool.length > 520) continue;
        m = { mesh: new THREE.Mesh(sparkGeo, fxMat(color, false)), alive: false, vel: new V3() };
        m.mesh.visible = false;
        scene.add(m.mesh);
        fxPool.push(m);
      }
      m.alive = true;
      m.mesh.visible = true;
      m.mesh.material = fxMat(color, color === '#ffcf7a' || color === '#ffe9a8');
      m.mesh.position.copy(pos);
      m.mesh.scale.setScalar(size * rr(0.6, 1.4));
      m.vel.set(rr(-1, 1), rr(-0.4, 1), rr(-1, 1)).normalize().multiplyScalar(speed * rr(0.4, 1.1));
      m.life = life * rr(0.7, 1.3);
      m.maxLife = m.life;
      m.grav = gravity || 0;
      m.grow = size * 1.6;
    }
  }
  function updateFx(dt) {
    for (var i = 0; i < fxPool.length; i++) {
      var f = fxPool[i];
      if (!f.alive) continue;
      f.life -= dt;
      if (f.life <= 0) { f.alive = false; f.mesh.visible = false; continue; }
      f.vel.y -= f.grav * dt;
      f.mesh.position.addScaledVector(f.vel, dt);
      var t = f.life / f.maxLife;
      f.mesh.material.opacity = t;
      f.mesh.scale.addScalar(f.grow * dt * 0.4);
    }
  }

  /* 8. PROJECTILES: guns, missiles */
  var bullets = [];    // {pos, vel, life, dmg, fromPlayer, mesh}
  var bulletGeo = new THREE.BoxGeometry(0.28, 0.28, 3.4);
  var bulletMatP = new THREE.MeshBasicMaterial({ color: '#ffe27a' });
  var bulletMatE = new THREE.MeshBasicMaterial({ color: '#ff6a4d' });
  var bulletMatA = new THREE.MeshBasicMaterial({ color: '#ff9b4d' });
  function spawnBullet(pos, dir, speed, dmg, fromPlayer, kind) {
    var m = null;
    for (var i = 0; i < bullets.length; i++) if (!bullets[i].alive) { m = bullets[i]; break; }
    if (!m) {
      if (bullets.length > 220) return;
      m = { mesh: new THREE.Mesh(bulletGeo, bulletMatP), alive: false, vel: new V3() };
      m.mesh.visible = false;
      scene.add(m.mesh);
      bullets.push(m);
    }
    m.alive = true; m.mesh.visible = true;
    m.mesh.material = kind === 'aaa' ? bulletMatA : (fromPlayer ? bulletMatP : bulletMatE);
    m.mesh.position.copy(pos);
    m.vel.copy(dir).multiplyScalar(speed);
    m.life = 1.5;
    m.dmg = dmg;
    m.fromPlayer = fromPlayer;
    m.kind = kind || 'gun';
    m.mesh.lookAt(_t1.copy(pos).add(dir));
  }

  var missiles = [];  // homing missiles (player AAM/SEAD, enemy AAM, SAM)
  function makeMissileMesh(color, kind) {
    var g = new THREE.Group();
    var xM = extraModels['msl_' + (kind || 'aam')];
    if (xM) {
      g.add(xM.clone());
      var band = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.31, 0.4, 8), mat(color || '#d94f3d'));
      band.rotation.x = Math.PI / 2; band.position.z = 1.05;
      g.add(band);
    } else {
    var body = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 3.4, 6), mat('#c9ced4'));
    body.rotation.x = Math.PI / 2;
    g.add(body);
    var tip = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.9, 6), mat(color || '#d94f3d'));
    tip.rotation.x = -Math.PI / 2; tip.position.z = -2.1;
    g.add(tip);
    }
    var smoke = new THREE.Mesh(new THREE.SphereGeometry(0.5, 6, 5), new THREE.MeshBasicMaterial({ color: '#d8d8d8', transparent: true, opacity: 0.55, depthWrite: false }));
    smoke.position.z = 2.4;
    g.add(smoke);
    g.userData.smoke = smoke;
    return g;
  }
  function spawnMissile(opts) {
  sfx.launch();
    var m = {
      pos: opts.pos.clone(), dir: opts.dir.clone().normalize(), speed: opts.speed || 70,
      target: opts.target || null, life: opts.life || 6.5, dmg: opts.dmg || R.aamDamage,
      fromPlayer: !!opts.fromPlayer, owner: opts.owner || null, isSEAD: !!opts.isSEAD,
      ir: opts.ir !== false, alive: true, smokeT: 0
    };
    m.mesh = makeMissileMesh(m.fromPlayer ? '#4fd06a' : '#d94f3d', m.isSEAD ? 'sead' : (m.fromPlayer ? 'aam' : 'enemy'));
    m.mesh.position.copy(m.pos);
    scene.add(m.mesh);
    missiles.push(m);
    return m;
  }
  function removeMissile(m) {
    m.alive = false;
    scene.remove(m.mesh);
  }

  /* 9. ENTITIES: aircraft, sites */
  var player = null;
  var enemies = [];    // aircraft objects
  var sites = [];      // {type:'aaa'|'sam', pos, hp, node, cd, lockT, burst}
  var allCraft = function () { return player && player.alive ? [player].concat(enemies) : enemies.slice(); };

  function makeCraft(jet, opts) {
    opts = opts || {};
    var node = buildJet(jet.m, jet.key);
    node.traverse(function (n) { if (n.isMesh) { n.castShadow = !LOW_END; } });
    scene.add(node);
    var c = {
      jet: jet, isPlayer: !!opts.isPlayer, node: node,
      pos: new V3(opts.x || 0, opts.y || 160, opts.z || 0),
      vel: new V3(0, 0, -90),
      yaw: opts.yaw || 0, pitch: 0, roll: 0,
      throttle: 0.8, hp: jet.hp, maxHp: jet.hp, alive: true,
      gunCd: 0, missileCd: 0, flareCd: 0, flareT: 0,
      lockTarget: null, lockT: 0, lockManual: false, ammoGun: opts.isPlayer ? R.gunAmmo : Infinity,
      ammoAam: opts.isPlayer ? R.aamCount : 4,
      ammoSead: opts.isPlayer ? R.seadCount : 0,
      ai: { state: 'pursue', t: rr(0, 2), burst: 0, flarePanic: 0 },
      hitFlash: 0, smokeT: 0, invulnT: opts.isPlayer ? 2.5 : 0
    };
    if (opts.isPlayer) player = c;
    return c;
  }

  function buildSite(type, x, z) {
    var g = new THREE.Group();
    var hp = 100;
    var xSite = extraModels['site_' + type];
    if (xSite) {
      g.add(xSite.clone());
    } else if (type === 'aaa') {
      var base = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 4.2, 2.4, 8), mat('#5c654f'));
      base.position.y = 1.2; g.add(base);
      var turret = box(3.2, 2.2, 4.2, mat('#6d775e'), 0, 3.4, 0);
      g.add(turret);
      g.add(box(0.5, 0.5, 5.4, mat('#3a3f36'), -1, 3.6, -3.4));
      g.add(box(0.5, 0.5, 5.4, mat('#3a3f36'), 1, 3.6, -3.4));
    } else {
      var pad = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 5.2, 1.6, 8), mat('#4d5560'));
      pad.position.y = 0.8; g.add(pad);
      for (var i = 0; i < 4; i++) {
        var tube = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 6.5, 6), mat('#78828e'));
        tube.rotation.x = -0.7;
        tube.position.set(-2.4 + i * 1.6, 4.2, 0.8);
        g.add(tube);
      }
      g.add(box(3.4, 2.6, 3.4, mat('#5a636e'), 0, 2, -2.6));
    }
    var gy = groundHeight(x, z);
    g.position.set(x, Math.max(gy, 0), z);
    g.traverse(function (n) { if (n.isMesh) n.castShadow = !LOW_END; });
    scene.add(g);
    var s = {
      type: type, pos: new V3(x, Math.max(gy, 0) + 2, z), hp: hp, maxHp: hp,
      node: g, cd: rr(1, 3), lockT: 0, burst: 0, alive: true, hitFlash: 0
    };
    sites.push(s);
    return s;
  }

  /* 10. FLIGHT PHYSICS (momentum, lift, drag, stall — GameDev recipe) */
  var GRAV = R.physics ? R.physics.gravity : 9.81;
  function craftBasis(c, out) {
    var e = _eul.set(c.pitch, c.yaw, c.roll, 'YXZ');
    out.nose.set(0, 0, -1).applyEuler(e);
    out.up.set(0, 1, 0).applyEuler(e);
    out.right.set(1, 0, 0).applyEuler(e);
    return out;
  }
  var _eul = new THREE.Euler();
  var _bas = { nose: new V3(), up: new V3(), right: new V3() };

  function updateFlight(c, inp, dt) {
    var jet = c.jet;
    var speed = c.vel.length();
    craftBasis(c, _bas);
    var speedF = clamp(speed / 95, 0.35, 1.25);
    var ctrl = 1;
    var stall = speed < R.physics.stallSpeed;
    if (stall) ctrl = clamp((speed - 30) / 18, 0.3, 1) * 0.7 + 0.3;

    // --- orientation (Ace Combat: stick = pitch + roll, bank-to-turn) ---
    var hiG = !!inp.highG;
    var pitchRate = R.physics.pitchRate * jet.agility * ctrl * (hiG ? 1.7 : 1) * speedF;
    var rollRate = R.physics.rollRate * jet.agility * ctrl * (hiG ? 1.6 : 1);
    c.pitch += inp.pitch * pitchRate * dt;
    c.roll += inp.roll * rollRate * dt;
    if (!inp.roll) c.roll = lerp(c.roll, 0, clamp(1.6 * dt, 0, 1)); // gentle wings-level
    c.pitch = clamp(c.pitch, -1.35, 1.35);
    c.roll = clamp(c.roll, -2.6, 2.6);
    c.yaw += (inp.yaw || 0) * 0.55 * ctrl * dt;
    // coordinated turn: bank induces yaw (right bank => yaw decreases)
    var bankTurn = Math.tan(clamp(c.roll, -1.25, 1.25)) * GRAV * R.physics.bankTurn / Math.max(speed, 55);
    c.yaw -= bankTurn * dt;
    if (stall) c.pitch -= (1 - clamp((speed - 30) / 18, 0, 1)) * 0.9 * dt; // nose drops

    // --- forces ---
    craftBasis(c, _bas);
    var velDir = _t1.copy(c.vel);
    var v = velDir.length();
    if (v > 0.001) velDir.multiplyScalar(1 / v); else velDir.copy(_bas.nose);
    // angle of attack (signed): positive when nose above velocity
    var aoa = Math.atan2(-(velDir.dot(_bas.up)), Math.max(0.0001, velDir.dot(_bas.nose)));
    var CL = clamp(5.0 * aoa, -1.1, 1.4);
    // altitude thin-air + stall lift loss
    var altF = clamp(1 - (c.pos.y - 480) / 420, 0.35, 1);
    if (stall) CL *= clamp((speed - 30) / 18, 0.1, 1);
    var aLift = v * v * CL * R.physics.liftK * altF;
    var liftDir = _t2.copy(_bas.up).addScaledVector(velDir, -velDir.dot(_bas.up));
    if (liftDir.lengthSq() < 0.0001) liftDir.copy(_bas.up);
    liftDir.normalize();
    var CD = 0.02 + 0.06 * CL * CL;
    var aDrag = v * v * CD * R.physics.dragK;
    if (hiG) aDrag += v * v * R.physics.highGDrag; // high-G bleeds energy fast
    var thr = c.throttle * R.physics.thrust * (c.throttle > 0.93 ? 1.35 : 1);
    // integrate
    c.vel.addScaledVector(_bas.nose, thr * dt);
    c.vel.addScaledVector(liftDir, aLift * dt);
    c.vel.addScaledVector(velDir, -aDrag * dt);
    c.vel.y -= GRAV * dt;
    // mild velocity-alignment so the nose leads (LOWLINE trick)
    var align = clamp(speed / 90, 0, 1) * R.physics.alignRate;
    _t3.copy(_bas.nose).sub(velDir);
    c.vel.addScaledVector(_t3, align * speed * dt * 0.35);
    // storm gusts
    if (biome.gust) {
      c.vel.x += Math.sin(performance.now() * 0.0007 + c.pos.z * 0.01) * 6 * dt;
      c.vel.y += Math.sin(performance.now() * 0.0011 + c.pos.x * 0.008) * 5 * dt;
    }
    // clamp extremes
    var maxSp = jet.speed * (hiG ? 0.85 : 1);
    var sp = c.vel.length();
    if (sp > maxSp) c.vel.multiplyScalar(maxSp / sp);
    if (sp < 18) c.vel.copy(_bas.nose).multiplyScalar(18);
    // integrate position
    c.pos.addScaledVector(c.vel, dt);
    // ground / building collision
    var gy = groundHeight(c.pos.x, c.pos.z);
    if (c.pos.y < gy + 2.2) { c.pos.y = gy + 2.2; damageCraft(c, 999, 'crash'); return; }
    var ceilY = R.physics.ceiling;
    if (c.pos.y > ceilY) { c.pos.y = ceilY; if (c.vel.y > 0) c.vel.y = 0; }
    for (var i = 0; i < buildings.length; i++) {
      var b = buildings[i];
      if (Math.abs(c.pos.x - b.x) < b.w && Math.abs(c.pos.z - b.z) < b.d && c.pos.y < b.h + 2) {
        damageCraft(c, 999, 'crash'); return;
      }
    }
    if (c.invulnT > 0) c.invulnT -= dt;
    // sync mesh
    c.node.position.copy(c.pos);
    c.node.rotation.set(c.pitch, c.yaw, c.roll, 'YXZ');
    var flameOn = c.throttle > 0.9 || hiG;
    if (c.node.userData.flame) {
      c.node.userData.flame.visible = flameOn;
      if (flameOn) c.node.userData.flame.scale.setScalar(rr(0.85, 1.25));
    }
    // damage smoke
    if (c.hp < c.maxHp * 0.4 && c.alive) {
      c.smokeT -= dt;
      if (c.smokeT <= 0) {
        c.smokeT = 0.16;
        spawnBurst(c.pos, '#4a4a4a', 1, 4, 1.6, 1.1, -2);
      }
    }
  }

  /* 11. INPUT — Ace Combat layout (stick pitch/roll, throttle, weapons) */
  var manual = { pitch: 0, roll: 0, yaw: 0, throttle: 0, gun: false, missile: false, sead: false, flare: false, highG: false, target: false };
  var auto = { enabled: false, stamp: 0, pitch: 0, roll: 0, yaw: 0, throttle: 0, gun: false, missile: false, sead: false, flare: false, highG: false };
  var keys = {};
  function readKeys() {
    manual.pitch = (keys.ArrowUp ? 1 : 0) - (keys.ArrowDown ? 1 : 0);
    manual.roll = (keys.ArrowRight || keys.KeyD ? 1 : 0) - (keys.ArrowLeft || keys.KeyA ? 1 : 0);
    manual.yaw = (keys.KeyE ? 1 : 0) - (keys.KeyQ ? 1 : 0);
    // W/S = throttle (sesuai hint HUD, ala Ace Combat PC); panah atas/bawah = pitch
    manual.throttle = (keys.KeyW || keys.ShiftLeft || keys.ShiftRight ? 1 : 0) - (keys.KeyS || keys.ControlLeft || keys.ControlRight ? 1 : 0);
    manual.gun = !!keys.Space;
    manual.missile = !!keys.KeyX;
    manual.sead = !!keys.KeyC;
    manual.flare = !!keys.KeyF;
    manual.highG = !!keys.KeyG;
    manual.target = !!keys.KeyT;
  }
  window.addEventListener('keydown', function (e) {
    keys[e.code] = true;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].indexOf(e.code) >= 0) e.preventDefault();
    if (e.code === 'Enter') handleEnter();
  });
  window.addEventListener('keyup', function (e) { keys[e.code] = false; });

  // touch: virtual stick (left), buttons + throttle (right)
  var stick = { active: false, id: -1, ox: 0, oy: 0, dx: 0, dy: 0 };
  var touchState = { gun: false, highG: false, throttle: 0 };
  var isCoarse = false;
  try { isCoarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches; } catch (e) { isCoarse = 'ontouchstart' in window; }

  function buildHud() {
    var style = document.createElement('style');
    style.textContent = [
      '#wpa-hud{position:fixed;inset:0;pointer-events:none;font-family:system-ui,-apple-system,sans-serif;color:#eaf4ff;z-index:5}',
      '#wpa-hud *{box-sizing:border-box}',
      '.wpa-top{position:absolute;top:10px;left:12px;display:flex;flex-direction:column;gap:6px}',
      '.wpa-hpwrap{width:230px}',
      '.wpa-hplabel{display:flex;justify-content:space-between;font-size:12px;letter-spacing:1px;text-shadow:0 1px 3px #000}',
      '.wpa-hpbar{height:14px;background:rgba(0,0,0,.55);border:1px solid rgba(255,255,255,.35);border-radius:3px;overflow:hidden}',
      '.wpa-hpfill{height:100%;width:100%;background:linear-gradient(180deg,#6fe08a,#2f9e52);transition:width .18s}',
      '.wpa-hpnum{font-size:22px;font-weight:700;text-shadow:0 1px 4px #000}',
      '.wpa-scorebox{position:absolute;top:10px;right:12px;text-align:right;text-shadow:0 1px 4px #000}',
      '.wpa-score{font-size:24px;font-weight:800}',
      '.wpa-wave{font-size:13px;opacity:.9;letter-spacing:1px}',
      '.wpa-radar{position:absolute;left:12px;bottom:12px;width:132px;height:132px;border-radius:50%;background:rgba(4,14,24,.72);border:2px solid rgba(140,200,255,.5)}',
      '.wpa-weapons{position:absolute;right:12px;bottom:12px;display:flex;flex-direction:column;gap:6px;align-items:flex-end}',
      '.wpa-w{background:rgba(4,14,24,.7);border:1px solid rgba(140,200,255,.4);border-radius:6px;padding:5px 10px;font-size:13px;min-width:150px;text-align:right}',
      '.wpa-w b{font-size:16px}',
      '.wpa-lock{color:#7dff9a}',
      '.wpa-lock.ready{color:#ff5f4d;font-weight:800}',
      '.wpa-flarebar{height:5px;background:#233;border-radius:3px;margin-top:3px;overflow:hidden}',
      '.wpa-flarefill{height:100%;background:#ffd24a;width:100%}',
      '.wpa-cross{position:absolute;left:50%;top:50%;width:46px;height:46px;margin:-23px 0 0 -23px;border:2px solid rgba(190,235,255,.85);border-radius:50%;box-shadow:0 0 6px rgba(0,0,0,.5)}',
      '.wpa-cross:after{content:"";position:absolute;left:50%;top:50%;width:4px;height:4px;margin:-2px 0 0 -2px;background:#bfe9ff;border-radius:50%}',
      '.wpa-lockdot{position:absolute;width:34px;height:34px;margin:-17px 0 0 -17px;border:2px solid #7dff9a;border-radius:4px;transform:rotate(45deg);display:none}',
      '.wpa-lockdot.ready{border-color:#ff5f4d;animation:wpaBlink .4s infinite}',
      '@keyframes wpaBlink{50%{opacity:.4}}',
      '.wpa-warn{position:absolute;left:50%;top:26%;transform:translateX(-50%);font-size:26px;font-weight:900;color:#ff5f4d;text-shadow:0 0 10px #000;display:none;letter-spacing:3px}',
      '.wpa-stall{position:absolute;left:50%;top:37%;transform:translateX(-50%);font-size:17px;font-weight:900;color:#ffd24a;text-shadow:0 0 8px #000;display:none;letter-spacing:2px}',
      '.wpa-thr{position:absolute;right:176px;bottom:12px;width:16px;height:132px;background:rgba(4,14,24,.7);border:1px solid rgba(140,200,255,.4);border-radius:4px;overflow:hidden}',
      '.wpa-thrfill{position:absolute;bottom:0;left:0;right:0;height:60%;background:linear-gradient(180deg,#ffb347,#ff7b1c)}',
      '.wpa-vign{position:absolute;inset:0;box-shadow:inset 0 0 120px rgba(255,40,20,0);transition:box-shadow .2s}',
      '.wpa-hint{position:absolute;left:50%;bottom:160px;transform:translateX(-50%);font-size:14px;opacity:.85;text-shadow:0 1px 4px #000;text-align:center}',
      '#wpa-stickzone{position:absolute;left:0;top:0;width:46%;height:100%;pointer-events:auto;touch-action:none}',
      '#wpa-stickbase{position:absolute;width:110px;height:110px;border:2px solid rgba(190,235,255,.5);border-radius:50%;display:none;background:rgba(10,20,34,.35)}',
      '#wpa-stickknob{position:absolute;width:46px;height:46px;border-radius:50%;background:rgba(190,235,255,.55);display:none}',
      '.wpa-tbtn{position:absolute;pointer-events:auto;touch-action:none;border-radius:50%;background:rgba(8,18,30,.6);border:2px solid rgba(140,200,255,.55);color:#eaf4ff;font-weight:800;font-size:13px;display:flex;align-items:center;justify-content:center;user-select:none}',
      '.wpa-tbtn:active,.wpa-tbtn.on{background:rgba(90,160,255,.5)}',
      '#wpa-bGun{right:18px;bottom:170px;width:88px;height:88px;font-size:16px}',
      '#wpa-bMis{right:120px;bottom:150px;width:70px;height:70px}',
      '#wpa-bFlare{right:118px;bottom:70px;width:64px;height:64px;color:#ffd24a}',
      '#wpa-bG{right:30px;bottom:70px;width:64px;height:64px;color:#ff9b7a}',
      '#wpa-bSead{right:200px;bottom:110px;width:58px;height:58px;font-size:11px}',
      '#wpa-bTgt{right:206px;bottom:36px;width:52px;height:52px;font-size:11px}',
      '.wpa-over{position:absolute;inset:0;background:rgba(3,8,16,.82);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;pointer-events:auto}',
      '.wpa-over h1{font-size:34px;margin:0;letter-spacing:2px;text-shadow:0 2px 8px #000}',
      '.wpa-over .sub{font-size:16px;opacity:.85}',
      '.wpa-btn{pointer-events:auto;cursor:pointer;font:700 18px system-ui,sans-serif;padding:13px 34px;border-radius:10px;border:2px solid #7cc4ff;background:linear-gradient(180deg,#1d4f7c,#123a5e);color:#eaf4ff;letter-spacing:1px}',
      '.wpa-btn:active{transform:translateY(1px)}',
      '.wpa-btn.alt{border-color:#ffc463;background:linear-gradient(180deg,#7c5a1d,#5e4212)}',
      '#wpa-title{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;pointer-events:auto;background:linear-gradient(180deg,rgba(4,10,20,.4),rgba(4,10,20,.75))}',
      '#wpa-title h1{font-size:40px;margin:0;letter-spacing:3px;text-shadow:0 3px 12px #000}',
      '#wpa-title .tag{font-size:15px;opacity:.9;text-align:center;max-width:420px;line-height:1.5}',
      '#wpa-hangar{position:absolute;inset:0;background:rgba(3,8,16,.9);display:none;flex-direction:column;pointer-events:auto;padding:14px}',
      '#wpa-hangar h2{margin:0 0 8px;font-size:20px;letter-spacing:2px}',
      '#wpa-grid{flex:1;overflow-y:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;padding-bottom:8px}',
      '.wpa-card{border:2px solid rgba(140,200,255,.35);border-radius:8px;background:rgba(12,24,40,.85);padding:6px;cursor:pointer;color:#eaf4ff;font-family:system-ui,sans-serif}',
      '.wpa-card.sel{border-color:#ffd24a;box-shadow:0 0 10px rgba(255,210,74,.4)}',
      '.wpa-card img{width:100%;height:74px;object-fit:contain;background:#0a1522;border-radius:4px}',
      '.wpa-card .nm{font-size:12px;font-weight:700;margin-top:4px}',
      '.wpa-card .nt{font-size:10px;opacity:.7}',
      '.wpa-stats{display:flex;gap:4px;margin-top:3px}',
      '.wpa-stats span{flex:1;height:4px;background:#1a2c40;border-radius:2px;overflow:hidden;position:relative}',
      '.wpa-stats i{position:absolute;left:0;top:0;bottom:0;background:#5fb0ff;display:block}',
      '#wpa-hangarFoot{display:flex;gap:10px;align-items:center;justify-content:space-between;padding-top:8px}',
      '#wpa-thrlabel{position:absolute;right:176px;bottom:148px;font-size:10px;opacity:.8}',
      '.wpa-dmgnum{position:absolute;font-size:15px;font-weight:800;color:#ffd24a;text-shadow:0 1px 3px #000;pointer-events:none}',
      '#wpa-mute{position:absolute;top:10px;left:50%;transform:translateX(-50%);pointer-events:auto;cursor:pointer;background:rgba(4,14,24,.7);border:1px solid rgba(140,200,255,.4);border-radius:8px;font-size:16px;padding:4px 10px;line-height:1;color:#eaf4ff;z-index:6}',
      '#wpa-rot{position:fixed;inset:0;z-index:50;display:none;align-items:center;justify-content:center;background:radial-gradient(circle at 50% 40%,#10203a,#05070d);font-family:system-ui,-apple-system,sans-serif;color:#eaf4ff;text-align:center;pointer-events:auto}',
      '#wpa-rot .rr{max-width:340px;padding:20px}',
      '#wpa-rot .ic{font-size:60px;display:inline-block;animation:wpaRot 2.2s ease-in-out infinite}',
      '#wpa-rot .tx{font-size:22px;font-weight:900;letter-spacing:3px;margin-top:10px}',
      '#wpa-rot .sb{font-size:14px;opacity:.85;margin-top:10px;line-height:1.5}',
      '@keyframes wpaRot{0%,15%{transform:rotate(0)}50%,85%{transform:rotate(90deg)}100%{transform:rotate(0)}}',
      '@media (orientation:portrait){#wpa-rot{display:flex}}',
      '#wpa-toplist{background:rgba(4,14,24,.6);border:1px solid rgba(140,200,255,.3);border-radius:10px;padding:10px 18px;min-width:240px;text-align:center}',
      '#wpa-toplist .tl-h{font-size:11px;letter-spacing:2px;opacity:.75;margin-bottom:6px}',
      '#wpa-toplist .tl-i{display:flex;justify-content:space-between;gap:18px;font-size:14px;padding:2px 0}',
      '#wpa-toplist .tl-i.dim{opacity:.55}'
    ].join('\n');
    document.head.appendChild(style);

    var hud = document.createElement('div');
    hud.id = 'wpa-hud';
    hud.innerHTML = [
      '<div class="wpa-top"><div class="wpa-hpwrap">',
      '<div class="wpa-hplabel"><span id="wpa-jetname">F-16 FALCON</span><span id="wpa-hpnum" class="wpa-hpnum">100</span></div>',
      '<div class="wpa-hpbar"><div id="wpa-hpfill" class="wpa-hpfill"></div></div></div></div>',
      '<div class="wpa-scorebox"><div class="wpa-score" id="wpa-score">0</div><div class="wpa-wave" id="wpa-wave">GELOMBANG 1 · SAMUDRA</div></div>',
      '<canvas class="wpa-radar" id="wpa-radar" width="132" height="132"></canvas>',
      '<div class="wpa-thr"><div class="wpa-thrfill" id="wpa-thrfill"></div></div><div id="wpa-thrlabel">THROTTLE</div>',
      '<div class="wpa-weapons">',
      '<div class="wpa-w" id="wpa-wGun">MERIAM <b id="wpa-ammoGun">600</b></div>',
      '<div class="wpa-w" id="wpa-wAam">RUDAL AAM <b id="wpa-ammoAam">6</b><div id="wpa-locktxt" class="wpa-lock">—</div></div>',
      '<div class="wpa-w" id="wpa-wSead">SEAD <b id="wpa-ammoSead">4</b></div>',
      '<div class="wpa-w">FLARE ∞<div class="wpa-flarebar"><div id="wpa-flarefill" class="wpa-flarefill"></div></div></div>',
      '</div>',
      '<div class="wpa-cross"></div><div class="wpa-lockdot" id="wpa-lockdot"></div>',
      '<div class="wpa-warn" id="wpa-warn">⚠ MISSILE</div>',
      '<div class=\"wpa-stall\" id=\"wpa-stall\">\u26a0 STALL \u2014 TURUNKAN MUKA, TAMBAH GAS</div>',
      '<div class="wpa-vign" id="wpa-vign"></div>',
      '<div class="wpa-hint" id="wpa-hint"></div>',
      '<div id="wpa-stickzone"><div id="wpa-stickbase"></div><div id="wpa-stickknob"></div></div>',
      '<div class="wpa-tbtn" id="wpa-bGun">GUN</div>',
      '<div class="wpa-tbtn" id="wpa-bMis">AAM</div>',
      '<div class="wpa-tbtn" id="wpa-bSead">SEAD</div>',
      '<div class="wpa-tbtn" id="wpa-bFlare">FLARE</div>',
      '<div class="wpa-tbtn" id="wpa-bG">Hi-G</div>',
      '<div class="wpa-tbtn" id="wpa-bTgt">TGT</div>',
      '<div id="wpa-title"><h1>' + TITLE.toUpperCase() + '</h1>',
      '<div class="tag">Dogfight jet tempur: 16 pesawat, meriam, rudal AAM, SEAD, flare, AAA &amp; SAM.<br>',
      'Tahan ban berputar kiri untuk belok (Expert), throttle kanan, G = High-G turn.</div>',
      '<div id="wpa-toplist"></div>',
      '<button class="wpa-btn" id="wpa-start">MASUK HANGAR</button></div>',
      '<div id="wpa-hangar"><h2>PILIH PESAWAT</h2><div id="wpa-grid"></div>',
      '<div id="wpa-hangarFoot"><span id="wpa-selinfo" style="font-size:13px;opacity:.85"></span>',
      '<button class="wpa-btn" id="wpa-sortie">MULAI SORTIE ▶</button></div></div>',
      '<div id="wpa-over" class="wpa-over" style="display:none"></div>',
      '<button id="wpa-mute" title="Suara">🔊</button>',
      '<div id="wpa-rot"><div class="rr"><div class="ic">📱</div><div class="tx">MODE LANDSCAPE WAJIB</div><div class="sb">Putar perangkat ke posisi horizontal (landscape) untuk bermain — layar vertikal tidak didukung.</div></div></div>'
    ].join('');
    document.body.appendChild(hud);
    return hud;
  }
  var hud = buildHud();
  var el = function (id) { return document.getElementById(id); };

  // hangar grid
  var selectedJet = JETS[2]; // F-16 default
  var thumbCache = {};
  var thumbRenderer = null;
  function renderThumb(jetKey) {
    if (thumbCache[jetKey]) return thumbCache[jetKey];
    try {
      if (!thumbRenderer) {
        thumbRenderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
        thumbRenderer.toneMapping = THREE.ACESFilmicToneMapping;
        thumbRenderer.setSize(200, 150, false);
        thumbRenderer.setClearColor(0x0a1522, 1);
      }
      var st = new THREE.Scene();
      st.add(new THREE.HemisphereLight('#c9d2ff', '#5b4434', 1.5));
      var key = new THREE.DirectionalLight('#ffe2c4', 2.0);
      key.position.set(-4, 6, 5);
      st.add(key);
      var model = buildJet(JET_BY_KEY[jetKey].m, jetKey);
      st.add(model);
      var box3 = new THREE.Box3().setFromObject(model);
      var center = box3.getCenter(new V3()), extent = box3.getSize(new V3());
      var cam = new THREE.PerspectiveCamera(30, 200 / 150, 0.1, 500);
      var dist = Math.max(extent.x, extent.y, extent.z) / (2 * Math.tan(15 * Math.PI / 180)) * 1.25;
      cam.position.copy(center).add(new V3(0.7, 0.55, 1.0).normalize().multiplyScalar(dist));
      cam.lookAt(center);
      thumbRenderer.render(st, cam);
      var url = thumbRenderer.domElement.toDataURL('image/png');
      model.traverse(function (n) { if (n.geometry && n.geometry !== sharedBox && n.geometry !== sharedWedge) n.geometry.dispose(); });
      thumbCache[jetKey] = url;
      return url;
    } catch (e) { return ''; }
  }
  function buildHangar() {
    var grid = el('wpa-grid');
    grid.innerHTML = '';
    JETS.forEach(function (j) {
      var card = document.createElement('div');
      card.className = 'wpa-card' + (j.key === selectedJet.key ? ' sel' : '');
      card.dataset.jet = j.key;
      var sp = Math.round((j.speed - 110) / 60 * 100);
      var tn = Math.round((j.turn - 0.85) / 0.35 * 100);
      var hp = Math.round((j.hp - 80) / 70 * 100);
      card.innerHTML = '<img alt="' + j.name + '"><div class="nm">' + j.name + '</div><div class="nt">' + j.nation + '</div>' +
        '<div class="wpa-stats"><span><i style="width:' + clamp(sp, 8, 100) + '%"></i></span>' +
        '<span><i style="width:' + clamp(tn, 8, 100) + '%"></i></span>' +
        '<span><i style="width:' + clamp(hp, 8, 100) + '%"></i></span></div>';
      card.addEventListener('click', function () {
        selectedJet = j;
        Array.prototype.forEach.call(grid.children, function (c) { c.classList.toggle('sel', c.dataset.jet === j.key); });
        el('wpa-selinfo').textContent = j.name + ' — HP ' + j.hp + ' · Speed ' + j.speed + ' · Turn ' + j.turn.toFixed(2);
      });
      grid.appendChild(card);
      // lazy thumb
      setTimeout(function () {
        var url = renderThumb(j.key);
        var img = card.querySelector('img');
        if (img && url) img.src = url;
      }, 30);
    });
    el('wpa-selinfo').textContent = selectedJet.name + ' — HP ' + selectedJet.hp + ' · Speed ' + selectedJet.speed + ' · Turn ' + selectedJet.turn.toFixed(2);
  }

  /* 12. GAME FLOW */
  var phase = 'title';       // title | hangar | playing | lost | won
  var wave = 1, score = 0, best = (function () {
    try { return parseInt(localStorage.getItem('wpa_score') || '0', 10) || 0; } catch (e) { return 0; }
  })();
  var waveDelay = 0;
  var shakeT = 0, dmgFlash = 0;
  var lockNames = ['GUN', 'AAM', 'SEAD'];
  var weaponIdx = 1; // default AAM selected for lock display; fire buttons independent

  function waveBiome() { return BIOMES[(wave - 1) % BIOMES.length]; }

  function startSortie() {
    // force landscape: fullscreen + orientation lock (best-effort, mobile)
    try {
      var de = document.documentElement;
      if (!document.fullscreenElement && de.requestFullscreen) {
        var pf = de.requestFullscreen();
        if (pf && pf.then) pf.then(function () {
          try {
            if (screen.orientation && screen.orientation.lock) {
              var lk = screen.orientation.lock('landscape');
              if (lk && lk.catch) lk.catch(function () {});
            }
          } catch (e) {}
        }).catch(function () {});
      }
    } catch (e) {}
    // fresh run
    wave = 1; score = 0;
    clearCombat();
    player = makeCraft(selectedJet, { isPlayer: true, x: 0, y: 220, z: 300, yaw: 0 });
    player.hp = R.hp; player.maxHp = R.hp;
    player.ammoGun = R.gunAmmo; player.ammoAam = R.aamCount; player.ammoSead = R.seadCount;
    phase = 'playing';
    el('wpa-title').style.display = 'none';
    el('wpa-hangar').style.display = 'none';
    el('wpa-over').style.display = 'none';
    var jn = el('wpa-jetname'); if (jn) jn.textContent = selectedJet.name.toUpperCase();
    startWave();
    showHint('Tahan stick untuk belok · G = High-G · X = rudal (lock) · F = flare');
  }
  function clearCombat() {
    enemies.forEach(function (e) { scene.remove(e.node); });
    enemies.length = 0;
    sites.forEach(function (s) { scene.remove(s.node); });
    sites.length = 0;
    missiles.forEach(function (m) { if (m.alive) removeMissile(m); });
    bullets.forEach(function (b) { b.alive = false; b.mesh.visible = false; });
    if (player) { scene.remove(player.node); player = null; }
  }
  function startWave() {
    var b = waveBiome();
    buildBiome(b.key);
    // wave-transition safety: new biome terrain/buildings must not swallow the player
    if (player && player.alive) {
      var pg = groundHeight(player.pos.x, player.pos.z);
      if (player.pos.y < pg + 55) { player.pos.y = pg + 55; if (player.vel && player.vel.y < 0) player.vel.y = 0; }
      for (var pb = 0; pb < buildings.length; pb++) {
        var pbd = buildings[pb];
        if (Math.abs(player.pos.x - pbd.x) < pbd.w + 8 && Math.abs(player.pos.z - pbd.z) < pbd.d + 8 && player.pos.y < pbd.h + 20) {
          player.pos.y = pbd.h + 20;
          if (player.vel && player.vel.y < 0) player.vel.y = 0;
        }
      }
      if (player.node) player.node.position.copy(player.pos);
    }
    waveDelay = 0;
    // sites are rebuilt with the biome — drop leftovers from the previous wave
    sites.forEach(function (s2) { scene.remove(s2.node); });
    sites.length = 0;
    missiles.forEach(function (m) { if (m.alive) removeMissile(m); });
    missiles.length = 0;
    // enemies
    var n = Math.min(R.enemyCount + Math.floor((wave - 1) * 0.8), wave >= R.waveCount ? 8 : 9); // final wave: 8 wingmen + ACE = 9 total
    for (var i = 0; i < n; i++) {
      var pool = JETS.filter(function (j) { return j.nation !== selectedJet.nation || rnd() < 0.3; });
      var ej = pool[Math.floor(rnd() * pool.length)] || JETS[7];
      var ang = rr(-Math.PI, Math.PI);
      var dist = rr(500, 1100);
      var ex = player.pos.x + Math.sin(ang) * dist;
      var ez = player.pos.z + Math.cos(ang) * dist;
      var ey = clamp(player.pos.y + rr(-80, 120), 80, 420);
      ey = Math.max(ey, groundHeight(ex, ez) + 70); // never spawn inside terrain
      for (var eb = 0; eb < buildings.length; eb++) {
        var ebd = buildings[eb];
        if (Math.abs(ex - ebd.x) < ebd.w + 20 && Math.abs(ez - ebd.z) < ebd.d + 20 && ey < ebd.h + 40) ey = ebd.h + 40;
      }
      var e = makeCraft(ej, { x: ex, y: Math.min(ey, 470), z: ez, yaw: ang });
      e.missileCd = rr(2.5, 6); // stagger the first enemy volleys
      e.hp = Math.round(e.hp * (1 + (wave - 1) * 0.1));
      e.maxHp = e.hp;
      enemies.push(e);
    }
    // sites around player — land only (never floating on ocean/lakes)
    function spawnSites(type, cnt, minD, maxD) {
      var made = 0;
      for (var t = 0; t < cnt * 20 && made < cnt; t++) {
        var sa = rr(-Math.PI, Math.PI), sd = rr(minD, maxD);
        var sx = player.pos.x + Math.sin(sa) * sd, sz = player.pos.z + Math.cos(sa) * sd;
        if (groundHeight(sx, sz) < -0.5) continue;
        buildSite(type, sx, sz);
        made++;
      }
    }
    spawnSites('aaa', Math.min(R.aaaCount + Math.floor(wave / 2), R.combat.siteCapAaa), 400, 1000);
    spawnSites('sam', Math.min(R.samCount + Math.floor((wave - 1) / 2), R.combat.siteCapSam), 500, 1200);
    // FINAL WAVE: enemy ACE (boss-class per GDD balance: HP 150-400)
    if (wave >= R.waveCount) {
      var elites = ['f22', 'su57', 'j20', 'typhoon', 'rafale'];
      var aceJet = JET_BY_KEY[elites[Math.floor(rnd() * elites.length)]] || JETS[0];
      var aA = rr(-Math.PI, Math.PI), aD = rr(700, 1100);
      var ax = player.pos.x + Math.sin(aA) * aD;
      var az = player.pos.z + Math.cos(aA) * aD;
      var ay = clamp(player.pos.y + rr(60, 160), 120, 420);
      ay = Math.max(ay, groundHeight(ax, az) + 80);
      for (var ab = 0; ab < buildings.length; ab++) {
        var abd = buildings[ab];
        if (Math.abs(ax - abd.x) < abd.w + 20 && Math.abs(az - abd.z) < abd.d + 20 && ay < abd.h + 40) ay = abd.h + 40;
      }
      var ace = makeCraft(aceJet, { x: ax, y: Math.min(ay, 470), z: az, yaw: aA });
      ace.hp = R.combat.aceHp; ace.maxHp = R.combat.aceHp;
      ace.isAce = true; ace.missileCd = 3;
      enemies.push(ace);
    }
    el('wpa-wave').textContent = 'GELOMBANG ' + wave + ' · ' + b.name;
    showHint('GELOMBANG ' + wave + ' — ' + b.name +
      (wave >= R.waveCount ? ' · ★ ACE DI LAPANGAN!' : ''));
  }
  var hintT = 0;
  function showHint(text) {
    el('wpa-hint').textContent = text;
    hintT = 3.2;
  }

  function damageCraft(c, amount, source) {
    if (!c.alive) return;
    if (c.invulnT > 0 && amount < 999) return; // spawn protection
    c.hp -= amount;
    c.hitFlash = 0.15;
    if (c.isPlayer) {
      sfx.hit();
      dmgFlash = Math.min(1, dmgFlash + amount / 55);
      shakeT = Math.max(shakeT, 0.35);
    }
    if (c.hp <= 0) {
      c.hp = 0;
      c.alive = false;
      spawnBurst(c.pos, '#ff9b4d', 14, 42, 3.2, 1.4, 6);
      spawnBurst(c.pos, '#ffe9a8', 8, 60, 2.2, 0.9, 0);
      spawnBurst(c.pos, '#3a3a3a', 8, 16, 4, 2.2, -3);
      if (c.isPlayer) {
        sfx.boom(0.6);
        onPlayerDeath(source);
      } else {
        score += c.isAce ? 500 : 150;
        sfx.boom(0.42);
        var idx = enemies.indexOf(c);
        if (idx >= 0) enemies.splice(idx, 1);
        scene.remove(c.node);
      }
    }
  }

  function onPlayerDeath(source) {
    phase = 'lost';
    best = Math.max(best, score);
    try { localStorage.setItem('wpa_score', String(best)); } catch (e) {}
    var ov = el('wpa-over');
    ov.style.display = 'flex';
    ov.innerHTML = '<h1>PESAWAT HANCUR</h1><div class="sub">Tertembak oleh ' + (source || 'musuh') + '</div>' +
      '<div class="sub">Skor: <b>' + score + '</b> · Gelombang: <b>' + wave + '</b></div>' +
      '<button class="wpa-btn" id="wpa-cont">▶ LANJUTKAN</button>' +
      '<button class="wpa-btn alt" id="wpa-restart">↺ MULAI DARI AWAL</button>';
    el('wpa-cont').addEventListener('click', continueRun);
    el('wpa-restart').addEventListener('click', function () { recordScore(score); startSortie(); });
  }
  function continueRun() {
    // respawn at same wave, keep score, restore HP & ammo partially
    phase = 'playing';
    el('wpa-over').style.display = 'none';
    if (player) scene.remove(player.node);
    player = makeCraft(selectedJet, { isPlayer: true, x: 0, y: 240, z: 340, yaw: 0 });
    player.hp = player.maxHp;
    player.ammoGun = R.gunAmmo;
    player.ammoAam = Math.max(player.ammoAam, 3);
    player.ammoSead = Math.max(player.ammoSead, 2);
    showHint('KEMBALI KE PERTEMPURAN!');
  }
  function loadScores() {
    try { return JSON.parse(localStorage.getItem('wpa_scores') || '[]'); } catch (e) { return []; }
  }
  function recordScore(v) {
    if (!v || v <= 0) return;
    var arr = loadScores();
    arr.push(Math.round(v));
    arr.sort(function (a, b) { return b - a; });
    arr = arr.slice(0, 5);
    try { localStorage.setItem('wpa_scores', JSON.stringify(arr)); } catch (e) {}
    renderTitleBoard();
  }
  function renderTitleBoard() {
    var n = el('wpa-toplist');
    if (!n) return;
    var arr = loadScores();
    var html = '<div class="tl-h">TOP SKOR LOKAL · REKOR ' + best + '</div>';
    if (arr.length) {
      for (var i = 0; i < arr.length; i++) {
        html += '<div class="tl-i"><span>' + (i + 1) + '.</span><b>' + arr[i] + '</b></div>';
      }
    } else {
      html += '<div class="tl-i dim"><span>—</span><span>belum ada penerbangan</span></div>';
    }
    n.innerHTML = html;
  }

  function winRun() {
    phase = 'won';
    best = Math.max(best, score);
    recordScore(score);
    try { localStorage.setItem('wpa_score', String(best)); } catch (e) {}
    var ov = el('wpa-over');
    ov.style.display = 'flex';
    ov.innerHTML = '<h1>★ MISI SELESAI ★</h1><div class="sub">Semua gelombang berhasil dilewati!</div>' +
      '<div class="sub">Skor akhir: <b>' + score + '</b> · Rekor: <b>' + best + '</b></div>' +
      '<button class="wpa-btn" id="wpa-again">↺ MAIN LAGI</button>';
    el('wpa-again').addEventListener('click', function () { startSortie(); });
  }

  function handleEnter() {
    if (phase === 'title') { phase = 'hangar'; el('wpa-title').style.display = 'none'; el('wpa-hangar').style.display = 'flex'; buildHangar(); }
    else if (phase === 'hangar') startSortie();
  }
  el('wpa-start').addEventListener('click', function () {
    phase = 'hangar';
    el('wpa-title').style.display = 'none';
    el('wpa-hangar').style.display = 'flex';
    buildHangar();
  });
  el('wpa-sortie').addEventListener('click', startSortie);
  el('wpa-mute').addEventListener('click', function () {
    muted = !muted;
    try { localStorage.setItem('wpa_mute', muted ? '1' : '0'); } catch (e) {}
    if (master) { try { master.gain.value = muted ? 0 : 0.4; } catch (e) {} }
    el('wpa-mute').textContent = muted ? '🔇' : '🔊';
  });
  el('wpa-mute').textContent = muted ? '🔇' : '🔊';

  /* 13. COMBAT — guns, lock-on, SEAD, flares */
  function acquireLock(c, wantSEAD) {
    // returns best target in cone
    craftBasis(c, _bas);
    var best = null, bestScore = 1e9;
    if (wantSEAD) {
      for (var s = 0; s < sites.length; s++) {
        var st = sites[s];
        if (!st.alive) continue;
        _t1.copy(st.pos).sub(c.pos);
        var d = _t1.length();
        if (d > R.aaRange * 1.6 || d < 60) continue;
        _t1.multiplyScalar(1 / d);
        var dot = _t1.dot(_bas.nose);
        if (dot < 0.86) continue; // ~30° cone for ground
        var sc = d - dot * 400;
        if (sc < bestScore) { bestScore = sc; best = st; }
      }
      return best;
    }
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      if (!e.alive) continue;
      _t1.copy(e.pos).sub(c.pos);
      var dist = _t1.length();
      if (dist > R.aaRange * 1.4 || dist < 40) continue;
      _t1.multiplyScalar(1 / dist);
      var dt2 = _t1.dot(_bas.nose);
      if (dt2 < 0.94) continue; // ~20° cone
      var sc2 = dist - dt2 * 500;
      if (sc2 < bestScore) { bestScore = sc2; best = e; }
    }
    return best;
  }

  function playerFire(dt) {
    var p = player;
    if (!p || !p.alive) return;
    // gun (hold)
    if (inpNow.gun && p.ammoGun > 0 && p.gunCd <= 0) {
      p.gunCd = R.gunRate;
      p.ammoGun--;
      craftBasis(p, _bas);
      var spread = 0.012;
      _t1.copy(_bas.nose).addScaledVector(_bas.right, rr(-spread, spread)).addScaledVector(_bas.up, rr(-spread, spread)).normalize();
      _t2.copy(p.pos).addScaledVector(_bas.nose, 9).addScaledVector(_bas.up, -0.6);
      spawnBullet(_t2, _t1, R.combat.gunSpeed, R.gunDamage, true, 'gun');
      spawnBurst(_t2, '#ffe27a', 1, 8, 0.8, 0.12, 0);
      sfx.gun(0.24);
      sfx.gun(0.24);
    }
    // AAM
    if (inpNow.missile && p.ammoAam > 0 && p.missileCd <= 0) {
      var tgt = p.lockTarget;
      if (tgt && tgt.alive && p.lockT >= R.aamLockTime) {
        p.ammoAam--;
        p.missileCd = 0.55;
        p.lockT = 0;
        craftBasis(p, _bas);
        _t2.copy(p.pos).addScaledVector(_bas.nose, 8).addScaledVector(_bas.up, -1.2);
        spawnMissile({
          pos: _t2, dir: _bas.nose, speed: 75, target: tgt, dmg: R.aamDamage,
          fromPlayer: true, owner: p, life: 6.5
        });
      } else { p.missileCd = 0.3; } // dry click when no lock
    }
    // SEAD
    if (inpNow.sead && p.ammoSead > 0 && p.missileCd <= 0) {
      var sg = acquireLock(p, true);
      if (sg) {
        p.ammoSead--;
        p.missileCd = 0.7;
        craftBasis(p, _bas);
        _t2.copy(p.pos).addScaledVector(_bas.nose, 8).addScaledVector(_bas.up, -1.2);
        spawnMissile({
          pos: _t2, dir: _bas.nose, speed: 85, target: sg, dmg: R.seadDamage,
          fromPlayer: true, owner: p, isSEAD: true, ir: false, life: 8
        });
      } else { p.missileCd = 0.3; }
    }
    // Flare — unlimited, 1.3s cooldown
    if (inpNow.flare && p.flareCd <= 0) {
      p.flareCd = R.flareCooldown;
      p.flareT = 1.15;
      craftBasis(p, _bas);
      for (var f = 0; f < 4; f++) {
        _t3.copy(p.pos)
          .addScaledVector(_bas.right, (f % 2 ? 1 : -1) * rr(1, 3))
          .addScaledVector(_bas.up, -rr(1, 2.5))
          .addScaledVector(_bas.nose, -rr(2, 5) - f * 1.5);
        spawnBurst(_t3, '#ffe9a8', 3, 14, 1.3, 1.5, -9);
        spawnBurst(_t3, '#ffb347', 2, 8, 1.8, 1.2, -7);
      }
      sfx.flare();
      showHint('FLARE!');
    }
  }

  function updateLock(dt) {
    var p = player;
    if (!p || !p.alive) {
      el('wpa-lockdot').style.display = 'none';
      var lt0 = el('wpa-locktxt');
      if (lt0) { lt0.textContent = '\u2014'; lt0.classList.remove('ready'); }
      return;
    }
    // manual target cycle (T / TGT): pilih musuh berikutnya dalam konas lebar
    if (inpNow.target) {
      var cyc = [];
      craftBasis(p, _bas);
      for (var ci = 0; ci < enemies.length; ci++) {
        var ce = enemies[ci];
        if (!ce.alive) continue;
        _t1.copy(ce.pos).sub(p.pos);
        var cdx = _t1.length();
        if (cdx > R.aaRange * 1.4 || cdx < 40) continue;
        _t1.multiplyScalar(1 / cdx);
        if (_t1.dot(_bas.nose) < 0.55) continue;
        cyc.push(ce);
      }
      if (cyc.length) {
        cyc.sort(function (a, b) { return a.pos.distanceToSquared(p.pos) - b.pos.distanceToSquared(p.pos); });
        var curI = cyc.indexOf(p.lockTarget);
        var nxt = cyc[(curI + 1) % cyc.length];
        if (nxt !== p.lockTarget) { p.lockTarget = nxt; p.lockT = 0; p.lockManual = true; sfx.lock(); }
      }
    }
    // keep or acquire lock on AAM target
    var t = p.lockTarget;
    if (t && (!t.alive || (t.hp !== undefined && t.hp <= 0))) { t = null; p.lockT = 0; }
    if (!t) {
      t = acquireLock(p, false);
      if (t !== p.lockTarget) { p.lockT = 0; p.lockTarget = t; p.lockManual = false; if (t) sfx.lock(); }
    } else {
      // validate still in cone
      craftBasis(p, _bas);
      _t1.copy(t.pos).sub(p.pos);
      var d = _t1.length();
      _t1.multiplyScalar(1 / Math.max(0.001, d));
      var cone = p.lockManual ? 0.55 : 0.9; // target manual (T) lebih toleran
      if (_t1.dot(_bas.nose) < cone || d > R.aaRange * 1.4 || d < 40) {
        p.lockTarget = null; p.lockT = 0; p.lockManual = false;
        var nt = acquireLock(p, false);
        if (nt) { p.lockTarget = nt; p.lockManual = false; }
      }
    }
    if (p.lockTarget) {
      p.lockT += dt;
      var ready = p.lockT >= R.aamLockTime;
      var txt = el('wpa-locktxt');
      txt.textContent = ready ? 'LOCK ✓ ' + (p.lockTarget.isAce ? '★ ' : '') + p.lockTarget.jet.name : 'LOCKING…';
      txt.classList.toggle('ready', ready);
      // project target to screen
      _t1.copy(p.lockTarget.pos).project(camera);
      var ld = el('wpa-lockdot');
      if (_t1.z < 1) {
        ld.style.display = 'block';
        ld.style.left = ((_t1.x * 0.5 + 0.5) * 100) + '%';
        ld.style.top = ((-_t1.y * 0.5 + 0.5) * 100) + '%';
        ld.classList.toggle('ready', ready);
      } else ld.style.display = 'none';
    } else {
      p.lockT = 0;
      el('wpa-locktxt').textContent = 'MENCARI…';
      el('wpa-locktxt').classList.remove('ready');
      el('wpa-lockdot').style.display = 'none';
    }
  }

  /* Enemy AI */
  function updateEnemy(e, dt) {
    if (!e.alive || !player || !player.alive) return;
    var p = player;
    e.ai.t -= dt;
    _t1.copy(p.pos).sub(e.pos);
    var dist = _t1.length();
    var toP = _t2.copy(_t1).multiplyScalar(1 / Math.max(0.001, dist));
    craftBasis(e, _bas);
    var dot = toP.dot(_bas.nose);

    // evade when player missile incoming or low hp
    var incoming = missiles.some(function (m) { return m.alive && m.target === e; });
    if (incoming || e.hp < e.maxHp * 0.3) e.ai.flarePanic = Math.max(e.ai.flarePanic, 1.4);
    e.ai.flarePanic -= dt;

    // desired direction
    var aim = _t3;
    if (e.ai.flarePanic > 0) {
      // break turn: perpendicular + dive
      aim.copy(toP).cross(_bas.up).normalize().addScaledVector(_bas.up, -0.45).normalize();
      if (e.flareCd <= 0 && incoming) {
        e.flareCd = R.combat.enemyFlareCd;
        e.flareT = 1.0;
        spawnBurst(e.pos, '#ffe9a8', 6, 14, 1.4, 1.3, -8);
      }
    } else if (dist > 420) {
      // lead pursuit
      var lead = clamp(dist / 300, 0, 2.2);
      aim.copy(p.pos).addScaledVector(p.vel, lead).sub(e.pos).normalize();
      // keep altitude band
      if (e.pos.y < 90) aim.y = Math.max(aim.y, 0.35);
      if (e.pos.y > 460) aim.y = Math.min(aim.y, -0.2);
    } else {
      // attack: aim slightly ahead of player
      aim.copy(p.pos).addScaledVector(p.vel, 0.35).sub(e.pos).normalize();
    }
    // terrain avoidance: never bury into ground / sea
    var egy = groundHeight(e.pos.x, e.pos.z);
    if (e.pos.y - egy < 70) {
      aim.y = Math.max(aim.y, 0.55);
      e.ai.flarePanic = 0; // no break-turn near ground
    }
    // city building avoidance (musuh jangan menabrak gedung)
    for (var eb2 = 0; eb2 < buildings.length; eb2++) {
      var ebd2 = buildings[eb2];
      if (Math.abs(e.pos.x - ebd2.x) < ebd2.w + 50 && Math.abs(e.pos.z - ebd2.z) < ebd2.d + 50 && e.pos.y < ebd2.h + 60) {
        aim.y = Math.max(aim.y, 0.7);
        break;
      }
    }

    // steer: compute yaw/pitch errors
    var dYaw = wrapPi(Math.atan2(-aim.x, -aim.z) - e.yaw);
    var dPitch = Math.asin(clamp(aim.y, -1, 1)) - e.pitch;
    var inp = {
      pitch: clamp(dPitch * 2.6, -1, 1),
      roll: 0, yaw: clamp(dYaw * 1.8, -1, 1),
      highG: false, gun: false, missile: false, sead: false, flare: false
    };
    // bank into the turn
    var targetRoll = clamp(-dYaw * 1.9, -1.1, 1.1);
    inp.roll = clamp((targetRoll - e.roll) * 2.4, -1, 1);
    if (e.ai.flarePanic > 0) { inp.highG = true; inp.roll = clamp((clamp(-dYaw * 2.6, -1.2, 1.2) - e.roll) * 3, -1, 1); }
    e.throttle = dist > 600 ? 1 : (dist < 220 ? 0.6 : 0.85);

    updateFlight(e, inp, dt);
    if (!e.alive) return;

    // weapons
    e.gunCd -= dt; e.missileCd -= dt; e.flareCd -= dt; e.flareT -= dt;
    craftBasis(e, _bas);
    _t1.copy(p.pos).sub(e.pos);
    var d2 = _t1.length();
    _t1.multiplyScalar(1 / Math.max(0.001, d2));
    var aimDot = _t1.dot(_bas.nose);
    if (aimDot > 0.985 && d2 < 340 && e.gunCd <= 0) {
      e.gunCd = 0.14 + rr(0, 0.1);
      var sp = 0.02;
      _t4.copy(_bas.nose).addScaledVector(_bas.right, rr(-sp, sp)).addScaledVector(_bas.up, rr(-sp, sp)).normalize();
      spawnBullet(_t3.copy(e.pos).addScaledVector(_bas.nose, 8), _t4, R.combat.enemyGunSpeed, R.enemyGunDamage, false, 'gun');
      if (player && _t3.distanceTo(player.pos) < 265) sfx.gun(0.06);
    }
    if (aimDot > 0.955 && d2 > 240 && d2 < 950 && e.missileCd <= 0 && e.ammoAam > 0) {
      // fire with lock-time style delay simulated by missileCd initial
      e.ammoAam--;
      e.missileCd = R.combat.enemyAamCooldown + rr(0, 2);
      spawnMissile({
        pos: _t3.copy(e.pos).addScaledVector(_bas.nose, 8),
        dir: _bas.nose, speed: 70, target: p, dmg: R.aamDamage,
        fromPlayer: false, owner: e, life: 7
      });
    }
  }

  /* Ground sites */
  function updateSites(dt) {
    var p = player;
    for (var i = sites.length - 1; i >= 0; i--) {
      var s = sites[i];
      if (!s.alive) { sites.splice(i, 1); continue; }
      if (!p || !p.alive) continue;
      s.cd -= dt;
      _t1.copy(p.pos).sub(s.pos);
      var d = _t1.length();
      if (s.type === 'aaa') {
        if (d < R.combat.aaaRange && s.cd <= 0 && p.pos.y > s.pos.y - 4) {
          s.burst = 5;
          s.cd = rr(1.6, 2.6);
        }
        if (s.burst > 0 && s.cd < 1.6) {
          // fire burst ticks
          if ((s.burstT || 0) <= 0) {
            s.burstT = 0.09;
            s.burst--;
            var dir = _t2.copy(p.pos).addScaledVector(p.vel, d / R.combat.aaaSpeed).sub(s.pos).normalize();
            dir.x += rr(-0.03, 0.03); dir.y += rr(-0.02, 0.03); dir.z += rr(-0.03, 0.03);
            dir.normalize();
            spawnBullet(_t3.copy(s.pos).addScaledVector(dir, 6), dir, R.combat.aaaSpeed, R.aaaDamage, false, 'aaa');
          }
          s.burstT -= dt;
        } else s.burstT = 0;
        // face player
        s.node.rotation.y = Math.atan2(-(p.pos.x - s.pos.x), -(p.pos.z - s.pos.z));
      } else { // SAM
        if (d < R.combat.samRange && d > 140 && p.pos.y > 30) {
          s.lockT += dt;
          if (s.lockT > R.combat.samLockTime && s.cd <= 0) {
            s.cd = 6 + rr(0, 2);
            s.lockT = 0;
            _t4.copy(p.pos).sub(s.pos).normalize();
            spawnMissile({
              pos: _t3.copy(s.pos).addScaledVector(_t4, 8), dir: _t4,
              speed: 60, target: p, dmg: R.samDamage, fromPlayer: false,
              owner: s, ir: true, life: 9
            });
          }
        } else s.lockT = Math.max(0, s.lockT - dt);
        s.node.rotation.y = Math.atan2(-(p.pos.x - s.pos.x), -(p.pos.z - s.pos.z));
      }
      if (s.hitFlash > 0) { s.hitFlash -= dt; }
    }
  }

  /* Missiles homing (proportional-ish) + flare decoy */
  function updateMissiles(dt) {
    for (var i = missiles.length - 1; i >= 0; i--) {
      var m = missiles[i];
      m.life -= dt;
      if (m.life <= 0) {
        if (!m.fromPlayer && m.target === player && player && player.alive && hintT <= 0) showHint('MISSILE EVADED \u2713');
        spawnBurst(m.pos, '#9a9a9a', 3, 8, 1.4, 0.7, -4); removeMissile(m); missiles.splice(i, 1); continue;
      }
      // flare decoy: player flares defeat IR missiles
      if (m.ir && !m.fromPlayer && player && player.alive && m.target === player && player.flareT > 0) {
        if (rnd() < dt * 4.5) {
          m.target = null; // seduced
          if (hintT <= 0) showHint('MISSILE EVADED \u2713');
          m.dir.x += rr(-0.6, 0.6); m.dir.y += rr(-0.3, 0.5); m.dir.z += rr(-0.6, 0.6);
          m.dir.normalize();
          spawnBurst(m.pos, '#ffe9a8', 4, 12, 1.2, 0.7, -6);
        }
      }
      // enemy AI flares vs player missiles
      if (m.ir && m.fromPlayer && m.target && m.target.flareT > 0 && !m.target.isPlayer) {
        if (rnd() < dt * 4.0) {
          m.target = null;
          m.dir.x += rr(-0.6, 0.6); m.dir.y += rr(-0.3, 0.5); m.dir.z += rr(-0.6, 0.6);
          m.dir.normalize();
        }
      }
      if (m.target && m.target.alive) {
        _t1.copy(m.target.pos);
        if (m.target.vel) _t1.addScaledVector(m.target.vel, m.isSEAD ? 0.15 : 0.32); // sites are stationary
        _t1.sub(m.pos);
        var d = _t1.length();
        _t1.multiplyScalar(1 / Math.max(0.001, d));
        var turn = (m.isSEAD ? R.combat.seadTurn : R.combat.missileTurn) * dt;
        m.dir.lerp(_t1, clamp(turn, 0, 1)).normalize();
        m.speed = Math.min(m.speed + 60 * dt, m.isSEAD ? 150 : R.missileSpeed);
      } else {
        m.speed = Math.min(m.speed + 40 * dt, R.missileSpeed * 0.8);
      }
      m.pos.addScaledVector(m.dir, m.speed * dt);
      m.smokeT -= dt;
      if (m.smokeT <= 0) { m.smokeT = 0.07; spawnBurst(m.pos, '#cfd6de', 1, 0.5, 0.5, 0.55, -1.2); }
      m.mesh.position.copy(m.pos);
      m.mesh.lookAt(_t2.copy(m.pos).add(m.dir));
      // proximity hit
      var hitT = null;
      if (m.target && m.target.alive && m.pos.distanceTo(m.target.pos) < (m.isSEAD ? 12 : 9)) hitT = m.target;
      if (!hitT && m.fromPlayer) {
        for (var e = 0; e < enemies.length; e++) {
          if (enemies[e].alive && m.pos.distanceTo(enemies[e].pos) < 9) { hitT = enemies[e]; break; }
        }
        if (!hitT) {
          for (var s = 0; s < sites.length; s++) {
            if (sites[s].alive && m.pos.distanceTo(sites[s].pos) < 12) { hitT = sites[s]; break; }
          }
        }
      }
      if (!hitT && !m.fromPlayer && player && player.alive && m.pos.distanceTo(player.pos) < 9) hitT = player;
      if (hitT) {
        if (hitT.maxHp !== undefined && hitT.node && hitT.type) {
          // site
          hitT.hp -= m.dmg;
          hitT.hitFlash = 0.2;
          spawnBurst(m.pos, '#ff9b4d', 8, 30, 2.4, 1.0, 5);
          if (hitT.hp <= 0) {
            hitT.alive = false;
            scene.remove(hitT.node);
            spawnBurst(hitT.pos, '#ff9b4d', 16, 40, 3.4, 1.5, 6);
            spawnBurst(hitT.pos, '#3a3a3a', 8, 14, 4.5, 2.4, -3);
            score += hitT.type === 'sam' ? 100 : 75;
            sfx.boom(0.38);
            sites.splice(sites.indexOf(hitT), 1);
          }
        } else {
          damageCraft(hitT, m.dmg, m.fromPlayer ? 'rudal Anda' : (m.owner && m.owner.type ? 'SAM' : 'rudal musuh'));
          spawnBurst(m.pos, '#ff9b4d', 10, 34, 2.6, 1.1, 5);
        }
        removeMissile(m);
        missiles.splice(i, 1);
        continue;
      }
      // ground crash
      if (m.pos.y < groundHeight(m.pos.x, m.pos.z)) {
        if (!m.fromPlayer && m.target === player && player && player.alive && hintT <= 0) showHint('MISSILE EVADED \u2713');
        spawnBurst(m.pos, '#8a7a5a', 6, 22, 2, 0.9, 4);
        removeMissile(m);
        missiles.splice(i, 1);
      }
    }
  }

  function updateBullets(dt) {
    for (var i = 0; i < bullets.length; i++) {
      var b = bullets[i];
      if (!b.alive) continue;
      b.life -= dt;
      if (b.life <= 0) { b.alive = false; b.mesh.visible = false; continue; }
      b.mesh.position.addScaledVector(b.vel, dt);
      var bp = b.mesh.position;
      if (bp.y < groundHeight(bp.x, bp.z)) {
        spawnBurst(bp, '#c8b060', 3, 12, 0.9, 0.5, 5);
        b.alive = false; b.mesh.visible = false;
        continue;
      }
      if (b.fromPlayer) {
        var hit = false;
        for (var e = 0; e < enemies.length; e++) {
          var en = enemies[e];
          if (en.alive && bp.distanceTo(en.pos) < 7.5) {
            damageCraft(en, b.dmg, 'meriam');
            spawnBurst(bp, '#ffd24a', 3, 16, 1.0, 0.4, 0);
            hit = true; break;
          }
        }
        if (!hit) {
          for (var s = 0; s < sites.length; s++) {
            var st = sites[s];
            if (st.alive && bp.distanceTo(st.pos) < 8) {
              st.hp -= b.dmg;
              st.hitFlash = 0.15;
              spawnBurst(bp, '#ffd24a', 3, 14, 1.0, 0.4, 0);
              if (st.hp <= 0) {
                st.alive = false;
                scene.remove(st.node);
                spawnBurst(st.pos, '#ff9b4d', 14, 36, 3.2, 1.4, 5);
                score += st.type === 'sam' ? 100 : 75;
                sfx.boom(0.38);
                sites.splice(s, 1);
              }
              hit = true; break;
            }
          }
        }
        if (hit) { b.alive = false; b.mesh.visible = false; }
      } else if (player && player.alive && bp.distanceTo(player.pos) < 7) {
        damageCraft(player, b.dmg, b.kind === 'aaa' ? 'meriam anti-pesawat (AAA)' : 'meriam musuh');
        spawnBurst(bp, '#ff6a4d', 3, 16, 1.0, 0.4, 0);
        b.alive = false; b.mesh.visible = false;
      }
    }
  }

  /* 14. CAMERA */
  var camPos = new V3(0, 240, 400);
  function updateCamera(dt) {
    if (!player) {
      // idle orbit for menus
      var t = performance.now() * 0.00012;
      camera.position.set(Math.sin(t) * 340, 190, Math.cos(t) * 340);
      camera.lookAt(0, 150, 0);
      return;
    }
    var p = player;
    var speed = p.vel.length();
    var back = _t1.copy(p.vel).normalize().multiplyScalar(-1);
    if (speed < 10) back.set(0, 0, 1);
    var desired = _t2.copy(p.pos)
      .addScaledVector(back, 26 + speed * 0.1)
      .addScaledVector(_bas.up.lengthSq() ? _bas.up : _t3.set(0, 1, 0), 7);
    // keep camera above terrain
    var gy = groundHeight(desired.x, desired.z) + 5;
    if (desired.y < gy) desired.y = gy;
    camPos.lerp(desired, clamp(4.5 * dt, 0, 1));
    camera.position.copy(camPos);
    if (shakeT > 0) {
      shakeT -= dt;
      camera.position.x += rr(-1, 1) * shakeT * 3;
      camera.position.y += rr(-1, 1) * shakeT * 3;
    }
    _t4.copy(p.pos).addScaledVector(p.vel, 0.35).add(_bas.up.lengthSq() ? _bas.up.multiplyScalar(2) : _t3.set(0, 2, 0));
    camera.lookAt(_t4);
    var wantFov = 58 + clamp((speed - 90) / 80, 0, 1) * 14 + (manual.highG || auto.highG ? 6 : 0);
    if (Math.abs(camera.fov - wantFov) > 0.1) {
      camera.fov = lerp(camera.fov, wantFov, clamp(3 * dt, 0, 1));
      camera.updateProjectionMatrix();
    }
    // sun follows player for shadows
    sun.position.set(p.pos.x + 320, p.pos.y + 520, p.pos.z + 180);
    sun.target.position.copy(p.pos);
  }

  /* 15. HUD update */
  var radarCtx = el('wpa-radar').getContext('2d');
  function updateHud() {
    if (player) {
      var hpPct = clamp(player.hp / player.maxHp, 0, 1);
      el('wpa-hpfill').style.width = (hpPct * 100) + '%';
      el('wpa-hpfill').style.background = hpPct > 0.55 ? 'linear-gradient(180deg,#6fe08a,#2f9e52)' : (hpPct > 0.25 ? 'linear-gradient(180deg,#ffd24a,#d99a1f)' : 'linear-gradient(180deg,#ff7a5c,#d9402f)');
      el('wpa-hpnum').textContent = Math.max(0, Math.ceil(player.hp));
      el('wpa-ammoGun').textContent = player.ammoGun;
      el('wpa-ammoAam').textContent = player.ammoAam;
      el('wpa-ammoSead').textContent = player.ammoSead;
      el('wpa-thrfill').style.height = Math.round(player.throttle * 100) + '%';
      el('wpa-flarefill').style.width = Math.round(clamp(1 - player.flareCd / R.flareCooldown, 0, 1) * 100) + '%';
      el('wpa-stall').style.display = player.alive && player.vel.length() < R.physics.stallSpeed ? 'block' : 'none';
    }
    el('wpa-score').textContent = score;
    // damage vignette
    dmgFlash = Math.max(0, dmgFlash - 0.02);
    el('wpa-vign').style.boxShadow = 'inset 0 0 120px rgba(255,40,20,' + (dmgFlash * 0.75).toFixed(2) + ')';
    // missile warning
    var warn = false;
    if (player && player.alive) {
      for (var i = 0; i < missiles.length; i++) {
        var m = missiles[i];
        if (m.alive && !m.fromPlayer && m.target === player && m.pos.distanceTo(player.pos) < 900) { warn = true; break; }
      }
    }
    el('wpa-warn').style.display = warn ? 'block' : 'none';
    if (warn && performance.now() - lastWarnBeep > 850) { lastWarnBeep = performance.now(); sfx.warn(); }
    // radar
    var ctx = radarCtx;
    ctx.clearRect(0, 0, 132, 132);
    ctx.save();
    ctx.translate(66, 66);
    ctx.strokeStyle = 'rgba(140,200,255,.35)';
    ctx.beginPath(); ctx.arc(0, 0, 62, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-62, 0); ctx.lineTo(62, 0); ctx.moveTo(0, -62); ctx.lineTo(0, 62); ctx.stroke();
    if (player) {
      ctx.rotate(-player.yaw);
      var range = 1200;
      var plot = function (wx, wz, color, size) {
        var dx = wx - player.pos.x, dz = wz - player.pos.z;
        // rotate world delta into player frame (nose -Z)
        var rx = dx * Math.cos(-player.yaw) - dz * Math.sin(-player.yaw);
        var rz = dx * Math.sin(-player.yaw) + dz * Math.cos(-player.yaw);
        var px = clamp(rx / range, -1, 1) * 58;
        var py = clamp(rz / range, -1, 1) * 58;
        ctx.fillStyle = color;
        ctx.fillRect(px - size / 2, py - size / 2, size, size);
      };
      for (var e = 0; e < enemies.length; e++) plot(enemies[e].pos.x, enemies[e].pos.z, '#ff5f4d', 5);
      for (var s = 0; s < sites.length; s++) plot(sites[s].pos.x, sites[s].pos.z, sites[s].type === 'sam' ? '#ffd24a' : '#9be07a', 4);
      for (var mi = 0; mi < missiles.length; mi++) {
        if (missiles[mi].alive && !missiles[mi].fromPlayer) plot(missiles[mi].pos.x, missiles[mi].pos.z, '#ff9b4d', 3);
      }
      ctx.restore();
      ctx.fillStyle = '#bfe9ff';
      ctx.beginPath();
      ctx.moveTo(66, 58); ctx.lineTo(61, 74); ctx.lineTo(71, 74);
      ctx.closePath(); ctx.fill();
    } else ctx.restore();
    if (hintT > 0) { hintT -= 1 / 60; if (hintT <= 0) el('wpa-hint').textContent = ''; }
  }

  /* 16. INPUT RESOLUTION + MAIN LOOP */
  var inpNow = { pitch: 0, roll: 0, yaw: 0, highG: false, gun: false, missile: false, sead: false, flare: false };
  var prevMissileBtn = false, prevSeadBtn = false, prevFlareBtn = false, prevTargetBtn = false;

  function resolveInput(now) {
    readKeys();
    var base = {
      pitch: manual.pitch, roll: manual.roll, yaw: manual.yaw,
      highG: manual.highG, gun: manual.gun, missile: manual.missile,
      sead: manual.sead, flare: manual.flare, target: false
    };
    // touch stick
    if (stick.active) {
      base.roll = clamp(stick.dx / 55, -1, 1);
      base.pitch = clamp(-stick.dy / 55, -1, 1);
    }
    if (touchState.gun) base.gun = true;
    if (touchState.highG) base.highG = true;
    // throttle
    var thr = manual.throttle || touchState.throttle;
    if (player && player.alive) {
      player.throttle = clamp(player.throttle + thr * 0.55 * (1 / 60), 0.25, 1);
      if (thr === 0 && player.throttle < 0.8) player.throttle = Math.min(0.8, player.throttle + 0.12 * (1 / 60)); // ease to cruise
    }
    // autopilot override (probe)
    if (auto.enabled && now - auto.stamp < 700) {
      base.pitch = auto.pitch; base.roll = auto.roll; base.yaw = auto.yaw;
      base.gun = auto.gun; base.missile = auto.missile; base.sead = auto.sead;
      base.flare = auto.flare; base.highG = auto.highG;
      if (player && player.alive) player.throttle = clamp(0.8 + auto.throttle * 0.3, 0.25, 1);
    }
    // edge-trigger buttons
    base.missile = base.missile && !prevMissileBtn;
    base.sead = base.sead && !prevSeadBtn;
    base.flare = base.flare && !prevFlareBtn;
    base.target = manual.target && !prevTargetBtn;
    prevTargetBtn = !!manual.target;
    prevMissileBtn = !!(manual.missile || (auto.enabled && now - auto.stamp < 700 && auto.missile));
    prevSeadBtn = !!(manual.sead || (auto.enabled && now - auto.stamp < 700 && auto.sead));
    prevFlareBtn = !!(manual.flare || (auto.enabled && now - auto.stamp < 700 && auto.flare));
    inpNow = base;
  }

  var last = performance.now(), fps = 60, fpsAcc = 0, fpsN = 0, hidden = false;
  document.addEventListener('visibilitychange', function () { hidden = document.hidden; });

  function frame(now) {
    requestAnimationFrame(frame);
    if (hidden) { last = now; return; }
    var dt = clamp((now - last) / 1000, 0.001, 0.05);
    last = now;
    fpsAcc += 1 / dt; fpsN++;
    if (fpsN >= 30) { fps = fpsAcc / fpsN; fpsAcc = 0; fpsN = 0; }
    // adaptive quality
    var prFloor = LOW_END ? 0.75 : 1;
    if (fps < 24 && renderer.getPixelRatio() > prFloor) renderer.setPixelRatio(prFloor);

    try {
      resolveInput(now);
      engineUpdate();
      bgmUpdate();

      if (phase === 'playing' && player) {
        player.gunCd -= dt; player.missileCd -= dt; player.flareCd -= dt; player.flareT -= dt;
        updateFlight(player, inpNow, dt);
        if (player.alive) {
          playerFire(dt);
          updateLock(dt);
          for (var i = 0; i < enemies.length; i++) updateEnemy(enemies[i], dt);
          updateSites(dt);
          updateMissiles(dt);
          updateBullets(dt);
          // wave clear
          if (enemies.length === 0 && waveDelay <= 0) waveDelay = 2.2;
          if (waveDelay > 0) {
            waveDelay -= dt;
            if (waveDelay <= 0) {
              score += 250;
              if (wave >= R.waveCount) { winRun(); }
              else { wave++; startWave(); }
            }
          }
        }
      } else if (phase !== 'playing') {
        // menus: keep idle scene alive
        updateFx(dt);
      }
      if (phase === 'playing') {
        updateFx(dt);
        // ambient water / clouds / rain
        if (waterMesh && waterBase) {
          var pos = waterMesh.geometry.attributes.position;
          var t = now * 0.001;
          for (var w = 0; w < pos.count; w++) {
            var wx = waterBase[w * 3], wz = waterBase[w * 3 + 2];
            pos.setY(w, waterBase[w * 3 + 1] + Math.sin(wx * 0.012 + t * 1.3) * waterAmp + Math.cos(wz * 0.01 + t * 0.9) * waterAmp * 0.7);
          }
          pos.needsUpdate = true;
        }
        for (var c = 0; c < cloudGroup.children.length; c++) {
          var cl = cloudGroup.children[c];
          cl.position.x += cl.userData.drift * dt;
          if (cl.position.x > 2000) cl.position.x = -2000;
        }
        if (rainLines && rainPos && player) {
          rainLines.position.copy(player.pos);
          for (var r = 0; r < rainPos.length; r += 6) {
            rainPos[r + 1] -= 340 * dt; rainPos[r + 4] -= 340 * dt;
            rainPos[r] += 60 * dt; rainPos[r + 3] += 60 * dt;
            if (rainPos[r + 1] < -60) {
              var dy = 280;
              rainPos[r + 1] += dy; rainPos[r + 4] += dy;
              rainPos[r] = rr(-260, 260); rainPos[r + 3] = rainPos[r] + 1.5;
              rainPos[r + 2] = rr(-260, 260); rainPos[r + 5] = rainPos[r + 2] + 2;
            }
          }
          rainLines.geometry.attributes.position.needsUpdate = true;
        }
        // lightning (storm)
        if (biome.rain) {
          lightningT -= dt;
          if (lightningT <= 0) { lightningT = rr(3, 7); lightningFlash = 0.5; }
          if (lightningFlash > 0) {
            lightningFlash -= dt * 2.4;
            hemi.intensity = 0.6 + Math.max(0, lightningFlash) * 3.4;
          }
        }
        updateHud();
      }
      updateCamera(dt);
      sky.position.copy(camera.position);
      sunSprite.position.copy(camera.position).addScaledVector(SUN_DIR, 3200);
      sunSprite.material.opacity = biome.night ? 0.3 : (biome.key === 'storm' ? 0.12 : 0.95);
      sunSprite.material.color.set(biome.night ? '#d5e2ff' : '#fff6cf');
      renderer.render(scene, camera);
    } catch (err) {
      reportError('frame: ' + (err && err.message || err));
      // keep the loop alive (resilient frame)
    }
  }

  /* touch wiring */
  (function wireTouch() {
    var zone = el('wpa-stickzone'), base = el('wpa-stickbase'), knob = el('wpa-stickknob');
    function pos(e) { return e.touches ? e.touches[0] : e; }
    zone.addEventListener('pointerdown', function (e) {
      stick.active = true; stick.id = e.pointerId;
      stick.ox = e.clientX; stick.oy = e.clientY; stick.dx = 0; stick.dy = 0;
      base.style.display = knob.style.display = 'block';
      base.style.left = (e.clientX - 55) + 'px'; base.style.top = (e.clientY - 55) + 'px';
      knob.style.left = (e.clientX - 23) + 'px'; knob.style.top = (e.clientY - 23) + 'px';
      zone.setPointerCapture(e.pointerId);
    });
    zone.addEventListener('pointermove', function (e) {
      if (!stick.active || e.pointerId !== stick.id) return;
      stick.dx = clamp(e.clientX - stick.ox, -60, 60);
      stick.dy = clamp(e.clientY - stick.oy, -60, 60);
      knob.style.left = (stick.ox + stick.dx - 23) + 'px';
      knob.style.top = (stick.oy + stick.dy - 23) + 'px';
    });
    function endStick(e) {
      if (e.pointerId !== stick.id) return;
      stick.active = false; stick.dx = 0; stick.dy = 0;
      base.style.display = knob.style.display = 'none';
    }
    zone.addEventListener('pointerup', endStick);
    zone.addEventListener('pointercancel', endStick);
    function hold(id, field) {
      var b = el(id);
      b.addEventListener('pointerdown', function (e) { e.preventDefault(); touchState[field] = true; b.classList.add('on'); b.setPointerCapture(e.pointerId); });
      b.addEventListener('pointerup', function () { touchState[field] = false; b.classList.remove('on'); });
      b.addEventListener('pointercancel', function () { touchState[field] = false; b.classList.remove('on'); });
    }
    hold('wpa-bGun', 'gun');
    hold('wpa-bG', 'highG');
    function tapBtn(id, fn) {
      var b = el(id);
      b.addEventListener('pointerdown', function (e) { e.preventDefault(); fn(true); b.classList.add('on'); });
      b.addEventListener('pointerup', function () { fn(false); b.classList.remove('on'); });
      b.addEventListener('pointercancel', function () { fn(false); b.classList.remove('on'); });
    }
    tapBtn('wpa-bMis', function (v) { manual.missile = v; });
    tapBtn('wpa-bSead', function (v) { manual.sead = v; });
    tapBtn('wpa-bFlare', function (v) { manual.flare = v; });
    tapBtn('wpa-bTgt', function (v) { manual.target = v; });
    // hide touch chrome on desktop
    if (!isCoarse) {
      ['wpa-bGun', 'wpa-bMis', 'wpa-bSead', 'wpa-bFlare', 'wpa-bG', 'wpa-bTgt', 'wpa-stickzone'].forEach(function (id) {
        var n = el(id); if (n) n.style.display = 'none';
      });
    }
    el('wpa-hint').textContent = isCoarse
      ? 'Stick kiri = pitch/roll · tombol kanan: GUN / AAM / FLARE / Hi-G'
      : '↑↓ pitch · ←→ roll · Q/E rudder · W/S throttle (Shift/Ctrl juga) · Space gun · X AAM · C SEAD · F flare · G Hi-G';
  })();

  /* 17. HOST CONTRACT: renders, state, autoplay */
  function renderSlots(size) {
    var out = {};
    Object.keys(FACTORIES).forEach(function (slot) {
      if (!SLOTS[slot] || customArt(slot)) return;
      try {
        var st = new THREE.Scene();
        st.add(new THREE.HemisphereLight('#c9d2ff', '#5b4434', 1.6));
        var key = new THREE.DirectionalLight('#ffe2c4', 2.2);
        key.position.set(-4, 6, 5);
        st.add(key);
        var model = FACTORIES[slot]();
        st.add(model);
        var b = new THREE.Box3().setFromObject(model), center = b.getCenter(new V3()), extent = b.getSize(new V3());
        var cam = new THREE.PerspectiveCamera(30, 1, 0.1, 500);
        var distance = Math.max(extent.x, extent.y, extent.z) / (2 * Math.tan(15 * Math.PI / 180)) * 1.22;
        cam.position.copy(center).add(new V3(0.6, 0.5, 1.05).normalize().multiplyScalar(distance));
        cam.lookAt(center);
        renderer.render(st, cam);
        out[slot] = renderer.domElement.toDataURL('image/png');
        model.traverse(function (n) { if (n.geometry && n.geometry !== sharedBox && n.geometry !== sharedWedge) n.geometry.dispose(); });
      } catch (e) { /* slot preview optional */ }
    });
    return out;
  }
  window.__renderSlots = renderSlots;
  setTimeout(function () {
    if (!parentWindow) return;
    try { post({ type: 'renders', renders: renderSlots(256) }); } catch (error) { reportError('character renders failed: ' + (error && error.message || error)); }
  }, 400);

  window.__gameState = function () {
    return {
      phase: phase, wave: wave, biome: biome.key, score: score, best: best,
      hp: player ? Math.round(player.hp) : 0,
      hpMax: player ? player.maxHp : 0,
      speed: player ? Math.round(player.vel.length()) : 0,
      alt: player ? Math.round(player.pos.y) : 0,
      weapons: player ? {
        gun: player.ammoGun, aam: player.ammoAam, sead: player.ammoSead,
        flareCd: Math.round(player.flareCd * 100) / 100,
        lock: player.lockTarget ? Math.round(player.lockT * 100) / 100 : -1
      } : null,
      player: player ? {
        x: Math.round(player.pos.x * 10) / 10, y: Math.round(player.pos.y * 10) / 10, z: Math.round(player.pos.z * 10) / 10,
        vx: Math.round(player.vel.x * 10) / 10, vy: Math.round(player.vel.y * 10) / 10, vz: Math.round(player.vel.z * 10) / 10,
        yaw: Math.round(player.yaw * 100) / 100, pitch: Math.round(player.pitch * 100) / 100, roll: Math.round(player.roll * 100) / 100
      } : null,
      enemies: enemies.map(function (e) {
        return { x: Math.round(e.pos.x), y: Math.round(e.pos.y), z: Math.round(e.pos.z), hp: e.hp, jet: e.jet.key, ace: !!e.isAce };
      }),
      sites: sites.map(function (s) { return { x: Math.round(s.pos.x), y: Math.round(s.pos.y), z: Math.round(s.pos.z), type: s.type, hp: s.hp }; }),
      incoming: missiles.filter(function (m) { return m.alive && !m.fromPlayer && m.target === player; }).map(function (m) {
        return { d: Math.round(m.pos.distanceTo(player.pos)) };
      }),
      playerMissiles: missiles.filter(function (m) { return m.alive && m.fromPlayer; }).length,
      fps: Math.round(fps), renderer: 'webgl', lowEnd: LOW_END
    };
  };

  window.__autoplay = function (state) {
    auto.enabled = false;
    if (!state || phase !== 'playing' || !player || !player.alive) return;
    auto.enabled = true;
    auto.stamp = performance.now();
    auto.pitch = 0; auto.roll = 0; auto.yaw = 0; auto.throttle = 0;
    auto.gun = false; auto.missile = false; auto.sead = false; auto.flare = false; auto.highG = false;

    var p = player;
    // 1) flare when missile close
    var danger = null, dd = 1e9;
    for (var i = 0; i < missiles.length; i++) {
      var m = missiles[i];
      if (m.alive && !m.fromPlayer && m.target === p) {
        var d = m.pos.distanceTo(p.pos);
        if (d < dd) { dd = d; danger = m; }
      }
    }
    if (danger && dd < 750 && p.flareCd <= 0) auto.flare = true;
    if (danger && dd < 500) auto.highG = true;

    // 2) pick target: nearest enemy, else site (SEAD)
    var tgt = null, bestD = 1e9;
    for (var e = 0; e < enemies.length; e++) {
      var en = enemies[e];
      if (!en.alive) continue;
      var d2 = en.pos.distanceTo(p.pos);
      if (d2 < bestD) { bestD = d2; tgt = en; }
    }
    var useSead = false;
    if (!tgt) {
      for (var s = 0; s < sites.length; s++) {
        var st = sites[s];
        if (!st.alive) continue;
        var d3 = st.pos.distanceTo(p.pos);
        if (d3 < bestD) { bestD = d3; tgt = st; useSead = true; }
      }
    }
    if (tgt) {
      craftBasis(p, _bas);
      _t1.copy(tgt.pos);
      if (!useSead) _t1.addScaledVector(tgt.vel || _t2.set(0, 0, 0), clamp(bestD / 340, 0, 1.6));
      _t1.sub(p.pos);
      var dist = _t1.length();
      _t1.multiplyScalar(1 / Math.max(0.001, dist));
      var dYaw = wrapPi(Math.atan2(-_t1.x, -_t1.z) - p.yaw);
      var dPitch = Math.asin(clamp(_t1.y, -1, 1)) - p.pitch;
      auto.pitch = clamp(dPitch * 3.0, -1, 1);
      auto.roll = clamp((clamp(-dYaw * 2.0, -1.15, 1.15) - p.roll) * 2.6, -1, 1);
      auto.yaw = clamp(dYaw * 1.6, -1, 1);
      var aimDot = _t1.dot(_bas.nose);
      if (!useSead && aimDot > 0.975 && dist < 380) auto.gun = true;
      if (!useSead && aimDot > 0.95 && dist > 160 && dist < 900 && p.lockTarget === tgt && p.lockT >= R.aamLockTime && p.ammoAam > 0) auto.missile = true;
      if (useSead && aimDot > 0.9 && dist < 1400 && p.ammoSead > 0) auto.sead = true;
      if (bestD < 160) auto.highG = true;
    } else {
      // patrol: gentle turn
      auto.roll = clamp(-p.roll * 2, -1, 1);
      auto.pitch = p.pos.y > 350 ? -0.25 : (p.pos.y < 120 ? 0.35 : 0);
    }
    // 3) terrain avoidance — level wings first, then pull up hard
    var gy = groundHeight(p.pos.x, p.pos.z);
    var agl = p.pos.y - gy;
    if (agl < 110) {
      auto.roll = clamp(-p.roll * 3, -1, 1);   // wings level
      auto.yaw = 0;
      auto.pitch = agl < 60 ? 1 : Math.max(auto.pitch, 0.7);
      auto.throttle = 1;
      auto.highG = false; // high-G near ground bleeds the speed you need to climb
      if (p.vel.length() < 75) auto.pitch = Math.max(auto.pitch, 0.5);
    }
    // buildings ahead?
    var ahead = _t2.copy(p.vel).normalize().multiplyScalar(120).add(p.pos);
    for (var b = 0; b < buildings.length; b++) {
      var bb = buildings[b];
      if (Math.abs(ahead.x - bb.x) < bb.w + 20 && Math.abs(ahead.z - bb.z) < bb.d + 20 && ahead.y < bb.h + 25) {
        auto.pitch = 0.8; auto.highG = true; break;
      }
    }
    // 4) speed management
    var spd = p.vel.length();
    auto.throttle = spd < 100 ? 1 : (spd > 145 ? -1 : 0);
  };

  /* boot */
  loadExtraModels();
  buildBiome('sea');
  try { best = parseInt(localStorage.getItem('wpa_score') || '0', 10) || 0; } catch (e) {}
  renderTitleBoard();
  requestAnimationFrame(frame);
})();
