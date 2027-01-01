/**
 * Phishora — Ultra-Optimized Full-Viewport ASCII Hero
 *
 * Performance architecture (locked 60/120fps, zero stutter):
 * 1. Offscreen background buffer (bgCanvas): only the ~1-2% of green ASCII cells
 *    that mutate on a given frame are redrawn; the entire full-screen background
 *    is composited in ONE single ctx.drawImage(bgCanvas, 0, 0) call per frame!
 * 2. 1:1 physical-pixel glyph sprite atlas (setTransform identity + integer coords)
 *    for hardware-accelerated exact-pixel blitting with zero resampling cost.
 * 3. Standard double-buffered opaque 2D canvas (alpha: false; zero flickering).
 * 4. Flat TypedArrays for all state (zero per-frame GC allocations).
 * 5. Pure polynomial easing in shatter/reform loops (zero Math.pow per frame).
 * 6. Auto-pauses rAF when the hero is scrolled completely off-screen.
 *
 * Behavior:
 * - Headline reveals once after initial shield formation and stays permanently visible.
 * - ONLY the white shield shatters on scrolling down and re-forms when scrolling back up.
 */
(() => {
  'use strict';

  const canvas = document.getElementById('ascii-canvas');
  const headlineEl = document.getElementById('hero-headline');
  if (!canvas) return;

  // Build per-letter spans once for the initial post-shield reveal
  let headlineRevealed = false;
  if (headlineEl) {
    const lines = headlineEl.querySelectorAll('.headline-line');
    let charIndex = 0;
    for (let l = 0; l < lines.length; l++) {
      const text = lines[l].getAttribute('data-text') || '';
      const frag = document.createDocumentFragment();
      for (let i = 0; i < text.length; i++) {
        const span = document.createElement('span');
        span.className = 'headline-char';
        span.style.setProperty('--char-delay', `${charIndex * 36}ms`);
        if (text[i] === ' ') {
          span.classList.add('is-space');
          span.textContent = '\u00A0';
        } else {
          span.textContent = text[i];
        }
        frag.appendChild(span);
        charIndex++;
      }
      lines[l].appendChild(frag);
      charIndex += 3;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      headlineEl.classList.add('is-revealed');
      headlineRevealed = true;
    }
  }

  function revealHeadline() {
    if (headlineRevealed || !headlineEl) return;
    headlineRevealed = true;
    headlineEl.classList.add('is-revealed');
  }

  // Standard vsync double-buffered opaque context (zero flicker)
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;

  // Offscreen cached green ASCII background buffer
  const bgCanvas = document.createElement('canvas');
  const bgCtx = bgCanvas.getContext('2d', { alpha: false });
  if (!bgCtx) return;

  // Monospace ASCII character set
  const CHARS = '0123456789ABCDEF#$%&*+=<>/?[]{}~^@';
  const CHAR_COUNT = CHARS.length;

  // Palette rows inside the offscreen sprite atlas:
  //   0..3 = ambient ASCII background ramp
  //   4..6 = shield ASCII ramp
  const DARK_PALETTE = [
    '#051c0d', // 0: dim ambient green
    '#0b3a1b', // 1: mid-low ambient green
    '#136630', // 2: mid ambient green
    '#22c55e', // 3: bright ambient green
    '#9ca3a0', // 4: soft silver
    '#e2e6e4', // 5: light white
    '#ffffff', // 6: pure white (shield borders)
    '#ffffff', // 7: dark-mode shield steady alias
    '#ffffff', // 8: dark-mode shield steady alias
  ];
  const LIGHT_PALETTE = [
    '#176D4C', // 0: Deep emerald green moving ambient ASCII
    '#176D4C', // 1: Deep emerald green moving ambient ASCII
    '#176D4C', // 2: Deep emerald green moving ambient ASCII
    '#176D4C', // 3: Deep emerald green moving ambient ASCII
    '#FFFFFF', // 4: Pure white early-flight shield
    '#FFFFFF', // 5: Pure white mid-flight shield
    '#FFFFFF', // 6: Pure white transparent settled shield
    '#FFFFFF', // 7: Pure white settled shield (opaque BG backing)
    '#FFFFFF', // 8: Pure white shield steady alias
  ];
  const DARK_BG = '#000000';
  const LIGHT_BG = '#C9DCEC';

  function isLightTheme() {
    return document.documentElement && document.documentElement.getAttribute('data-theme') === 'light';
  }

  let lightThemeActive = isLightTheme();
  let PALETTE = lightThemeActive ? LIGHT_PALETTE : DARK_PALETTE;
  let BG_COLOR = lightThemeActive ? LIGHT_BG : DARK_BG;
  const LEVELS = PALETTE.length;
  const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hwCores = typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 4;
  const devMem = typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : 4;
  const saveData = Boolean(navigator.connection && navigator.connection.saveData);
  const IS_CONSTRAINED = hwCores <= 2 || devMem <= 2 || saveData;
  const MAX_DPR = IS_CONSTRAINED ? 1.25 : 1.5;

  // Physical pixel dimensions (1:1 blit path)
  let width = 0;
  let height = 0;
  let physW = 0;
  let physH = 0;
  let dpr = 1;
  let cellW = 14;
  let cellH = 18;
  let fontSize = 14;
  let pCellW = 14;
  let pCellH = 18;
  let halfPCellW = 7;
  let halfPCellH = 9;
  let cols = 0;
  let rows = 0;
  let gridCount = 0;

  // Shield geometry anchor in physical pixels
  let shieldCx = 0;
  let shieldCy = 0;
  let shieldRadius = 220;

  // Offscreen glyph sprite atlas (physical pixels)
  let atlas = null;

  // Background green ASCII grid (flat typed arrays)
  let bgChar = new Uint8Array(0);
  let bgLevel = new Uint8Array(0);
  let bgNextSwap = new Float32Array(0);
  let bgSwapInterval = new Float32Array(0);

  // Shield joining/shattering particles (flat typed arrays, physical pixels)
  let pCount = 0;
  let pStartX = new Float32Array(0);
  let pStartY = new Float32Array(0);
  let pCtrlX = new Float32Array(0);
  let pCtrlY = new Float32Array(0);
  let pTargetX = new Float32Array(0);
  let pTargetY = new Float32Array(0);
  let pCurX = new Float32Array(0);
  let pCurY = new Float32Array(0);
  let pShatterX = new Float32Array(0);
  let pShatterY = new Float32Array(0);
  let pVx = new Float32Array(0);
  let pVy = new Float32Array(0);
  let pDelay = new Float32Array(0);
  let pDuration = new Float32Array(0);
  let pSettled = new Uint8Array(0);
  let pChar = new Uint8Array(0);
  let pNextSwap = new Float32Array(0);
  let pSwapInterval = new Float32Array(0);

  // Loop & scroll-driven shield state ('forming' | 'formed' | 'shattering' | 'shattered')
  let rafId = 0;
  let lastTs = 0;
  let elapsed = 0;
  let formationTime = 0;
  let shatterTime = 0;
  let shieldMode = 'forming';
  let allSettledFlag = false;
  let resizeTimer = 0;
  let tabHidden = false;
  let heroOffscreen = false;

  // Fast deterministic PRNG (xorshift32)
  let rngState = 0x5f3759df;
  function rand() {
    let x = rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    rngState = x >>> 0;
    return rngState / 4294967296;
  }

  function easeOutQuint(t) {
    const inv = 1 - t;
    return 1 - inv * inv * inv * inv * inv;
  }

  /**
   * Exact full closed symmetrical vector contour of the reference shield image:
   * - Straight angled gable roof from (0, -0.96) to (±0.78, -0.68)
   * - Straight vertical upper sides down to y = -0.10
   * - Smooth tangent-continuous cubic Bezier lower curve to bottom apex (0, 0.96)
   */
  const SHIELD_CONTOUR = (() => {
    const right = [];
    const peakY = -0.96;
    const shoulderX = 0.78;
    const shoulderY = -0.68;
    const curveStartY = -0.10;
    const bottomY = 0.96;

    const roofSteps = 28;
    for (let i = 0; i <= roofSteps; i++) {
      const t = i / roofSteps;
      right.push([shoulderX * t, peakY + (shoulderY - peakY) * t]);
    }

    const sideSteps = 24;
    for (let i = 1; i <= sideSteps; i++) {
      const t = i / sideSteps;
      right.push([shoulderX, shoulderY + (curveStartY - shoulderY) * t]);
    }

    const p0x = shoulderX, p0y = curveStartY;
    const p1x = shoulderX, p1y = 0.36;
    const p2x = 0.50,      p2y = 0.72;
    const p3x = 0.0,       p3y = bottomY;

    const curveSteps = 80;
    for (let i = 1; i <= curveSteps; i++) {
      const t = i / curveSteps;
      const u = 1 - t;
      const x = u * u * u * p0x + 3 * u * u * t * p1x + 3 * u * t * t * p2x + t * t * t * p3x;
      const y = u * u * u * p0y + 3 * u * u * t * p1y + 3 * u * t * t * p2y + t * t * t * p3y;
      right.push([x, y]);
    }

    const full = right.slice();
    for (let i = right.length - 2; i > 0; i--) {
      full.push([-right[i][0], right[i][1]]);
    }
    return full;
  })();

  function shieldSignedDist(nx, ny) {
    const n = SHIELD_CONTOUR.length;
    let minDistSq = Infinity;
    let inside = false;

    for (let i = 0, j = n - 1; i < n; j = i++) {
      const x1 = SHIELD_CONTOUR[j][0];
      const y1 = SHIELD_CONTOUR[j][1];
      const x2 = SHIELD_CONTOUR[i][0];
      const y2 = SHIELD_CONTOUR[i][1];

      const dx = x2 - x1;
      const dy = y2 - y1;
      const lenSq = dx * dx + dy * dy;
      if (lenSq > 0) {
        let t = ((nx - x1) * dx + (ny - y1) * dy) / lenSq;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = x1 + t * dx - nx;
        const py = y1 + t * dy - ny;
        const dSq = px * px + py * py;
        if (dSq < minDistSq) minDistSq = dSq;
      }

      if ((y1 > ny) !== (y2 > ny) && nx < ((x2 - x1) * (ny - y1)) / (y2 - y1) + x1) {
        inside = !inside;
      }
    }

    const d = Math.sqrt(minDistSq);
    return inside ? d : -d;
  }

  function isShieldBorder(nx, ny) {
    const d = shieldSignedDist(nx, ny);
    if (d < 0) return false;
    return d <= 0.068 || (d >= 0.130 && d <= 0.184);
  }

  function buildAtlas() {
    atlas = document.createElement('canvas');
    atlas.width = pCellW * CHAR_COUNT;
    atlas.height = pCellH * LEVELS;

    const actx = atlas.getContext('2d');
    if (!actx) return;

    // Rows 0..3 (green bg): opaque black cell background so dirty-cell overwrites need no clearRect
    // Rows 4..6 (white shield): transparent background so moving/shattering glyphs blend cleanly over green ASCII
    actx.clearRect(0, 0, atlas.width, atlas.height);
    actx.fillStyle = BG_COLOR;
    actx.fillRect(0, 0, atlas.width, pCellH * 4);
    if (lightThemeActive && LEVELS > 7) {
      // Settled light-mode shield cells use opaque BG_COLOR backing so #000000 shield glyphs never double-print over background ASCII
      actx.fillRect(0, pCellH * 7, atlas.width, pCellH);
    }
    actx.font = `600 ${Math.round(fontSize * dpr)}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    actx.textAlign = 'center';
    actx.textBaseline = 'middle';

    for (let lvl = 0; lvl < LEVELS; lvl++) {
      actx.fillStyle = PALETTE[lvl];
      const rowY = lvl * pCellH + halfPCellH;
      for (let c = 0; c < CHAR_COUNT; c++) {
        actx.fillText(CHARS[c], c * pCellW + halfPCellW, rowY);
      }
    }
  }

  function allocateGrid() {
    cols = Math.ceil(physW / pCellW) + 1;
    rows = Math.ceil(physH / pCellH) + 1;
    gridCount = cols * rows;

    bgChar = new Uint8Array(gridCount);
    bgLevel = new Uint8Array(gridCount);
    bgNextSwap = new Float32Array(gridCount);
    bgSwapInterval = new Float32Array(gridCount);

    bgCanvas.width = physW;
    bgCanvas.height = physH;
    bgCtx.fillStyle = BG_COLOR;
    bgCtx.fillRect(0, 0, physW, physH);

    let idx = 0;
    for (let r = 0; r < rows; r++) {
      const y = r * pCellH;
      for (let c = 0; c < cols; c++, idx++) {
        const ch = (rand() * CHAR_COUNT) | 0;
        const rv = rand();
        const lvl = rv < 0.46 ? 0 : rv < 0.78 ? 1 : rv < 0.94 ? 2 : 3;
        const interval = (IS_CONSTRAINED ? 0.44 : 0.28) + rand() * (IS_CONSTRAINED ? 1.5 : 1.25);

        bgChar[idx] = ch;
        bgLevel[idx] = lvl;
        bgSwapInterval[idx] = interval;
        bgNextSwap[idx] = rand() * interval;

        // Paint initial frame once onto offscreen cache
        bgCtx.drawImage(
          atlas,
          ch * pCellW,
          lvl * pCellH,
          pCellW,
          pCellH,
          c * pCellW,
          y,
          pCellW,
          pCellH
        );
      }
    }
  }

  function refreshThemePalette() {
    const light = isLightTheme();
    const nextBg = light ? LIGHT_BG : DARK_BG;
    if (light === lightThemeActive && nextBg === BG_COLOR) return;
    lightThemeActive = light;
    PALETTE = light ? LIGHT_PALETTE : DARK_PALETTE;
    BG_COLOR = nextBg;
    if (!atlas || gridCount === 0) return;
    buildAtlas();
    bgCtx.fillStyle = BG_COLOR;
    bgCtx.fillRect(0, 0, physW, physH);
    let idx = 0;
    for (let r = 0; r < rows; r++) {
      const y = r * pCellH;
      for (let c = 0; c < cols; c++, idx++) {
        bgCtx.drawImage(
          atlas,
          bgChar[idx] * pCellW,
          bgLevel[idx] * pCellH,
          pCellW,
          pCellH,
          c * pCellW,
          y,
          pCellW,
          pCellH
        );
      }
    }
    if (!heroOffscreen && !tabHidden) {
      stopLoop();
      renderFrame(performance.now());
    }
  }

  function buildShieldParticles() {
    const tempX = [];
    const tempY = [];

    const startCol = Math.max(0, Math.floor((shieldCx - shieldRadius) / pCellW));
    const endCol = Math.min(cols - 1, Math.ceil((shieldCx + shieldRadius) / pCellW));
    const startRow = Math.max(0, Math.floor((shieldCy - shieldRadius) / pCellH));
    const endRow = Math.min(rows - 1, Math.ceil((shieldCy + shieldRadius) / pCellH));

    for (let r = startRow; r <= endRow; r++) {
      const py = r * pCellH + halfPCellH;
      const ny = (py - shieldCy) / shieldRadius;
      for (let c = startCol; c <= endCol; c++) {
        const px = c * pCellW + halfPCellW;
        const nx = (px - shieldCx) / shieldRadius;
        if (!isShieldBorder(nx, ny)) continue;

        tempX.push(px);
        tempY.push(py);
      }
    }

    pCount = tempX.length;
    pStartX = new Float32Array(pCount);
    pStartY = new Float32Array(pCount);
    pCtrlX = new Float32Array(pCount);
    pCtrlY = new Float32Array(pCount);
    pTargetX = new Float32Array(pCount);
    pTargetY = new Float32Array(pCount);
    pCurX = new Float32Array(pCount);
    pCurY = new Float32Array(pCount);
    pShatterX = new Float32Array(pCount);
    pShatterY = new Float32Array(pCount);
    pVx = new Float32Array(pCount);
    pVy = new Float32Array(pCount);
    pDelay = new Float32Array(pCount);
    pDuration = new Float32Array(pCount);
    pSettled = new Uint8Array(pCount);
    pChar = new Uint8Array(pCount);
    pNextSwap = new Float32Array(pCount);
    pSwapInterval = new Float32Array(pCount);

    const maxSpread = Math.max(physW, physH) * 0.56;

    for (let i = 0; i < pCount; i++) {
      const tx = tempX[i];
      const ty = tempY[i];

      pTargetX[i] = tx;
      pTargetY[i] = ty;
      pChar[i] = (rand() * CHAR_COUNT) | 0;

      const angle = Math.atan2(ty - shieldCy, tx - shieldCx) + (rand() - 0.5) * 0.85;
      const spread = maxSpread * (0.42 + rand() * 0.5);
      const sx = shieldCx + Math.cos(angle) * spread;
      const sy = shieldCy + Math.sin(angle) * spread;

      const swirlSign = i % 2 === 0 ? 1 : -1;
      const swirlAmt = (0.1 + rand() * 0.18) * spread * swirlSign;

      pStartX[i] = sx;
      pStartY[i] = sy;
      pCurX[i] = REDUCED_MOTION ? tx : sx;
      pCurY[i] = REDUCED_MOTION ? ty : sy;
      pCtrlX[i] = (sx + tx) * 0.5 - Math.sin(angle) * swirlAmt;
      pCtrlY[i] = (sy + ty) * 0.5 + Math.cos(angle) * swirlAmt;

      pDelay[i] = 0.05 + rand() * 0.36;
      pDuration[i] = 1.15 + rand() * 0.45;
      pSettled[i] = REDUCED_MOTION ? 1 : 0;

      pSwapInterval[i] = 0.22 + rand() * 0.5;
      pNextSwap[i] = rand() * pSwapInterval[i];
    }

    allSettledFlag = REDUCED_MOTION;
    shieldMode = REDUCED_MOTION ? 'formed' : 'forming';
  }

  function shatterShield() {
    if (REDUCED_MOTION || shieldMode === 'shattering' || shieldMode === 'shattered') return;

    // Headline stays visible permanently once revealed — ONLY the shield shatters!
    shieldMode = 'shattering';
    shatterTime = 0;
    allSettledFlag = false;

    const speedBase = 360 * dpr;
    const speedRange = 860 * dpr;

    for (let i = 0; i < pCount; i++) {
      const cx = pCurX[i];
      const cy = pCurY[i];
      pShatterX[i] = cx;
      pShatterY[i] = cy;

      const angle = Math.atan2(cy - shieldCy, cx - shieldCx) + (rand() - 0.5) * 0.85;
      const speed = speedBase + rand() * speedRange;
      pVx[i] = Math.cos(angle) * speed;
      pVy[i] = Math.sin(angle) * speed;
      pSettled[i] = 0;
    }
  }

  function reformShield() {
    if (REDUCED_MOTION || shieldMode === 'forming' || shieldMode === 'formed') return;

    shieldMode = 'forming';
    formationTime = 0;
    allSettledFlag = false;

    const maxSpread = Math.max(physW, physH) * 0.54;
    for (let i = 0; i < pCount; i++) {
      const tx = pTargetX[i];
      const ty = pTargetY[i];
      const angle = Math.atan2(ty - shieldCy, tx - shieldCx) + (rand() - 0.5) * 0.85;
      const spread = maxSpread * (0.4 + rand() * 0.48);
      const sx = shieldCx + Math.cos(angle) * spread;
      const sy = shieldCy + Math.sin(angle) * spread;
      const swirlSign = i % 2 === 0 ? 1 : -1;
      const swirlAmt = (0.1 + rand() * 0.16) * spread * swirlSign;

      pStartX[i] = sx;
      pStartY[i] = sy;
      pCurX[i] = sx;
      pCurY[i] = sy;
      pCtrlX[i] = (sx + tx) * 0.5 - Math.sin(angle) * swirlAmt;
      pCtrlY[i] = (sy + ty) * 0.5 + Math.cos(angle) * swirlAmt;
      pDelay[i] = 0.04 + rand() * 0.28;
      pDuration[i] = 1.0 + rand() * 0.42;
      pSettled[i] = 0;
    }
  }

  function updateLayout() {
    width = window.innerWidth;
    height = window.innerHeight;
    // Cap DPR adaptively (1.25 constrained, 1.5 standard) for fast full-screen blitting with crisp typography
    dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);

    physW = Math.floor(width * dpr);
    physH = Math.floor(height * dpr);
    canvas.width = physW;
    canvas.height = physH;
    // 1:1 physical pixel transform — zero per-blit scaling overhead
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    fontSize = width < 640 ? 11 : width < 1200 ? 13 : 14;
    cellW = Math.round(fontSize * 0.9);
    cellH = Math.round(fontSize * 1.2);
    pCellW = Math.round(cellW * dpr);
    pCellH = Math.round(cellH * dpr);
    halfPCellW = pCellW * 0.5;
    halfPCellH = pCellH * 0.5;

    shieldCx = physW * 0.5;
    shieldCy = physH * 0.5;
    shieldRadius = Math.min(physW, physH) * 0.41;

    rngState = 0x5f3759df;
    buildAtlas();
    allocateGrid();
    buildShieldParticles();

    if (REDUCED_MOTION) {
      formationTime = 10;
    }
  }

  function startLoop() {
    if (REDUCED_MOTION) {
      if (!tabHidden && !heroOffscreen) renderFrame(performance.now());
      return;
    }
    if (rafId !== 0 || tabHidden || heroOffscreen) return;
    lastTs = 0;
    rafId = requestAnimationFrame(renderFrame);
  }

  function stopLoop() {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function renderFrame(ts) {
    if (tabHidden || heroOffscreen) {
      rafId = 0;
      return;
    }

    if (lastTs === 0) lastTs = ts;
    const dt = Math.min((ts - lastTs) * 0.001, 0.05);
    lastTs = ts;

    elapsed += dt;
    if (shieldMode === 'forming') {
      formationTime += dt;
    } else if (shieldMode === 'shattering') {
      shatterTime += dt;
    }

    // 1. Update ONLY the tiny fraction of background cells that changed this frame
    let idx = 0;
    for (let r = 0; r < rows; r++) {
      const y = r * pCellH;
      for (let c = 0; c < cols; c++, idx++) {
        if (elapsed >= bgNextSwap[idx]) {
          const ch = (bgChar[idx] + 1 + ((rand() * 7) | 0)) % CHAR_COUNT;
          bgChar[idx] = ch;
          bgNextSwap[idx] = elapsed + bgSwapInterval[idx];

          bgCtx.drawImage(
            atlas,
            ch * pCellW,
            bgLevel[idx] * pCellH,
            pCellW,
            pCellH,
            c * pCellW,
            y,
            pCellW,
            pCellH
          );
        }
      }
    }

    // Single blazing-fast full-screen background blit (instead of ~14,000 drawImage calls!)
    ctx.drawImage(bgCanvas, 0, 0);

    // 2. Crisp white double-outline shield (forming / formed / shattering)
    if (shieldMode === 'shattering') {
      const shatterDuration = 0.85;
      const tNorm = Math.min(1, shatterTime / shatterDuration);
      const u = 1 - tNorm;
      const drag = 1 - u * u; // fast polynomial ease-out (zero Math.pow)
      const lvl = tNorm < 0.35 ? 6 : tNorm < 0.72 ? 5 : 4;
      const gravityOffset = 180 * dpr * drag * drag;

      for (let i = 0; i < pCount; i++) {
        if (elapsed >= pNextSwap[i]) {
          pChar[i] = (pChar[i] + 1 + ((rand() * 9) | 0)) % CHAR_COUNT;
          pNextSwap[i] = elapsed + pSwapInterval[i] * 0.45;
        }

        const x = pShatterX[i] + pVx[i] * drag * 0.65;
        const y = pShatterY[i] + pVy[i] * drag * 0.65 + gravityOffset;
        pCurX[i] = x;
        pCurY[i] = y;

        const ix = (x - halfPCellW) | 0;
        const iy = (y - halfPCellH) | 0;
        if (ix < -pCellW || ix > physW || iy < -pCellH || iy > physH) continue;

        ctx.drawImage(
          atlas,
          pChar[i] * pCellW,
          lvl * pCellH,
          pCellW,
          pCellH,
          ix,
          iy,
          pCellW,
          pCellH
        );
      }

      if (tNorm >= 1) {
        shieldMode = 'shattered';
      }
    } else if (shieldMode !== 'shattered') {
      let stillMoving = false;
      for (let i = 0; i < pCount; i++) {
        if (elapsed >= pNextSwap[i]) {
          pChar[i] = (pChar[i] + 1 + ((rand() * 9) | 0)) % CHAR_COUNT;
          pNextSwap[i] = elapsed + pSwapInterval[i] * (allSettledFlag ? 1 : 0.45);
        }

        if (pSettled[i]) {
          const settledRow = lightThemeActive ? 7 : 6;
          ctx.drawImage(
            atlas,
            pChar[i] * pCellW,
            settledRow * pCellH,
            pCellW,
            pCellH,
            (pTargetX[i] - halfPCellW) | 0,
            (pTargetY[i] - halfPCellH) | 0,
            pCellW,
            pCellH
          );
          continue;
        }

        stillMoving = true;
        const rawT = (formationTime - pDelay[i]) / pDuration[i];
        if (rawT <= 0) continue;

        let x;
        let y;
        let lvl = 6;

        if (rawT >= 1) {
          pSettled[i] = 1;
          x = pTargetX[i];
          y = pTargetY[i];
        } else {
          const e = easeOutQuint(rawT);
          const inv = 1 - e;
          x = inv * inv * pStartX[i] + 2 * inv * e * pCtrlX[i] + e * e * pTargetX[i];
          y = inv * inv * pStartY[i] + 2 * inv * e * pCtrlY[i] + e * e * pTargetY[i];
          lvl = e < 0.42 ? 4 : e < 0.82 ? 5 : 6;
        }

        pCurX[i] = x;
        pCurY[i] = y;

        const ix = (x - halfPCellW) | 0;
        const iy = (y - halfPCellH) | 0;
        if (ix < -pCellW || ix > physW || iy < -pCellH || iy > physH) continue;

        ctx.drawImage(
          atlas,
          pChar[i] * pCellW,
          lvl * pCellH,
          pCellW,
          pCellH,
          ix,
          iy,
          pCellW,
          pCellH
        );
      }

      if (!stillMoving && shieldMode === 'forming') {
        allSettledFlag = true;
        shieldMode = 'formed';
        revealHeadline();
      }
    }

    if (!REDUCED_MOTION) {
      rafId = requestAnimationFrame(renderFrame);
    }
  }

  let heroObserver = null;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      updateLayout();
      if (REDUCED_MOTION) startLoop();
    }, 140);
  };
  const onVisChange = () => {
    tabHidden = document.hidden;
    if (tabHidden) {
      stopLoop();
    } else {
      startLoop();
    }
  };
  window.addEventListener('resize', onResize, { passive: true });
  document.addEventListener('visibilitychange', onVisChange);

  // Scroll observer: shatter shield when leaving hero, re-form on return,
  // and pause rendering completely when hero is scrolled out of view.
  const heroSection = document.getElementById('hero') || canvas.parentElement;
  if (heroSection && 'IntersectionObserver' in window) {
    let seenHeroOnce = false;
    heroObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const ratio = entry.intersectionRatio;

          if (ratio === 0) {
            heroOffscreen = true;
            stopLoop();
          } else {
            heroOffscreen = false;
            startLoop();
          }

          if (!REDUCED_MOTION) {
            if (ratio >= 0.45) {
              if (seenHeroOnce) {
                reformShield();
              }
              seenHeroOnce = true;
            } else if (seenHeroOnce && ratio < 0.45 && ratio > 0) {
              shatterShield();
            }
          }
        }
      },
      { threshold: [0, 0.45] }
    );
    heroObserver.observe(heroSection);
  }

  const themeObserver = typeof MutationObserver !== 'undefined' && document.documentElement
    ? new MutationObserver(refreshThemePalette)
    : null;
  if (themeObserver) {
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  window.addEventListener('phishora:themechange', refreshThemePalette);

  window.addEventListener('pagehide', () => {
    stopLoop();
    clearTimeout(resizeTimer);
    if (heroObserver) heroObserver.disconnect();
    if (themeObserver) themeObserver.disconnect();
    window.removeEventListener('phishora:themechange', refreshThemePalette);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('visibilitychange', onVisChange);
  });

  updateLayout();
  startLoop();
})();
