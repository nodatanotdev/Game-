/* Skuadron Badai — carrier-based fighter shooter. Vanilla JS, one classic
 * script. The page defines window.GAME = {title, rules, slots, assets}.
 *
 * phase (host-visible): title -> playing -> won / lost.
 * stage (internal, while playing): takeoff (land runway) -> combat (over
 * land->sea) -> landing (carrier approach).
 * Reference art: F/A-18 top-down photos + aerial carrier flight-deck photos. */
(function () {
  'use strict';

  /* 1. SETUP */
  var GAME = (typeof window !== 'undefined' && window.GAME) || {};

  var DEFAULTS = {
    duration: 70,
    hearts: 3,
    jetSpeed: 360,
    jetSize: 96,
    scrollSpeed: 300,
    fireInterval: 0.15,
    bulletSpeed: 760,
    enemyBulletSpeed: 330,
    fighterHp: 2,
    gunshipHp: 6,
    bomberHp: 14,
    spawnEvery: 1.4,
    maxEnemies: 7,
    pickupSize: 62,
    fighterSize: 76,
    gunshipSize: 104,
    bomberSize: 136,
    fortressHp: 40,
    fortressSize: 200,
    bossAtTime: 22,
    shieldSeconds: 7,
    landingTime: 25,
    takeoffTime: 4.5
  };

  function num(v, fallback) { var n = Number(v); return isFinite(n) ? n : fallback; }

  /* 2. RULES — flat numeric whitelist matching game.json */
  var R = (function (rules) {
    var out = {}, key;
    for (key in DEFAULTS) out[key] = num(rules && rules[key], DEFAULTS[key]);
    out.duration = Math.max(5, out.duration);
    out.takeoffTime = Math.max(1, out.takeoffTime);
    out.landingTime = Math.max(8, out.landingTime);
    return out;
  })(GAME.rules || {});

  var canvas = document.getElementById('game');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'game';
    canvas.tabIndex = 0;
    canvas.style.display = 'block';
    canvas.style.width = '100vw';
    canvas.style.height = '100vh';
    canvas.style.touchAction = 'none';
    canvas.style.webkitTapHighlightColor = 'transparent';
    canvas.style.outline = 'none';
    canvas.style.background = '#000';
    (document.body || document.documentElement).appendChild(canvas);
  }
  var ctx = canvas.getContext('2d');

  var ASSETS = GAME.assets || {};
  var SLOTS = GAME.slots || {};
  var TITLE = GAME.title || 'Skuadron Badai';

  var TAU = Math.PI * 2;
  var clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };
  var rand = function (a, b) { return a + Math.random() * (b - a); };
  function hash(n) { var v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); }

  // Fixed portrait world, letterboxed on any screen.
  var world = { w: 720, h: 1280 };
  var dpr = 1, fitScale = 1, ox = 0, oy = 0;

  var LAND_END = 3200;    // terrain coordinate where land ends
  var COAST_END = 3560;   // end of the sand band
  var CELL = 160;         // terrain cell height

  /* 3. STATE */
  var phase = 'title';    // title | playing | won | lost (host-visible)
  var stage = 'takeoff';  // takeoff | combat | landing (internal while playing)
  var timeLeft = R.duration;
  var elapsed = 0;
  var score = 0;
  var hearts = R.hearts;
  var invuln = 0;
  var shake = 0;
  var paused = false;
  var muted = false;
  var restartGuard = 0;

  var gunLevel = 1;
  var level = 1;           // sortie number (1 = day, 2+ = harder, night)
  var night = false;
  var shieldT = 0;         // seconds of shield remaining
  var bossSpawned = false;
  var wonT = 0;            // countdown in 'won' before the next sortie starts
  var fireTimer = 0;
  var scroll = 0;
  var scrollSpeed = 0;
  var takeoffT = 0;
  var spawnTimer = 2;
  var bomberClock = 18;
  var landingTimer = R.landingTime;
  var touchdownT = -1;
  var perfectLanding = false;
  var landingBannerDone = false;
  var banner = null;      // { text, life, max }

  var jet = { x: 360, y: 1050, vx: 0, vy: 0, tilt: 0, onGround: true };
  var carrier = { x: 360, y: -360, ty: 238, settled: false };
  var enemies = [], bullets = [], ebullets = [], pickups = [], particles = [], floaters = [];
  var joystick = null;
  var keys = Object.create(null);
  var auto = { up: false, down: false, left: false, right: false };
  var animT = 0;           // wall-clock animation timer for blinking lights

  /* 4. ASSETS */
  var images = {};
  var loading = {};
  var KEYS = ['jet', 'fighter', 'gunship', 'bomber', 'pickup', 'carrier', 'ocean'];
  KEYS.forEach(function (k) { images[k] = null; loading[k] = false; });

  function customArt(key) { return !!(SLOTS[key] && SLOTS[key].custom && ASSETS[key]); }

  function loadImage(key, url) {
    if (!url) return;
    var img = new Image();
    loading[key] = true;
    img.onload = function () { images[key] = img; loading[key] = false; assetsReady++; imageSettled(); };
    img.onerror = function () { loading[key] = false; assetsReady++; imageSettled(); };
    img.src = url;
  }

  /* 5. AUDIO */
  var audio = null;
  function ensureAudio() {
    if (audio) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audio = new AC();
      if (audio.state === 'suspended') { var p = audio.resume(); if (p && p.catch) p.catch(function () {}); }
    } catch (e) { audio = null; }
  }
  function tone(freq, dur, type, vol, slide) {
    if (!audio || muted) return;
    try {
      var t0 = audio.currentTime;
      var osc = audio.createOscillator();
      var gain = audio.createGain();
      osc.type = type || 'square';
      osc.frequency.setValueAtTime(freq, t0);
      if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t0 + dur);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(vol || 0.08, t0 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain); gain.connect(audio.destination);
      osc.start(t0); osc.stop(t0 + dur + 0.02);
    } catch (e) { /* never throw */ }
  }
  var sfx = {
    shoot: function () { tone(1100, 0.05, 'square', 0.022, 700); },
    boom: function () { tone(170, 0.28, 'sawtooth', 0.09, 50); },
    bigboom: function () { tone(120, 0.5, 'sawtooth', 0.12, 36); },
    pickup: function () { tone(980, 0.09, 'sine', 0.06, 1500); },
    hurt: function () { tone(200, 0.25, 'sawtooth', 0.1, 70); },
    thud: function () { tone(90, 0.18, 'square', 0.12, 50); },
    airborne: function () { tone(520, 0.1, 'sine', 0.07); setTimeout(function () { tone(780, 0.14, 'sine', 0.07); }, 100); },
    win: function () { tone(660, 0.12, 'sine', 0.07); setTimeout(function () { tone(880, 0.12, 'sine', 0.07); }, 120); setTimeout(function () { tone(1100, 0.2, 'sine', 0.08); }, 240); },
    lose: function () { tone(320, 0.4, 'sawtooth', 0.09, 70); }
  };

  /* 6. INPUT */
  var MOVE_KEYS = ['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd'];
  var combat = function () { return phase === 'playing'; };

  document.addEventListener('keydown', function (e) {
    ensureAudio();
    var lower = (e.key || '').toLowerCase();
    if (lower === 'arrowup' || lower === 'arrowdown' || lower === 'arrowleft' || lower === 'arrowright' ||
        lower === ' ' || lower === 'spacebar' || lower === 'tab') {
      e.preventDefault();
    }
    if (lower === 'm') { muted = !muted; return; }
    if ((lower === 'p' || lower === 'escape') && combat()) { paused = !paused; return; }
    if (phase === 'title') { startGame(); return; }
    if (phase === 'won' || phase === 'lost') {
      if (restartGuard <= 0) startGame();
      return;
    }
    if (MOVE_KEYS.indexOf(lower) >= 0) keys[lower] = true;
  });
  document.addEventListener('keyup', function (e) {
    var lower = (e.key || '').toLowerCase();
    if (MOVE_KEYS.indexOf(lower) >= 0) keys[lower] = false;
  });

  function startGame() {
    phase = 'playing';
    stage = 'takeoff';
    takeoffT = 0;
    timeLeft = R.duration;
    elapsed = 0;
    score = 0;
    hearts = R.hearts;
    invuln = 0;
    shake = 0;
    paused = false;
    restartGuard = 0;
    gunLevel = 1;
    level = 1;
    night = false;
    shieldT = 0;
    bossSpawned = false;
    wonT = 0;
    fireTimer = 0.4;
    scroll = 0;
    scrollSpeed = 0;
    spawnTimer = 1.2;
    bomberClock = 18;
    landingTimer = R.landingTime;
    touchdownT = -1;
    perfectLanding = false;
    landingBannerDone = false;
    banner = null;
    jet = { x: 360, y: 1050, vx: 0, vy: 0, tilt: 0, onGround: true };
    carrier = { x: 360, y: -360, ty: 238, settled: false };
    enemies.length = 0; bullets.length = 0; ebullets.length = 0;
    pickups.length = 0; particles.length = 0; floaters.length = 0;
    showBanner('LEPAS LANDAS!', 2.2);
    emitPhase();
  }

  function endGame(won) {
    phase = won ? 'won' : 'lost';
    paused = false;
    joystick = null;
    restartGuard = 0.6;
    if (won) { wonT = 2.2; sfx.win(); } else sfx.lose();
    emitPhase();
  }

  /* Successful mission -> next sortie: harder, night from sortie 2 onward. */
  function startNextLevel() {
    level++;
    night = level >= 2;
    hearts = Math.min(R.hearts, hearts + 1);
    phase = 'playing';
    stage = 'takeoff';
    takeoffT = 0;
    timeLeft = R.duration;
    elapsed = 0;
    invuln = 0;
    shieldT = 0;
    bossSpawned = false;
    fireTimer = 0.4;
    spawnTimer = 1.2;
    bomberClock = 18;
    landingTimer = R.landingTime;
    touchdownT = -1;
    perfectLanding = false;
    landingBannerDone = false;
    banner = null;
    jet = { x: 360, y: 1050, vx: 0, vy: 0, tilt: 0, onGround: true };
    carrier = { x: 360, y: -360, ty: 238, settled: false };
    enemies.length = 0; bullets.length = 0; ebullets.length = 0;
    pickups.length = 0; particles.length = 0; floaters.length = 0;
    showBanner('SORTIE ' + level + (night ? ' \u2014 MISI MALAM' : ''), 2.6);
    emitPhase();
  }

  function enterLanding() {
    stage = 'landing';
    enemies.length = 0; bullets.length = 0; ebullets.length = 0; pickups.length = 0;
    landingTimer = R.landingTime;
    jet.vy = Math.min(jet.vy, 60);
    showBanner('KAPAL INDUK DI DEPAN!', 3);
    sfx.airborne();
    emitPhase();
  }

  function showBanner(text, life) { banner = { text: text, life: life, max: life }; }

  /* 7. SPAWNING */
  function spawnEnemy() {
    if (enemies.length >= R.maxEnemies) return;
    var p = 1 - timeLeft / R.duration;             // 0..1 difficulty progress
    var lv = level - 1;
    var spd = 1 + lv * 0.16;
    var roll = Math.random();
    var type = roll < 0.62 ? 'fighter' : 'gunship';
    var e = { type: type, x: 0, y: -80, t: rand(0, TAU), fireT: rand(1.2, 2.4), hurt: 0 };
    if (type === 'fighter') {
      e.hp = R.fighterHp + lv;
      e.size = R.fighterSize;
      e.vy = (190 + p * 130) * spd;
      e.baseX = rand(60, 660);
      e.amp = rand(30, 110);
      e.swf = rand(1.2, 2.4);
      e.score = 100;
    } else {
      e.hp = R.gunshipHp + lv * 2;
      e.size = R.gunshipSize;
      e.vy = 80 * spd;
      e.baseX = rand(90, 630);
      e.amp = rand(10, 30);
      e.swf = rand(0.5, 0.9);
      e.fireT = rand(1.4, 2.2);
      e.burst = 0;
      e.score = 250;
    }
    e.x = e.baseX;
    enemies.push(e);
  }

  function spawnBomber() {
    if (enemies.length >= R.maxEnemies + 2) return;
    enemies.push({
      type: 'bomber', x: rand(160, 560), y: -110, baseX: 0, amp: 0, swf: 0,
      hp: R.bomberHp, size: R.bomberSize, vy: 52, t: 0,
      fireT: 1.6, hurt: 0, score: 600
    });
    showBanner('BOMBER BERAT MENDEKAT!', 2);
  }

  function spawnFortress() {
    var hp = R.fortressHp + (level - 1) * 16;
    enemies.push({
      type: 'fortress', x: 360, y: -170, baseX: 360, amp: 120, swf: 0.35,
      hp: hp, maxHp: hp, size: R.fortressSize, vy: 44, t: 0,
      fireT: 2.4, hurt: 0, score: 1500, hold: false, burst: 0, burstT: 0
    });
    showBanner('BENTENG TERBANG MENDEKAT!', 2.8);
    sfx.bigboom();
  }

  function dropPickup(x, y, force) {
    var roll = Math.random();
    var kind = 'coin';
    if (force) kind = force;
    else if (roll < 0.25 && gunLevel < 3) kind = 'gun';
    else if (roll < 0.45 && hearts < R.hearts) kind = 'repair';
    pickups.push({ x: x, y: y, vy: 60, kind: kind, age: 0 });
  }

  function addParticles(x, y, color, n, speed) {
    for (var i = 0; i < n; i++) {
      var a = rand(0, TAU);
      var sp = rand(30, speed || 170);
      particles.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: rand(0.3, 0.8), age: 0, color: color, r: rand(2, 6) });
    }
  }
  function addFloater(x, y, text, color) {
    floaters.push({ x: x, y: y, text: text, color: color || '#ffffff', age: 0, life: 1 });
  }

  function explode(e) {
    var big = e.type === 'bomber' || e.type === 'fortress';
    addParticles(e.x, e.y, '#ff9c4a', big ? 34 : 16, big ? 260 : 180);
    addParticles(e.x, e.y, '#3a3f46', big ? 20 : 10, 140);
    score += e.score;
    addFloater(e.x, e.y, '+' + e.score, '#ffd66b');
    if (big) { shake = 0.5; sfx.bigboom(); } else sfx.boom();
    if (e.type === 'fortress') {
      // The fortress always pays out a shield and a gun upgrade.
      dropPickup(e.x - 44, e.y, 'shield');
      dropPickup(e.x + 44, e.y, 'gun');
    } else if (big || Math.random() < 0.4) {
      dropPickup(e.x, e.y, big && Math.random() < 0.5 ? 'gun' : null);
    }
  }

  function killEnemy(i) {
    var e = enemies[i];
    enemies.splice(i, 1);
    explode(e);
  }

  function hurtJet() {
    if (invuln > 0 || shieldT > 0) return;
    hearts--;
    invuln = 1.4;
    shake = 0.4;
    sfx.hurt();
    addParticles(jet.x, jet.y, '#ff8a6e', 14, 200);
    if (hearts <= 0) {
      hearts = 0;
      addParticles(jet.x, jet.y, '#ffcf5e', 30, 280);
      sfx.bigboom();
      endGame(false);
    }
  }

  function resetApproach(message) {
    jet.y = 1005;
    jet.x = clamp(jet.x, 90, 630);
    jet.vy = 0;
    jet.vx = 0;
    invuln = 1;
    touchdownT = -1;
    if (message) showBanner(message, 2);
  }

  function crashIntoSea(message) {
    addParticles(jet.x, jet.y, '#cfeaf5', 20, 200);
    sfx.hurt();
    hearts--;
    if (hearts <= 0) { hearts = 0; endGame(false); return; }
    resetApproach(message);
  }

  /* 8. MOVEMENT + FIRING */
  function readInput() {
    var mx = 0, my = 0;
    if (keys['arrowleft'] || keys['a'] || auto.left) mx -= 1;
    if (keys['arrowright'] || keys['d'] || auto.right) mx += 1;
    if (keys['arrowup'] || keys['w'] || auto.up) my -= 1;
    if (keys['arrowdown'] || keys['s'] || auto.down) my += 1;
    if (joystick) {
      var jd = Math.sqrt(joystick.dx * joystick.dx + joystick.dy * joystick.dy);
      if (jd > 10) {
        var jp = clamp((jd - 10) / 60, 0, 1);
        mx += (joystick.dx / jd) * jp;
        my += (joystick.dy / jd) * jp;
      }
    }
    var ml = Math.sqrt(mx * mx + my * my);
    if (ml > 1) { mx /= ml; my /= ml; }
    return { mx: mx, my: my };
  }

  function moveJet(dt, speedScale) {
    var input = readInput();
    var speed = R.jetSpeed * (speedScale || 1);
    if (stage === 'landing') {
      // Physical vertical speed: throttle input accelerates, release decays + gentle sink.
      var targetVy = input.my * speed;
      jet.vy += (targetVy - jet.vy) * Math.min(1, dt * 3.2);
      if (input.my === 0 && !jet.onGround) jet.vy += 34 * dt;
      jet.vx = input.mx * speed * 0.9;
      jet.tilt += ((input.mx * 0.2) - jet.tilt) * Math.min(1, dt * 6);
    } else {
      jet.vx = input.mx * speed;
      jet.vy = input.my * speed;
      jet.tilt += ((input.mx * 0.22) - jet.tilt) * Math.min(1, dt * 6);
    }
    jet.x += jet.vx * dt;
    jet.y += jet.vy * dt;
    jet.x = clamp(jet.x, 42, world.w - 42);
    jet.y = clamp(jet.y, 150, world.h - 100);
  }

  function fire(dt) {
    fireTimer -= dt;
    if (fireTimer > 0) return;
    fireTimer = R.fireInterval;
    var y = jet.y - R.jetSize * 0.45;
    if (gunLevel === 1) {
      bullets.push({ x: jet.x, y: y, vx: 0, vy: -R.bulletSpeed });
    } else if (gunLevel === 2) {
      bullets.push({ x: jet.x - 16, y: y, vx: 0, vy: -R.bulletSpeed });
      bullets.push({ x: jet.x + 16, y: y, vx: 0, vy: -R.bulletSpeed });
    } else {
      bullets.push({ x: jet.x, y: y, vx: 0, vy: -R.bulletSpeed });
      bullets.push({ x: jet.x - 18, y: y + 8, vx: -90, vy: -R.bulletSpeed });
      bullets.push({ x: jet.x + 18, y: y + 8, vx: 90, vy: -R.bulletSpeed });
    }
    addParticles(jet.x, y - 6, '#ffe08a', 2, 60);
    sfx.shoot();
  }

  /* 9. UPDATE */
  function update(dt) {
    if (restartGuard > 0) restartGuard -= dt;
    updateParticles(dt);
    updateFloaters(dt);
    if (banner) { banner.life -= dt; if (banner.life <= 0) banner = null; }
    if (shieldT > 0) shieldT = Math.max(0, shieldT - dt);
    if (phase === 'won') { wonT -= dt; if (wonT <= 0) startNextLevel(); return; }
    if (phase === 'title' || phase === 'lost') return;

    if (stage === 'takeoff') updateTakeoff(dt);
    else if (stage === 'combat') updatePlaying(dt);
    else if (stage === 'landing') updateLanding(dt);
  }

  function updateTakeoff(dt) {
    takeoffT += dt;
    var p = clamp(takeoffT / R.takeoffTime, 0, 1);
    var groundSpeed = R.scrollSpeed * (1 - (1 - p) * (1 - p));
    scroll += groundSpeed * dt;
    jet.y = 1050 - 250 * p * p;
    jet.tilt = 0;
    // Rubber smoke behind the wheels.
    if (Math.random() < 0.5) addParticles(jet.x + rand(-14, 14), jet.y + 44, '#cfc9bd', 1, 40);
    if (takeoffT >= R.takeoffTime) {
      stage = 'combat';
      jet.onGround = false;
      jet.vy = -160;
      elapsed = 0;
      invuln = 1.2;
      showBanner('AIRBORNE \u2014 BERTEMPU!', 2.4);
      sfx.airborne();
      emitPhase();
    }
  }

  function updatePlaying(dt) {
    elapsed += dt;
    timeLeft -= dt;
    if (timeLeft <= 0) { timeLeft = 0; enterLanding(); return; }

    scrollSpeed = R.scrollSpeed + 130 * Math.min(1, elapsed / 50);
    scroll += scrollSpeed * dt;

    moveJet(dt, 1);
    fire(dt);

    if (invuln > 0) invuln -= dt;
    if (shake > 0) shake -= dt;

    // Contrail.
    if (Math.random() < 0.6) particles.push({ x: jet.x + rand(-8, 8), y: jet.y + R.jetSize * 0.5, vx: 0, vy: 60, life: 0.5, age: 0, color: 'rgba(255,255,255,0.5)', r: rand(2, 4) });

    // Spawning.
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawnEnemy();
      spawnTimer = Math.max(0.95, R.spawnEvery - 0.6 * Math.min(1, elapsed / 50));
    }
    bomberClock -= dt;
    if (bomberClock <= 0) {
      var hasBomber = false;
      for (var b = 0; b < enemies.length; b++) if (enemies[b].type === 'bomber') hasBomber = true;
      if (!hasBomber) spawnBomber();
      bomberClock = 22;
    }
    // The flying fortress arrives near the end of every sortie.
    if (!bossSpawned && timeLeft <= R.bossAtTime) {
      spawnFortress();
      bossSpawned = true;
    }

    updateEnemies(dt);
    updateBullets(dt);
    updateEbullets(dt);
    updatePickups(dt);
    collide(dt);
  }

  function updateEnemies(dt) {
    var drift = scrollSpeed * 0.4;
    var rate = 1 + (level - 1) * 0.12;
    for (var i = enemies.length - 1; i >= 0; i--) {
      var e = enemies[i];
      e.t += dt;
      if (e.hurt > 0) e.hurt -= dt;
      e.y += (e.vy + drift) * dt;
      if (e.type === 'fighter') {
        e.baseX += clamp(jet.x - e.baseX, -46, 46) * dt * 0.7;
        e.x = e.baseX + Math.sin(e.t * e.swf) * e.amp;
        e.fireT -= dt;
        if (e.fireT <= 0 && e.y > 40 && e.y < 940) {
          fireAimed(e, 0);
          e.fireT = rand(2.0, 3.2) / rate;
        }
      } else if (e.type === 'gunship') {
        e.baseX += clamp(jet.x - e.baseX, -30, 30) * dt * 0.5;
        e.x = e.baseX + Math.sin(e.t * e.swf) * e.amp;
        e.fireT -= dt;
        if (e.burst > 0) {
          e.burstT -= dt;
          if (e.burstT <= 0) { fireAimed(e, 0); e.burst--; e.burstT = 0.13; }
        } else if (e.fireT <= 0 && e.y > 60 && e.y < 980) {
          e.burst = 2; e.burstT = 0;
          e.fireT = rand(2.2, 3.1) / rate;
        }
      } else if (e.type === 'fortress') {
        // Descends, then holds a firing platform and sways.
        if (!e.hold) {
          if (e.y >= 215) e.hold = true;
        } else {
          e.y += (215 - e.y) * Math.min(1, dt * 1.4);
          e.baseX += clamp(jet.x - e.baseX, -26, 26) * dt * 0.35;
          e.x = e.baseX + Math.sin(e.t * e.swf) * e.amp;
          e.fireT -= dt;
          if (e.burst > 0) {
            e.burstT -= dt;
            if (e.burstT <= 0) { fireAimed(e, rand(-0.3, 0.3)); e.burst--; e.burstT = 0.18; }
          } else if (e.fireT <= 0 && e.y > 60) {
            for (var s = -2; s <= 2; s++) fireAimed(e, s * 0.3);
            e.burst = 2 + Math.min(3, level - 1);
            e.burstT = 0.6;
            e.fireT = 3.8 / (1 + (level - 1) * 0.1);
          }
        }
      } else { // bomber
        e.x += clamp(jet.x - e.x, -18, 18) * dt * 0.4;
        e.fireT -= dt;
        if (e.fireT <= 0 && e.y > 60 && e.y < 1000) {
          fireAimed(e, -0.3); fireAimed(e, 0); fireAimed(e, 0.3);
          e.fireT = 3.0;
        }
      }
      if (e.y > world.h + 120) enemies.splice(i, 1);
    }
  }

  function fireAimed(e, spread) {
    var dx = jet.x - e.x, dy = jet.y - e.y;
    var d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
    var a = Math.atan2(dy, dx) + (spread || 0) + rand(-0.05, 0.05);
    ebullets.push({ x: e.x, y: e.y + e.size * 0.3, vx: Math.cos(a) * R.enemyBulletSpeed, vy: Math.sin(a) * R.enemyBulletSpeed });
  }

  function updateBullets(dt) {
    for (var i = bullets.length - 1; i >= 0; i--) {
      var b = bullets[i];
      b.x += b.vx * dt; b.y += b.vy * dt;
      if (b.y < -30 || b.x < -20 || b.x > world.w + 20) bullets.splice(i, 1);
    }
  }

  function updateEbullets(dt) {
    for (var i = ebullets.length - 1; i >= 0; i--) {
      var b = ebullets[i];
      b.x += b.vx * dt; b.y += b.vy * dt;
      b.y += scrollSpeed * 0.2 * dt;
      if (b.y > world.h + 30 || b.y < -40 || b.x < -30 || b.x > world.w + 30) { ebullets.splice(i, 1); continue; }
      if (invuln <= 0 && stage === 'combat' && Math.abs(b.x - jet.x) < 22 && Math.abs(b.y - jet.y) < 26) {
        ebullets.splice(i, 1);
        hurtJet();
      }
    }
  }

  function updatePickups(dt) {
    for (var i = pickups.length - 1; i >= 0; i--) {
      var p = pickups[i];
      p.age += dt;
      p.y += (p.vy + scrollSpeed * 0.35) * dt;
      if (p.y > world.h + 60) { pickups.splice(i, 1); continue; }
      if (stage === 'combat' && Math.abs(p.x - jet.x) < 50 && Math.abs(p.y - jet.y) < 52) {
        collectPickup(i);
      }
    }
  }

  function collectPickup(i) {
    var p = pickups[i];
    pickups.splice(i, 1);
    var text = '+150';
    if (p.kind === 'gun') {
      if (gunLevel < 3) { gunLevel++; text = 'MERIAM \u00d7' + gunLevel; }
      else { score += 200; text = '+200'; }
    } else if (p.kind === 'repair') {
      hearts++; text = '+1 NYAWA';
      if (hearts > R.hearts) { hearts = R.hearts; score += 200; text = '+200'; }
    } else if (p.kind === 'shield') {
      shieldT = R.shieldSeconds;
      text = 'PERISAI!';
    } else {
      score += 150;
    }
    addFloater(p.x, p.y - 16, text, '#ffe9a8');
    addParticles(p.x, p.y, '#ffd66b', 10, 130);
    sfx.pickup();
  }

  function collide() {
    // Player bullets vs enemies.
    for (var i = bullets.length - 1; i >= 0; i--) {
      var b = bullets[i];
      for (var j = enemies.length - 1; j >= 0; j--) {
        var e = enemies[j];
        var rad = e.size * 0.34;
        if (Math.abs(b.x - e.x) < rad && Math.abs(b.y - e.y) < rad + 10) {
          bullets.splice(i, 1);
          e.hp -= 1;
          e.hurt = 0.12;
          addParticles(b.x, b.y, '#ffd66b', 4, 90);
          if (e.hp <= 0) killEnemy(j);
          break;
        }
      }
    }
    // Enemy bodies vs jet.
    if (invuln <= 0 && stage === 'combat') {
      for (var k = enemies.length - 1; k >= 0; k--) {
        var en = enemies[k];
        if (Math.abs(en.x - jet.x) < en.size * 0.3 + 18 && Math.abs(en.y - jet.y) < en.size * 0.3 + 20) {
          en.hp -= 4;
          if (en.hp <= 0) killEnemy(k); else { en.hurt = 0.25; }
          hurtJet();
          break;
        }
      }
    }
  }

  /* Landing approach geometry (carrier image drawn 460x230 at carrier.x-230, carrier.y).
   * Wires band on screen: carrier.y + 148 .. carrier.y + 174. Deck center x = 357. */
  function deckBand() {
    return { top: carrier.y + 148, bot: carrier.y + 174, cx: 357 };
  }

  function updateLanding(dt) {
    scroll += 100 * dt;
    if (invuln > 0) invuln -= dt;
    if (shake > 0) shake -= dt;

    // Carrier slides in and settles.
    if (!carrier.settled) {
      carrier.y += (carrier.ty - carrier.y) * Math.min(1, dt * 1.7);
      if (Math.abs(carrier.ty - carrier.y) < 3) {
        carrier.y = carrier.ty;
        carrier.settled = true;
        if (!landingBannerDone) { landingBannerDone = true; showBanner('MASUKI GARIS TENGAH DEK!', 2.6); }
      }
      if (Math.random() < 0.4) addParticles(carrier.x + rand(-160, 160), carrier.y + 226, 'rgba(223,241,247,0.8)', 1, 30);
    } else {
      if (touchdownT < 0 && Math.random() < 0.15) addParticles(carrier.x + rand(-150, 150), carrier.y + 224, 'rgba(223,241,247,0.6)', 1, 22);
    }

    if (touchdownT >= 0) {
      // Roll-out animation after wire catch.
      touchdownT += dt;
      jet.x += (deckBand().cx - jet.x) * Math.min(1, dt * 5);
      jet.tilt *= Math.exp(-dt * 6);
      jet.y -= 26 * dt;
      if (Math.random() < 0.4) addParticles(jet.x + rand(-10, 10), jet.y + 40, '#ffffff', 1, 20);
      if (touchdownT >= 1.4) {
        if (perfectLanding) addFloater(jet.x, jet.y - 40, 'PERFECT +500', '#ffe9a8');
        endGame(true);
      }
      return;
    }

    landingTimer -= dt;
    if (landingTimer <= 0) {
      showBanner('BAHAN BAKAR HABIS!', 2);
      hearts--;
      if (hearts <= 0) { hearts = 0; endGame(false); return; }
      landingTimer = R.landingTime;
      resetApproach(null);
      return;
    }

    moveJet(dt, 0.6);

    var band = deckBand();
    var inBandX = Math.abs(jet.x - band.cx);
    if (jet.y >= band.top && jet.y <= band.bot) {
      if (jet.x >= 300 && jet.x <= 430) {
        if (inBandX <= 30 && Math.abs(jet.vy) < 210) {
          // Touchdown!
          touchdownT = 0;
          jet.onGround = true;
          perfectLanding = inBandX <= 14;
          score += perfectLanding ? 1500 : 1000;
          addFloater(jet.x, jet.y - 30, perfectLanding ? 'PERFECT!' : 'TD!', '#9fe8ff');
          addParticles(jet.x, jet.y + 30, '#e8e4d8', 14, 120);
          shake = 0.3;
          sfx.thud();
          return;
        }
        // Hit the deck outside the wires or too fast: bounce back for another try.
        sfx.hurt();
        resetApproach(inBandX <= 30 ? 'TERLALU CEPAT!' : 'GARIS TERLEWAT!');
        return;
      }
      // Crossed the deck line over water / island: crash.
      crashIntoSea('JATUH DI LAUT!');
      return;
    }
    if (jet.y < 250) { resetApproach('GO AROUND! NAIK LAGI'); return; }
    if (jet.y > world.h - 90) { crashIntoSea('JATUH DI LAUT!'); }
  }

  function updateParticles(dt) {
    for (var i = particles.length - 1; i >= 0; i--) {
      var p = particles[i];
      p.age += dt;
      if (p.age >= p.life) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= Math.exp(-dt * 3);
      p.vy *= Math.exp(-dt * 3);
    }
  }

  function updateFloaters(dt) {
    for (var i = floaters.length - 1; i >= 0; i--) {
      var f = floaters[i];
      f.age += dt;
      f.y -= 42 * dt;
      if (f.age >= f.life) floaters.splice(i, 1);
    }
  }

  /* 10. RENDER */
  var fps = 0, fpsAccum = 0, fpsFrames = 0, lastTime = 0;

  function render() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#04131f';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    var shX = shake > 0 ? rand(-1, 1) * shake * 12 * dpr : 0;
    var shY = shake > 0 ? rand(-1, 1) * shake * 12 * dpr : 0;
    ctx.setTransform(dpr * fitScale, 0, 0, dpr * fitScale, dpr * ox + shX, dpr * oy + shY);

    drawTerrain();
    if (night) drawNightOverlay();

    var i;
    if (stage === 'landing' || phase === 'won') drawCarrier();
    for (i = 0; i < pickups.length; i++) drawPickup(pickups[i]);
    for (i = 0; i < enemies.length; i++) drawEnemy(enemies[i]);
    if (phase !== 'title') drawJet();
    drawBullets();
    drawParticles();
    drawFloaters();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawJoystick();
    drawHUD();
    drawOverlay();
  }

  function drawTerrain() {
    var w = world.w, h = world.h;
    // Everything paints inside the world rect only: letterbox stays dark,
    // and the base fill hides sub-pixel seams between ocean tiles.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    var landBottom = LAND_END - scroll;
    var coastBottom = COAST_END - scroll;

    // Ocean: flat base first (kills sub-pixel seams between tiles), then tiles.
    ctx.fillStyle = '#1a6fa8';
    ctx.fillRect(0, 0, w, h);
    if (images.ocean) {
      var startT = Math.floor(scroll / 512) * 512;
      for (var y = startT - scroll; y < h; y += 512) {
        ctx.drawImage(images.ocean, 0, y, 512, 512);
        ctx.drawImage(images.ocean, 512, y, 512, 512);
      }
    }

    // Islands in the sea.
    var ci0 = Math.floor(scroll / CELL) - 1;
    var ci1 = Math.floor((scroll + h) / CELL) + 1;
    for (var ci = ci0; ci <= ci1; ci++) {
      var cellT = ci * CELL;
      var sy = cellT - scroll;
      if (cellT > COAST_END && hash(ci * 3.7) > 0.93) {
        var ix = hash(ci * 7.3) * 560 + 60;
        var ir = 50 + hash(ci * 5.2) * 70;
        ctx.fillStyle = 'rgba(255,255,255,0.5)';
        ctx.beginPath(); ctx.ellipse(ix, sy + CELL / 2, ir * 1.35, ir * 0.6, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = '#d8c48a';
        ctx.beginPath(); ctx.ellipse(ix, sy + CELL / 2, ir, ir * 0.42, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = '#6b9a50';
        ctx.beginPath(); ctx.ellipse(ix, sy + CELL / 2 - ir * 0.08, ir * 0.55, ir * 0.26, 0, 0, TAU); ctx.fill();
      }
    }

    // Land.
    if (landBottom > 0) {
      ctx.fillStyle = '#7fae5e';
      ctx.fillRect(0, 0, w, Math.min(landBottom, h));
      var FIELD_COLORS = ['#74a356', '#86b668', '#6b9a50', '#93b877', '#a58a4e'];
      for (var lc = ci0; lc <= ci1; lc++) {
        var lT = lc * CELL;
        if (lT >= LAND_END) continue;
        var lsy = lT - scroll;
        if (hash(lc * 1.3) > 0.35) {
          ctx.fillStyle = FIELD_COLORS[Math.floor(hash(lc * 2.7) * FIELD_COLORS.length)];
          var fx = hash(lc * 4.1) * 540 + 10;
          var fw = 120 + hash(lc * 5.9) * 180;
          ctx.fillRect(fx, lsy + 10 + hash(lc * 6.4) * 60, fw, 60 + hash(lc * 7.2) * 60);
        }
        var treeCount = 1 + Math.floor(hash(lc * 8.1) * 3);
        for (var t = 0; t < treeCount; t++) {
          ctx.fillStyle = '#3f6b34';
          ctx.beginPath();
          ctx.arc(hash(lc * (9 + t)) * 660 + 30, lsy + hash(lc * (12 + t)) * CELL, 8 + hash(lc * (15 + t)) * 9, 0, TAU);
          ctx.fill();
        }
        if (hash(lc * 9.2) > 0.82) {
          var hx = hash(lc * 10.4) * 600 + 40;
          ctx.fillStyle = '#c9b8a0';
          ctx.fillRect(hx, lsy + 60, 26, 20);
          ctx.fillStyle = '#8a5a3c';
          ctx.beginPath();
          ctx.moveTo(hx - 4, lsy + 60); ctx.lineTo(hx + 13, lsy + 48); ctx.lineTo(hx + 30, lsy + 60);
          ctx.closePath(); ctx.fill();
        }
      }
      // Land runway: strip from t=300 to t=1750, x 240..480.
      var ry1 = Math.max(0, 300 - scroll);
      var ry2 = Math.min(h, 1750 - scroll);
      if (ry2 > ry1) {
        ctx.fillStyle = '#5a6068';
        ctx.fillRect(240, ry1, 240, ry2 - ry1);
        ctx.fillStyle = '#e8e4d8';
        ctx.fillRect(240, ry1, 6, ry2 - ry1);
        ctx.fillRect(474, ry1, 6, ry2 - ry1);
        for (var dash = Math.ceil(Math.max(300, scroll) / 90) * 90; dash < Math.min(1750, scroll + h); dash += 90) {
          var dy = dash - scroll;
          ctx.fillRect(354, dy, 12, 40);
        }
        // Threshold piano keys near the start of the strip.
        for (var pk = 0; pk < 6; pk++) {
          var px = 258 + pk * 36;
          ctx.fillRect(px, ry2 - 56, 20, 44);
        }
      }
    }

    // Coast sand band + surf.
    if (coastBottom > 0 && landBottom < h) {
      var sTop = Math.max(0, landBottom);
      var sBot = Math.min(h, coastBottom);
      ctx.fillStyle = '#d8c48a';
      ctx.fillRect(0, sTop, w, sBot - sTop);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      for (var foam = 0; foam < w; foam += 26) {
        ctx.fillRect(foam, sBot - 6, 14, 4);
        ctx.fillRect(foam + 8, sTop + 2, 12, 3);
      }
    }
    ctx.restore();
  }

  /* Night sortie: dark veil over the terrain + moon glints on open water. */
  function drawNightOverlay() {
    ctx.fillStyle = 'rgba(7,16,36,0.52)';
    ctx.fillRect(0, 0, world.w, world.h);
    var ci0 = Math.floor(scroll / CELL) - 1;
    var ci1 = Math.floor((scroll + world.h) / CELL) + 1;
    ctx.fillStyle = 'rgba(190,215,255,0.10)';
    for (var ci = ci0; ci <= ci1; ci++) {
      var cellT = ci * CELL;
      if (cellT <= COAST_END) continue;             // glints only on the sea
      var sy = cellT - scroll + CELL * 0.5;
      if (sy < -CELL || sy > world.h + CELL) continue;
      if (hash(ci * 3.7) > 0.55) {
        ctx.beginPath();
        ctx.ellipse(hash(ci * 9.1) * 600 + 60, sy, 40 + hash(ci * 4.9) * 55, 8 + hash(ci * 6.3) * 7, 0, 0, TAU);
        ctx.fill();
      }
    }
  }

  function drawCarrier() {
    var cw = 460, ch = 230;
    var cx = carrier.x - cw / 2;
    if (images.carrier) {
      ctx.drawImage(images.carrier, cx, carrier.y, cw, ch);
    } else {
      ctx.fillStyle = '#5a636e';
      ctx.beginPath();
      ctx.moveTo(carrier.x, carrier.y);
      ctx.lineTo(cx + 420, carrier.y + 50);
      ctx.lineTo(cx + 440, carrier.y + 180);
      ctx.lineTo(cx + 20, carrier.y + 226);
      ctx.lineTo(cx, carrier.y + 60);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#e3b53c';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(cx + 240, carrier.y + 210);
      ctx.lineTo(cx + 300, carrier.y + 30);
      ctx.stroke();
    }
  }

  function drawCharacter(g, key, size) {
    if (images[key]) {
      var img = images[key];
      var iw = img.naturalWidth || img.width || size;
      var ih = img.naturalHeight || img.height || size;
      var ar = iw / ih;
      var dw, dh;
      if (ar >= 1) { dw = size; dh = size / ar; }
      else { dh = size; dw = size * ar; }
      g.drawImage(img, -dw / 2, -dh / 2, dw, dh);
    } else {
      fallbackShape(g, key, size);
    }
  }

  function fallbackShape(g, key, size) {
    var colors = { jet: '#a9b4bf', fighter: '#a84048', gunship: '#8f3438', bomber: '#5a2730', fortress: '#6e282c', pickup: '#7c8a4a', shield: '#3a6fa8', carrier: '#5a636e' };
    g.fillStyle = colors[key] || '#cccccc';
    g.strokeStyle = '#22303c';
    g.lineWidth = Math.max(3, size * 0.04);
    if (key === 'carrier') {
      g.beginPath();
      g.moveTo(0, -size * 0.24);
      g.lineTo(size * 0.42, -size * 0.1);
      g.lineTo(size * 0.44, size * 0.2);
      g.lineTo(-size * 0.44, size * 0.2);
      g.lineTo(-size * 0.42, -size * 0.1);
      g.closePath();
      g.fill(); g.stroke();
      return;
    }
    g.beginPath();
    if (key === 'pickup') g.arc(0, 0, size * 0.4, 0, TAU);
    else {
      g.moveTo(0, -size * 0.48);
      g.lineTo(size * 0.16, -size * 0.1);
      g.lineTo(size * 0.46, size * 0.16);
      g.lineTo(size * 0.12, size * 0.14);
      g.lineTo(size * 0.1, size * 0.44);
      g.lineTo(-size * 0.1, size * 0.44);
      g.lineTo(-size * 0.12, size * 0.14);
      g.lineTo(-size * 0.46, size * 0.16);
      g.lineTo(-size * 0.16, -size * 0.1);
      g.closePath();
    }
    g.fill(); g.stroke();
  }

  function drawJet() {
    var blink = invuln > 0 && Math.floor(invuln * 10) % 2 === 0;
    ctx.save();
    ctx.translate(jet.x, jet.y);
    ctx.rotate(jet.tilt);
    if (blink) ctx.globalAlpha = 0.4;
    // Afterburner flames.
    if (!jet.onGround && phase === 'playing') {
      var fl = rand(0.7, 1.3);
      ctx.fillStyle = 'rgba(255,170,80,0.85)';
      ctx.beginPath();
      ctx.moveTo(-7, R.jetSize * 0.42);
      ctx.lineTo(7, R.jetSize * 0.42);
      ctx.lineTo(0, R.jetSize * (0.42 + 0.22 * fl));
      ctx.closePath();
      ctx.fill();
    }
    drawCharacter(ctx, 'jet', R.jetSize);
    // Night navigation lights: red port, green starboard, alternating blink.
    if (night && !jet.onGround && Math.floor(animT * 2.5) % 2 === 0) {
      ctx.fillStyle = '#ff5d6c';
      ctx.beginPath(); ctx.arc(-R.jetSize * 0.3, R.jetSize * 0.06, 3.5, 0, TAU); ctx.fill();
      ctx.fillStyle = '#7ce8a0';
      ctx.beginPath(); ctx.arc(R.jetSize * 0.3, R.jetSize * 0.06, 3.5, 0, TAU); ctx.fill();
    }
    if (shieldT > 0) {
      ctx.strokeStyle = 'rgba(143,211,255,0.9)';
      ctx.lineWidth = 4;
      ctx.setLineDash([10, 7]);
      ctx.beginPath();
      ctx.arc(0, 0, R.jetSize * 0.7, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  function drawEnemy(e) {
    var flash = e.hurt > 0;
    ctx.save();
    ctx.translate(e.x, e.y);
    var tilt = e.type === 'fighter' ? Math.cos(e.t * e.swf) * e.amp * e.swf * 0.004 : 0;
    ctx.rotate(clamp(tilt, -0.25, 0.25));
    if (flash) ctx.globalAlpha = 0.75;
    drawCharacter(ctx, e.type, e.size);
    if (night && Math.floor(animT * 2.5 + 1) % 2 === 0) {
      ctx.fillStyle = '#ff5d6c';
      ctx.beginPath(); ctx.arc(0, e.size * 0.28, 3.5, 0, TAU); ctx.fill();
    }
    ctx.restore();
  }

  function drawPickup(p) {
    var bob = Math.sin(p.age * 3) * 5;
    var ring = { coin: '#ffd66b', gun: '#9fe8ff', repair: '#ff8a8a', shield: '#8fd3ff' }[p.kind] || '#ffd66b';
    var key = p.kind === 'shield' ? 'shield' : 'pickup';
    ctx.save();
    ctx.translate(p.x, p.y + bob);
    ctx.strokeStyle = ring;
    ctx.lineWidth = 3;
    ctx.setLineDash([7, 6]);
    ctx.beginPath();
    ctx.arc(0, 0, R.pickupSize * 0.62, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
    drawCharacter(ctx, key, R.pickupSize);
    ctx.restore();
  }

  function drawBullets() {
    var i;
    ctx.fillStyle = '#ffe08a';
    for (i = 0; i < bullets.length; i++) {
      var b = bullets[i];
      ctx.fillRect(b.x - 3, b.y - 10, 6, 18);
    }
    for (i = 0; i < ebullets.length; i++) {
      var eb = ebullets[i];
      ctx.fillStyle = 'rgba(255,120,80,0.35)';
      ctx.beginPath(); ctx.arc(eb.x, eb.y, 10, 0, TAU); ctx.fill();
      ctx.fillStyle = '#ff6a4a';
      ctx.beginPath(); ctx.arc(eb.x, eb.y, 5.5, 0, TAU); ctx.fill();
    }
  }

  function drawParticles() {
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      var a = 1 - p.age / p.life;
      ctx.globalAlpha = Math.max(0, a);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawFloaters() {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (var i = 0; i < floaters.length; i++) {
      var f = floaters[i];
      var a = 1 - f.age / f.life;
      ctx.globalAlpha = Math.max(0, a);
      ctx.fillStyle = f.color;
      ctx.font = 'bold 26px system-ui, sans-serif';
      ctx.fillText(f.text, f.x, f.y);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
  }

  function drawJoystick() {
    if (!joystick || phase !== 'playing' || stage === 'takeoff') return;
    var r = 46;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(joystick.ox, joystick.oy, r, 0, TAU);
    ctx.stroke();
    var dx = joystick.dx, dy = joystick.dy;
    var d = Math.sqrt(dx * dx + dy * dy);
    if (d > r) { dx = dx / d * r; dy = dy / d * r; }
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.beginPath();
    ctx.arc(joystick.ox + dx, joystick.oy + dy, 20, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  function drawHeart(x, y, r, full) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = full ? '#ff5d6c' : 'rgba(255,255,255,0.25)';
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = Math.max(1.5, r * 0.18);
    ctx.beginPath();
    ctx.moveTo(0, r * 0.35);
    ctx.bezierCurveTo(r * 1.1, -r * 0.6, r * 0.6, -r * 1.15, 0, -r * 0.4);
    ctx.bezierCurveTo(-r * 0.6, -r * 1.15, -r * 1.1, -r * 0.6, 0, r * 0.35);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function fmtTime(t) {
    var total = Math.max(0, Math.ceil(t));
    var m = Math.floor(total / 60);
    var sec = total - m * 60;
    return m + ':' + (sec < 10 ? '0' : '') + sec;
  }

  function drawHUD() {
    var cssW = canvas.width / dpr, cssH = canvas.height / dpr;
    var s = clamp(Math.min(cssW, cssH) / 520, 0.85, 1.5);
    var pad = 14 * s;
    var fontSize = Math.round(22 * s);

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = 'bold ' + fontSize + 'px system-ui, sans-serif';

    var hx = pad, hy = pad + fontSize * 0.5;
    for (var i = 0; i < R.hearts; i++) {
      drawHeart(hx, hy, fontSize * 0.55, i < hearts);
      hx += fontSize * 1.15;
    }
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 4;
    ctx.strokeText('Skor ' + score, hx + 10, hy + 1);
    ctx.fillText('Skor ' + score, hx + 10, hy);

    // Sortie number, second row center (below the score line, no overlap).
    var row2 = hy + fontSize * 1.3;
    ctx.textAlign = 'center';
    ctx.font = 'bold ' + Math.round(17 * s) + 'px system-ui, sans-serif';
    ctx.fillStyle = night ? '#bcd8ea' : '#ffe9a8';
    ctx.strokeText('SORTIE ' + level, cssW / 2, row2 + 1);
    ctx.fillText('SORTIE ' + level, cssW / 2, row2);

    // Boss HP bar, third row.
    var boss = null;
    for (var bi = 0; bi < enemies.length; bi++) {
      if (enemies[bi].type === 'fortress') boss = enemies[bi];
    }
    if (boss && phase === 'playing') {
      var bw = cssW * 0.58;
      var bx = (cssW - bw) / 2;
      var by = row2 + fontSize * 0.85;
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(bx - 2, by, bw + 4, 13);
      ctx.fillStyle = '#ff6a4a';
      ctx.fillRect(bx, by + 2, bw * Math.max(0, boss.hp / boss.maxHp), 9);
    }

    ctx.textAlign = 'right';
    var tx = cssW - pad;
    var label = stage === 'landing' ? 'BBM ' + fmtTime(landingTimer) : fmtTime(timeLeft);
    ctx.strokeText(label, tx, hy + 1);
    ctx.fillText(label, tx, hy);

    if (shieldT > 0 && phase === 'playing') {
      ctx.fillStyle = '#8fd3ff';
      ctx.strokeText('PERISAI ' + Math.ceil(shieldT) + 's', tx, row2 + 1);
      ctx.fillText('PERISAI ' + Math.ceil(shieldT) + 's', tx, row2);
    }

    if (phase === 'playing') {
      // Gun level pips.
      ctx.textAlign = 'left';
      ctx.fillStyle = '#9fe8ff';
      ctx.strokeText('MERIAM \u00d7' + gunLevel, pad, cssH - pad * 1.6 + 1);
      ctx.fillText('MERIAM \u00d7' + gunLevel, pad, cssH - pad * 1.6);
    }
    if (stage === 'landing' && touchdownT < 0) {
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffe9a8';
      ctx.font = 'bold ' + Math.round(20 * s) + 'px system-ui, sans-serif';
      ctx.strokeText('Dekatkan jet ke garis tengah dek, kecepatan rendah!', tx - tx + cssW / 2, cssH - pad * 1.6 + 1);
      ctx.fillText('Dekatkan jet ke garis tengah dek, kecepatan rendah!', cssW / 2, cssH - pad * 1.6);
      ctx.textAlign = 'left';
    }

    if (banner) {
      var a = clamp(banner.life / 0.4, 0, 1);
      ctx.globalAlpha = a;
      ctx.textAlign = 'center';
      fitFont(banner.text, 40 * s, cssW - 28, 'bold');
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 6;
      ctx.strokeText(banner.text, cssW / 2, cssH * 0.3);
      ctx.fillStyle = '#ffe9a8';
      ctx.fillText(banner.text, cssW / 2, cssH * 0.3);
      ctx.globalAlpha = 1;
      ctx.textAlign = 'left';
    }  }

  function fitFont(text, size, maxWidth, weight) {
    var s = size;
    var w = weight || 'normal';
    ctx.font = w + ' ' + Math.round(s) + 'px system-ui, sans-serif';
    while (s > 8 && ctx.measureText(text).width > maxWidth) {
      s -= 1;
      ctx.font = w + ' ' + Math.round(s) + 'px system-ui, sans-serif';
    }
  }

  function drawOverlay() {
    var cssW = canvas.width / dpr, cssH = canvas.height / dpr;
    var s = clamp(Math.min(cssW, cssH) / 520, 0.85, 1.6);
    var maxW = cssW - 28;

    if (phase === 'title') {
      ctx.fillStyle = 'rgba(6,20,32,0.66)';
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffe9a8';
      fitFont(TITLE, 58 * s, maxW, 'bold');
      ctx.fillText(TITLE, cssW / 2, cssH * 0.32);
      ctx.fillStyle = '#ffffff';
      fitFont('Lepas landas dari pangkalan darat, bertempur di atas samudra,', 22 * s, maxW);
      ctx.fillText('Lepas landas dari pangkalan darat, bertempur di atas samudra,', cssW / 2, cssH * 0.42);
      fitFont('lalu mendarat di dek kapal induk.', 22 * s, maxW);
      ctx.fillText('lalu mendarat di dek kapal induk.', cssW / 2, cssH * 0.46);
      ctx.fillStyle = '#bcd8ea';
      fitFont('Seret / WASD untuk terbang \u00b7 meriam otomatis \u00b7 P jeda \u00b7 M bisu', 18 * s, maxW);
      ctx.fillText('Seret / WASD untuk terbang \u00b7 meriam otomatis \u00b7 P jeda \u00b7 M bisu', cssW / 2, cssH * 0.55);
      ctx.fillStyle = '#ffffff';
      fitFont('Ketuk / tekan tombol untuk mulai', 22 * s, maxW, 'bold');
      ctx.fillText('Ketuk / tekan tombol untuk mulai', cssW / 2, cssH * 0.65);
      ctx.textAlign = 'left';
    } else if (phase === 'won' || phase === 'lost') {
      ctx.fillStyle = 'rgba(6,20,32,0.62)';
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = phase === 'won' ? '#ffe9a8' : '#ff9d8a';
      fitFont(phase === 'won' ? 'MISI SUKSES' : 'JET HANCUR', 52 * s, maxW, 'bold');
      ctx.fillText(phase === 'won' ? 'MISI SUKSES' : 'JET HANCUR', cssW / 2, cssH * 0.4);
      ctx.fillStyle = '#ffffff';
      fitFont('Skor ' + score, 34 * s, maxW, 'bold');
      ctx.fillText('Skor ' + score, cssW / 2, cssH * 0.52);
      if (phase === 'won') {
        ctx.fillStyle = '#9fe8ff';
        fitFont(perfectLanding ? 'Pendaratan sempurna di kapal induk!' : 'Selamat mendarat di kapal induk!', 22 * s, maxW);
        ctx.fillText(perfectLanding ? 'Pendaratan sempurna di kapal induk!' : 'Selamat mendarat di kapal induk!', cssW / 2, cssH * 0.6);
        ctx.fillStyle = '#ffe9a8';
        fitFont('Sortie ' + level + ' selesai \u2014 Sortie ' + (level + 1) + ' dimulai...', 20 * s, maxW);
        ctx.fillText('Sortie ' + level + ' selesai \u2014 Sortie ' + (level + 1) + ' dimulai...', cssW / 2, cssH * 0.66);
      }
      ctx.fillStyle = '#bcd8ea';
      fitFont('Ketuk / tekan tombol untuk main lagi', 20 * s, maxW);
      ctx.fillText('Ketuk / tekan tombol untuk main lagi', cssW / 2, cssH * 0.68);
      ctx.textAlign = 'left';
    } else if (paused) {
      ctx.fillStyle = 'rgba(6,20,32,0.55)';
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      fitFont('Jeda', 46 * s, maxW, 'bold');
      ctx.fillText('Jeda', cssW / 2, cssH * 0.46);
      ctx.fillStyle = '#bcd8ea';
      fitFont('Ketuk atau tekan P untuk lanjut', 20 * s, maxW);
      ctx.fillText('Ketuk atau tekan P untuk lanjut', cssW / 2, cssH * 0.56);
      ctx.textAlign = 'left';
    }
  }

  /* 11. MAIN LOOP */
  function frame(now) {
    requestAnimationFrame(frame);
    if (!lastTime) lastTime = now;
    var dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
    lastTime = now;
    animT += dt;
    fpsFrames++;
    fpsAccum += dt;
    if (fpsAccum >= 0.5) { fps = Math.round(fpsFrames / fpsAccum); fpsFrames = 0; fpsAccum = 0; }
    if (!paused) update(dt);
    render();
  }

  /* 12. INTROSPECTION + HOST MESSAGES */
  function emitPhase() {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ source: 'dsh-game-studio', type: 'state', phase: phase, score: score }, '*');
      }
    } catch (e) { /* ignore */ }
  }

  var CHARACTERS = ['jet', 'fighter', 'gunship', 'bomber', 'fortress', 'pickup', 'shield'];
  function renderSlots(size) {
    size = size || 256;
    var out = {};
    CHARACTERS.forEach(function (key) {
      if (!SLOTS[key] || customArt(key) || loading[key]) return;
      var c = document.createElement('canvas');
      c.width = size; c.height = size;
      var g = c.getContext('2d');
      g.translate(size / 2, size / 2);
      drawCharacter(g, key, size * 0.86);
      out[key] = c.toDataURL('image/png');
    });
    return out;
  }
  window.__renderSlots = renderSlots;

  var rendersPosted = false;
  var assetsReady = 0;
  function imageSettled() {
    if (rendersPosted) return;
    for (var key in loading) if (loading[key]) return;
    rendersPosted = true;
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ source: 'dsh-game-studio', type: 'renders', renders: renderSlots(256) }, '*');
      }
    } catch (e) { postError('character renders failed: ' + (e && e.message || e)); }
  }

  window.__gameState = function () {
    function round(v) {
      if (typeof v !== 'number') return v;
      if (isNaN(v)) return 0;
      var r = Math.round(v * 100) / 100;
      return r === 0 ? 0 : r;
    }
    var band = deckBand();
    return {
      phase: phase,
      stage: stage,
      level: level,
      night: night,
      shield: round(shieldT),
      time: round(stage === 'landing' ? landingTimer : timeLeft),
      score: round(score),
      hearts: round(hearts),
      gunLevel: round(gunLevel),
      hero: { x: round(jet.x), y: round(jet.y) },
      jet: { x: round(jet.x), y: round(jet.y), vx: round(jet.vx), vy: round(jet.vy) },
      enemies: enemies.map(function (e) { return { x: round(e.x), y: round(e.y), type: e.type, hp: round(e.hp) }; }),
      bullets: bullets.length,
      ebullets: ebullets.map(function (b) { return { x: round(b.x), y: round(b.y) }; }),
      carrier: { x: round(carrier.x), y: round(carrier.y), settled: !!carrier.settled },
      deck: { top: round(band.top), bottom: round(band.bot), cx: round(band.cx) },
      world: { w: round(world.w), h: round(world.h) },
      fps: round(fps)
    };
  };

  /* Autopilot: steer toward targets, dodge enemy fire, and land on the deck. */
  window.__autoplay = function (state) {
    auto.up = false; auto.down = false; auto.left = false; auto.right = false;
    if (!state) return;
    if (stage === 'takeoff') return;
    var j = state.jet || jet;
    if (stage === 'combat') {
      // 1) Dodge incoming rounds.
      var dodge = null, dodgeD = 1e9;
      var list = state.ebullets || [];
      for (var i = 0; i < list.length; i++) {
        var b = list[i];
        var dy = j.y - b.y, dx = b.x - j.x;
        if (dy > 20 && dy < 300 && Math.abs(dx) < 110) {
          var dd = dy + Math.abs(dx) * 2;
          if (dd < dodgeD) { dodgeD = dd; dodge = b; }
        }
      }
      // 2) Dodge enemy bodies sitting in our flight path.
      var es = state.enemies || [];
      for (var k = 0; k < es.length; k++) {
        var e = es[k];
        var rise = j.y - e.y;
        if (rise > -20 && rise < 170 && Math.abs(e.x - j.x) < 70) {
          var dd2 = rise + Math.abs(e.x - j.x);
          if (dd2 < dodgeD) { dodgeD = dd2; dodge = { x: e.x }; }
        }
      }
      if (dodge) {
        if (dodge.x >= j.x - 8) auto.left = true; else auto.right = true;
        auto.up = j.y < 300;
        auto.down = j.y > 920;
        return;
      }
      // 3) Track the nearest target horizontally, but keep vertical distance.
      var target = null, best = 1e9;
      for (var m = 0; m < es.length; m++) {
        var en = es[m];
        var d = Math.abs(en.x - j.x) + (j.y - en.y > 170 ? 0 : 400) + (en.type === 'fortress' ? -40 : (en.type === 'bomber' ? -60 : 0));
        if (d < best) { best = d; target = en; }
      }
      if (target && target.x !== undefined) {
        if (target.x < j.x - 20) auto.left = true;
        else if (target.x > j.x + 20) auto.right = true;
        var chase = j.y - target.y;
        var safeGap = target.type === 'fortress' ? 240 : 140;
        if (chase < safeGap) auto.down = true;   // too close: back off
        else if (j.y > 900) auto.up = true;
        else if (j.y < 340) auto.down = true;
      } else {
        auto.left = j.x > 460;
        auto.right = j.x < 260;
        auto.down = j.y < 340;
        auto.up = j.y > 900;
      }
    } else if (stage === 'landing') {
      if (!state.carrier || !state.carrier.settled) return;
      var cx = (state.deck && state.deck.cx) || 357;
      if (j.x < cx - 14) auto.right = true;
      else if (j.x > cx + 14) auto.left = true;
      if (j.y > 430) auto.up = true;
    }
  };

  window.addEventListener('error', function (e) {
    postError(e && e.message ? e.message : 'Unknown error');
  });
  window.addEventListener('unhandledrejection', function (e) {
    var m = (e && e.reason && e.reason.message) ? e.reason.message : String(e && e.reason);
    postError(m);
  });
  function postError(message) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ source: 'dsh-game-studio', type: 'error', message: String(message).slice(0, 300) }, '*');
      }
    } catch (e) { /* ignore */ }
  }

  /* 13. RESIZE / BOOT */
  function resize() {
    var cssW = window.innerWidth || canvas.clientWidth || 720;
    var cssH = window.innerHeight || canvas.clientHeight || 1280;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    fitScale = Math.min(cssW / world.w, cssH / world.h);
    ox = (cssW - world.w * fitScale) / 2;
    oy = (cssH - world.h * fitScale) / 2;
  }

  canvas.addEventListener('pointerdown', function (e) {
    ensureAudio();
    if (canvas.focus) canvas.focus();
    if (phase === 'title') { startGame(); return; }
    if (phase === 'won' || phase === 'lost') { if (restartGuard <= 0) startGame(); return; }
    if (paused) { paused = false; e.preventDefault(); return; }
    if (combat() && !joystick) {
      joystick = { id: e.pointerId, ox: e.clientX, oy: e.clientY, dx: 0, dy: 0 };
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      e.preventDefault();
    }
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!joystick || e.pointerId !== joystick.id) return;
    joystick.dx = e.clientX - joystick.ox;
    joystick.dy = e.clientY - joystick.oy;
    e.preventDefault();
  });
  function releasePointer(e) {
    if (joystick && e.pointerId === joystick.id) joystick = null;
  }
  canvas.addEventListener('pointerup', releasePointer);
  canvas.addEventListener('pointercancel', releasePointer);

  window.addEventListener('blur', function () {
    keys = Object.create(null);
    joystick = null;
    if (combat()) paused = true;
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      keys = Object.create(null);
      joystick = null;
      if (combat()) paused = true;
    }
  });

  // Boot
  KEYS.forEach(function (k) { loadImage(k, ASSETS[k]); });
  imageSettled();
  resize();
  window.addEventListener('resize', resize);
  jet.x = 360;
  jet.y = 1050;
  requestAnimationFrame(frame);
})();
