/**
 * Phishora Hero — Ultra-smooth ASCII Shield Engine
 *
 * Performance & zero-stutter architecture:
 * 1. Pre-rendered offscreen glyph sprite atlas (zero per-frame fillText overhead).
 * 2. Flat typed arrays for both background grid & shield particles (zero GC pauses).
 * 3. Opaque 2D canvas backing store (alpha: false) with DPR capped at 2.
 * 4. dt-clamped requestAnimationFrame loop with smooth quintic easing (zero overshoot/glitch).
 * 5. No ctx.shadowBlur in the render loop — ambient glow is handled on the GPU compositor.
 */
(() => {
  'use strict';

  const canvas = document.getElementById('ascii-canvas');
  const stageEl = document.querySelector('.hero-stage');
  const statusEl = document.getElementById('shield-status');
  const replayBtn = document.getElementById('replay-btn');

  if (!canvas || !stageEl) return;

  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
  if (!ctx) return;

  // Crisp monospace ASCII character set (balanced visual density)
  const CHARS = '0123456789ABCDEF#$%&*+=<>/?[]{}~^@';
  const CHAR_COUNT = CHARS.length;

  // Phosphor green ramp from deep background matrix -> bright shield rim
  const PALETTE = [
    '#072211', // 0: deepest ambient
    '#0c391c', // 1: dim ambient
    '#125429', // 2: mid ambient
    '#187738', // 3: active stream
    '#20a84d', // 4: bright green
    '#34d36e', // 5: shield interior
    '#7df2a4', // 6: shield rim highlight
    '#dcffea', // 7: crest / scan highlight
  ];
  const LEVELS = PALETTE.length;

  const BG_COLOR = '#020603';
  const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Dynamic viewport state
  let width = 0;
  let height = 0;
  let dpr = 1;
  let cellW = 14;
  let cellH = 18;
  let fontSize = 14;
  let cols = 0;
  let rows = 0;
  let gridCount = 0;

  // Shield center & radius in CSS pixels
  let shieldCx = 0;
  let shieldCy = 0;
  let shieldRadius = 180;

  // Offscreen glyph atlas (pre-rendered at device pixel ratio)
  let atlas = null;
  let atlasCellW = 0;
  let atlasCellH = 0;

  // Background ASCII grid (flat typed arrays)
  let bgChar = new Uint8Array(0);
  let bgLevel = new Uint8Array(0);
  let bgNextSwap = new Float32Array(0);
  let bgSwapInterval = new Float32Array(0);
  let bgPhase = new Float32Array(0);

  // Shield joining particles (flat typed arrays)
  let pCount = 0;
  let pStartX = new Float32Array(0);
  let pStartY = new Float32Array(0);
  let pCtrlX = new Float32Array(0);
  let pCtrlY = new Float32Array(0);
  let pTargetX = new Float32Array(0);
  let pTargetY = new Float32Array(0);
  let pCurX = new Float32Array(0);
  let pCurY = new Float32Array(0);
  let pDelay = new Float32Array(0);
  let pDuration = new Float32Array(0);
  let pBaseLevel = new Uint8Array(0); // 4..7 depending on rim/check/interior
  let pKind = new Uint8Array(0); // 0 = fill, 1 = outer rim, 2 = inner emblem
  let pChar = new Uint8Array(0);
  let pNextSwap = new Float32Array(0);
  let pSwapInterval = new Float32Array(0);
  let pRelY = new Float32Array(0); // normalized -1..1 for shimmer wave

  // Animation clock & state
  let rafId = 0;
  let lastTs = 0;
  let elapsed = 0;
  let formationTime = 0;
  let formationComplete = false;
  let resizeTimer = 0;
  let paused = false;

  // Pointer interaction (smoothly damped, zero jank)
  let ptrX = -9999;
  let ptrY = -9999;
  let smoothPtrX = -9999;
  let smoothPtrY = -9999;
  let ptrActive = 0;

  // Deterministic-feeling fast PRNG (xorshift32) for consistent organic scatter
  let rngState = 0x5f3759df;
  function rand() {
    let x = rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    rngState = x >>> 0;
    return rngState / 4294967296;
  }

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  // Smooth quintic deceleration — crisp lock-in with zero overshoot or jitter
  function easeOutQuint(t) {
    const inv = 1 - t;
    return 1 - inv * inv * inv * inv * inv;
  }

  /**
   * Build the offscreen sprite atlas so every ASCII character across every green
   * luminance level is drawn with a single GPU-friendly drawImage() blit.
   */
  function buildAtlas() {
    atlas = document.createElement('canvas');
    atlasCellW = Math.ceil(cellW * dpr);
    atlasCellH = Math.ceil(cellH * dpr);
    atlas.width = atlasCellW * CHAR_COUNT;
    atlas.height = atlasCellH * LEVELS;

    const actx = atlas.getContext('2d');
    if (!actx) return;

    actx.clearRect(0, 0, atlas.width, atlas.height);
    actx.font = `600 ${Math.round(fontSize * dpr)}px "JetBrains Mono", ui-monospace, Consolas, monospace`;
    actx.textAlign = 'center';
    actx.textBaseline = 'middle';

    const halfW = atlasCellW * 0.5;
    const halfH = atlasCellH * 0.5;

    for (let lvl = 0; lvl < LEVELS; lvl++) {
      actx.fillStyle = PALETTE[lvl];
      const rowY = lvl * atlasCellH + halfH;
      for (let c = 0; c < CHAR_COUNT; c++) {
        actx.fillText(CHARS[c], c * atlasCellW + halfW, rowY);
      }
    }
  }

  /**
   * Smooth parametric shield contour in normalized coordinates (nx, ny in [-1, 1]).
   * Returns:
   *   0 = outside
   *   1 = interior fill
   *   2 = outer rim border
   *   3 = inner bevel ring / checkmark core
   */
  function shieldTopY(ax) {
    // Classic peaked shield crest: slightly higher at center (ax=0), sweeping gently down to shoulder
    const t = Math.min(1, ax / 0.80);
    return -0.94 + 0.24 * Math.pow(t, 1.35);
  }

  function shieldHalfWidth(ny) {
    if (ny < -0.70) return 0.80;
    if (ny < -0.02) {
      // Smoothly tapered straight upper sides
      const t = (ny + 0.70) / 0.68;
      return 0.80 - 0.05 * t;
    }
    // Sweeping parabolic curve to crisp bottom apex
    const t = Math.min(1, (ny + 0.02) / 0.96);
    return 0.75 * Math.pow(Math.max(0, 1 - t), 0.74);
  }

  function sampleShield(nx, ny) {
    const ax = Math.abs(nx);
    if (ax > 0.80 || ny > 0.94) return 0;

    const topY = shieldTopY(ax);
    if (ny < topY) return 0;

    const hw = shieldHalfWidth(ny);
    if (ax > hw) return 0;

    // Smooth distance to nearest shield edge
    const distTop = ny - topY;
    const distSide = hw - ax;
    const distBottom = (0.94 - ny) * 0.92;
    const edgeDist = Math.min(distTop, distSide, distBottom);

    // Outer bright phosphor rim
    if (edgeDist < 0.085) return 2;

    // Subtle secondary inner frame
    if (edgeDist > 0.145 && edgeDist < 0.195) return 3;

    // Central luminous checkmark emblem
    const d1 = distToSegment(nx, ny, -0.30, 0.00, -0.07, 0.24);
    const d2 = distToSegment(nx, ny, -0.07, 0.24, 0.34, -0.26);
    if (d1 < 0.082 || d2 < 0.082) return 3;

    return 1;
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const cx = x1 + t * dx;
    const cy = y1 + t * dy;
    return Math.hypot(px - cx, py - cy);
  }

  function allocateGrid() {
    cols = Math.ceil(width / cellW) + 1;
    rows = Math.ceil(height / cellH) + 1;
    gridCount = cols * rows;

    bgChar = new Uint8Array(gridCount);
    bgLevel = new Uint8Array(gridCount);
    bgNextSwap = new Float32Array(gridCount);
    bgSwapInterval = new Float32Array(gridCount);
    bgPhase = new Float32Array(gridCount);

    for (let i = 0; i < gridCount; i++) {
      bgChar[i] = (rand() * CHAR_COUNT) | 0;
      const r = rand();
      bgLevel[i] = r < 0.5 ? 0 : r < 0.82 ? 1 : 2;
      bgSwapInterval[i] = 0.22 + rand() * 1.15;
      bgNextSwap[i] = rand() * bgSwapInterval[i];
      bgPhase[i] = rand() * Math.PI * 2;
    }
  }

  function buildShieldParticles() {
    // Sample tightly on a uniform cell grid inside the shield bounding box
    const stepX = Math.max(10, Math.round(cellW * 0.88));
    const stepY = Math.max(12, Math.round(cellH * 0.84));

    const tempX = [];
    const tempY = [];
    const tempKind = [];
    const tempRelY = [];

    const minX = -shieldRadius;
    const maxX = shieldRadius;
    const minY = -shieldRadius;
    const maxY = shieldRadius;

    for (let dy = minY; dy <= maxY; dy += stepY) {
      const ny = dy / shieldRadius;
      for (let dx = minX; dx <= maxX; dx += stepX) {
        const nx = dx / shieldRadius;
        const sample = sampleShield(nx, ny);
        if (sample === 0) continue;

        tempX.push(shieldCx + dx);
        tempY.push(shieldCy + dy);
        tempKind.push(sample);
        tempRelY.push(ny);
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
    pDelay = new Float32Array(pCount);
    pDuration = new Float32Array(pCount);
    pBaseLevel = new Uint8Array(pCount);
    pKind = new Uint8Array(pCount);
    pChar = new Uint8Array(pCount);
    pNextSwap = new Float32Array(pCount);
    pSwapInterval = new Float32Array(pCount);
    pRelY = new Float32Array(pCount);

    for (let i = 0; i < pCount; i++) {
      const tx = tempX[i];
      const ty = tempY[i];
      const kind = tempKind[i];

      pTargetX[i] = tx;
      pTargetY[i] = ty;
      pKind[i] = kind;
      pRelY[i] = tempRelY[i];
      pChar[i] = (rand() * CHAR_COUNT) | 0;

      // Base brightness level: outer rim & checkmark pop sharply over interior
      if (kind === 3) {
        pBaseLevel[i] = 7;
      } else if (kind === 2) {
        pBaseLevel[i] = 6;
      } else {
        pBaseLevel[i] = rand() < 0.35 ? 4 : 5;
      }

      // Smooth curved joining paths coming from around the hero canvas
      const angle = Math.atan2(ty - shieldCy, tx - shieldCx) + (rand() - 0.5) * 1.1;
      const spread = Math.max(width, height) * (0.28 + rand() * 0.42);
      const sx = shieldCx + Math.cos(angle) * spread;
      const sy = shieldCy + Math.sin(angle) * spread;

      // Subtle tangential swirl control point so glyphs glide smoothly into place
      const swirlSign = i % 2 === 0 ? 1 : -1;
      const swirlAmt = (0.14 + rand() * 0.22) * spread * swirlSign;
      const midX = (sx + tx) * 0.5 - Math.sin(angle) * swirlAmt;
      const midY = (sy + ty) * 0.5 + Math.cos(angle) * swirlAmt;

      pStartX[i] = sx;
      pStartY[i] = sy;
      pCtrlX[i] = midX;
      pCtrlY[i] = midY;
      pCurX[i] = sx;
      pCurY[i] = sy;

      // Outer rim joins first, inner checkmark snaps in cleanly right after
      const distNorm = Math.hypot(tx - shieldCx, ty - shieldCy) / shieldRadius;
      const baseDelay = kind === 2 ? 0.08 : kind === 1 ? 0.26 : 0.48;
      pDelay[i] = baseDelay + distNorm * 0.28 + rand() * 0.35;
      pDuration[i] = 1.45 + rand() * 0.72;

      pSwapInterval[i] = kind === 1 ? 0.14 + rand() * 0.36 : 0.18 + rand() * 0.44;
      pNextSwap[i] = rand() * pSwapInterval[i];
    }
  }

  function updateLayout() {
    const rect = canvas.parentElement.getBoundingClientRect();
    width = Math.max(1, Math.floor(rect.width));
    height = Math.max(1, Math.floor(rect.height));
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Responsive monospace cell size
    fontSize = width < 640 ? 11 : width < 1080 ? 12.5 : 13.5;
    cellW = Math.round(fontSize * 0.92);
    cellH = Math.round(fontSize * 1.24);

    // Anchor the shield precisely in the center of the open .hero-stage slot
    const stageRect = stageEl.getBoundingClientRect();
    shieldCx = stageRect.left - rect.left + stageRect.width * 0.5;
    shieldCy = stageRect.top - rect.top + stageRect.height * 0.5;
    shieldRadius = Math.min(stageRect.width, stageRect.height) * 0.43;

    rngState = 0x5f3759df;
    buildAtlas();
    allocateGrid();
    buildShieldParticles();

    if (REDUCED_MOTION) {
      formationTime = 10;
      formationComplete = true;
      setStatus('SHIELD ACTIVE');
    }
  }

  function setStatus(text) {
    if (statusEl && statusEl.textContent !== text) {
      statusEl.textContent = text;
    }
  }

  function replayFormation() {
    formationTime = 0;
    formationComplete = false;
    setStatus('SHIELD INITIALIZING...');

    for (let i = 0; i < pCount; i++) {
      const tx = pTargetX[i];
      const ty = pTargetY[i];
      const angle = Math.atan2(ty - shieldCy, tx - shieldCx) + (rand() - 0.5) * 1.2;
      const spread = Math.max(width, height) * (0.28 + rand() * 0.42);
      const sx = shieldCx + Math.cos(angle) * spread;
      const sy = shieldCy + Math.sin(angle) * spread;
      const swirlSign = (i + ((elapsed * 10) | 0)) % 2 === 0 ? 1 : -1;
      const swirlAmt = (0.14 + rand() * 0.22) * spread * swirlSign;

      pStartX[i] = sx;
      pStartY[i] = sy;
      pCtrlX[i] = (sx + tx) * 0.5 - Math.sin(angle) * swirlAmt;
      pCtrlY[i] = (sy + ty) * 0.5 + Math.cos(angle) * swirlAmt;
      pCurX[i] = sx;
      pCurY[i] = sy;
    }
  }

  function renderFrame(ts) {
    if (paused) return;

    if (lastTs === 0) lastTs = ts;
    // Clamp dt so tab switches never cause jumpy frames
    const dt = Math.min((ts - lastTs) * 0.001, 0.05);
    lastTs = ts;

    elapsed += dt;
    if (!REDUCED_MOTION) {
      formationTime += dt;
    }

    // Smoothly damp pointer tracking
    if (ptrActive > 0) {
      smoothPtrX += (ptrX - smoothPtrX) * 0.16;
      smoothPtrY += (ptrY - smoothPtrY) * 0.16;
    }

    // Solid opaque clear (zero ghosting, ultra fast)
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, width, height);

    if (!atlas) {
      rafId = requestAnimationFrame(renderFrame);
      return;
    }

    const srcW = atlasCellW;
    const srcH = atlasCellH;
    const halfCellW = cellW * 0.5;
    const halfCellH = cellH * 0.5;
    const scanBand = ((elapsed * 0.55) % 2.8) - 1.4; // vertical phosphor pulse across shield
    const ptrRadiusSq = 120 * 120;

    // 1. Draw continuously changing green ASCII background grid
    const waveSpeed = elapsed * 1.15;
    let idx = 0;
    for (let r = 0; r < rows; r++) {
      const y = r * cellH;
      const rowWave = Math.sin(r * 0.24 - waveSpeed) * 0.5 + 0.5;
      for (let c = 0; c < cols; c++, idx++) {
        // Mutate ASCII character smoothly at its own staggered interval
        if (elapsed >= bgNextSwap[idx]) {
          bgChar[idx] = (bgChar[idx] + 1 + ((rand() * 7) | 0)) % CHAR_COUNT;
          bgNextSwap[idx] = elapsed + bgSwapInterval[idx];
        }

        const x = c * cellW;
        let lvl = bgLevel[idx];

        // Subtle sweeping phosphor shimmer across the ambient grid
        const colPulse = Math.sin(c * 0.14 + bgPhase[idx] + elapsed * 0.9);
        if (rowWave > 0.88 && colPulse > 0.45 && lvl < 3) {
          lvl = lvl + 1;
        }

        // Gentle pointer glow on ambient characters
        if (ptrActive > 0) {
          const dx = x + halfCellW - smoothPtrX;
          const dy = y + halfCellH - smoothPtrY;
          const dSq = dx * dx + dy * dy;
          if (dSq < ptrRadiusSq) {
            const boost = dSq < 42 * 42 ? 2 : 1;
            lvl = Math.min(4, lvl + boost);
          }
        }

        ctx.drawImage(
          atlas,
          bgChar[idx] * srcW,
          lvl * srcH,
          srcW,
          srcH,
          x,
          y,
          cellW,
          cellH
        );
      }
    }

    // 2. Update & draw converging ASCII Shield particles
    let allSettled = true;
    for (let i = 0; i < pCount; i++) {
      // Continuously mutate ASCII character inside the shield (faster while joining)
      if (elapsed >= pNextSwap[i]) {
        pChar[i] = (pChar[i] + 1 + ((rand() * 9) | 0)) % CHAR_COUNT;
        const speedFactor = formationComplete ? 1 : 0.42;
        pNextSwap[i] = elapsed + pSwapInterval[i] * speedFactor;
      }

      const rawT = (formationTime - pDelay[i]) / pDuration[i];
      let x;
      let y;
      let lvl = pBaseLevel[i];

      if (rawT <= 0) {
        allSettled = false;
        // Waiting subtly outside before gliding inward
        x = pStartX[i];
        y = pStartY[i];
        lvl = 2;
      } else if (rawT < 1) {
        allSettled = false;
        const e = easeOutQuint(rawT);
        const inv = 1 - e;
        // Quadratic Bezier curve for silky, zero-glitch joining trajectory
        x = inv * inv * pStartX[i] + 2 * inv * e * pCtrlX[i] + e * e * pTargetX[i];
        y = inv * inv * pStartY[i] + 2 * inv * e * pCtrlY[i] + e * e * pTargetY[i];
        // Brighten smoothly as glyph locks into the shield silhouette
        lvl = Math.min(7, Math.max(3, Math.round(3 + e * (pBaseLevel[i] - 3))));
      } else {
        // Locked crisply into the shield geometry with zero drift
        x = pTargetX[i];
        y = pTargetY[i];

        // Flowing vertical energy scan wave over the formed shield
        const distToScan = Math.abs(pRelY[i] - scanBand);
        if (distToScan < 0.2) {
          lvl = Math.min(7, lvl + (distToScan < 0.085 ? 2 : 1));
        }

        // Interactive hover shimmer
        if (ptrActive > 0) {
          const dx = x - smoothPtrX;
          const dy = y - smoothPtrY;
          const dSq = dx * dx + dy * dy;
          if (dSq < 110 * 110) {
            lvl = 7;
            if (dSq < 54 * 54) {
              const push = (1 - Math.sqrt(dSq) / 54) * 3.5;
              x += (dx / (Math.sqrt(dSq) + 1)) * push;
              y += (dy / (Math.sqrt(dSq) + 1)) * push;
            }
          }
        }
      }

      // Skip drawing particles completely outside the viewport
      if (x < -cellW || x > width + cellW || y < -cellH || y > height + cellH) {
        continue;
      }

      pCurX[i] = x;
      pCurY[i] = y;

      ctx.drawImage(
        atlas,
        pChar[i] * srcW,
        lvl * srcH,
        srcW,
        srcH,
        x - halfCellW,
        y - halfCellH,
        cellW,
        cellH
      );
    }

    if (allSettled && !formationComplete) {
      formationComplete = true;
      setStatus('SHIELD ACTIVE');
    }

    rafId = requestAnimationFrame(renderFrame);
  }

  // Event listeners
  if (replayBtn) {
    replayBtn.addEventListener('click', () => {
      if (REDUCED_MOTION) return;
      replayFormation();
    });
  }

  const heroEl = canvas.parentElement;
  heroEl.addEventListener(
    'pointermove',
    (e) => {
      const rect = heroEl.getBoundingClientRect();
      ptrX = e.clientX - rect.left;
      ptrY = e.clientY - rect.top;
      if (ptrActive === 0) {
        smoothPtrX = ptrX;
        smoothPtrY = ptrY;
      }
      ptrActive = 1;
    },
    { passive: true }
  );

  heroEl.addEventListener(
    'pointerleave',
    () => {
      ptrActive = 0;
    },
    { passive: true }
  );

  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      updateLayout();
    }, 120);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      paused = true;
      cancelAnimationFrame(rafId);
    } else {
      paused = false;
      lastTs = 0;
      rafId = requestAnimationFrame(renderFrame);
    }
  });

  // Boot cleanly
  updateLayout();
  rafId = requestAnimationFrame(renderFrame);
})();
