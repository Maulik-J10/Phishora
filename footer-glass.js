/**
 * Phishora Footer — Coupled Rigid-Body Hanging Magnifying Glass Engine
 *
 * Coordinate Convention & Architecture:
 * - theta1: Cord swing angle CCW from downward vertical (+theta1 swings collar RIGHT: px = pinX + L1*sin(theta1)).
 * - theta2: CSS clockwise rotation of magnifying glass body (THETA_EQ = -124 deg -> lens upper-right, handle lower-left).
 * - psi2 = -theta2 shares identical CCW handedness with theta1 for exact double-pendulum physics.
 *
 * Wordmark Separation:
 * - Custom angular SVG wordmark (#footer-wordmark) has NO hover effects and stays visually static.
 * - Live optical 1.48x magnification aperture (#footer-lens-mag-word) mirrors exact vector size and coordinates
 *   of #footer-wordmark whenever the magnifying glass swings over it.
 */
(() => {
  'use strict';

  const footer = document.getElementById('footer');
  const stage = document.getElementById('footer-stage');
  const wordmark = document.getElementById('footer-wordmark');
  const cordWrap = document.getElementById('footer-cord-wrap');
  const glassRig = document.getElementById('footer-glass-rig');
  const glassSvg = glassRig ? glassRig.querySelector('.footer-glass-svg') : null;
  const glassShadow = document.getElementById('footer-glass-shadow');
  const lensGlint = document.getElementById('footer-lens-glint');
  const magWord = document.getElementById('footer-lens-mag-word');

  if (!footer || !stage || !wordmark || !cordWrap || !glassRig || !glassSvg || !magWord) return;

  const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let reducedMotion = motionQuery ? motionQuery.matches : false;

  // Exact SVG geometry ratios (viewBox 240x412):
  // Collar pivot eyelet (152, 214); lens center (120, 304); handle mid (120, 100)
  const EYELET_Y_RATIO = 214 / 412;
  const LENS_DX_RATIO = (120 - 152) / 412;
  const LENS_DY_RATIO = (304 - 214) / 412;
  const HANDLE_DX_RATIO = (120 - 152) / 412;
  const HANDLE_DY_RATIO = (100 - 214) / 412;
  const THETA_EQ = -(124 * Math.PI) / 180;
  const PSI_EQ = -THETA_EQ;
  const COM_DIST_RATIO = Math.hypot(32, 90) / 412;

  const MAG_ZOOM = 1.48;
  const GRAVITY = 2200;
  const M1 = 0.28;
  const M2 = 1.85;

  const FIXED_DT = 1 / 240;
  const MAX_ACCUM_DT = 0.05;
  const DAMP_1_STEP = Math.pow(0.962, 60 * FIXED_DT);
  const DAMP_2_STEP = Math.pow(0.968, 60 * FIXED_DT);
  const MAX_CORD_ANGLE = 0.68;
  const MAX_SWING_REL = 1.05;
  const MAX_DRAG_REL = 1.32;

  const STATE_IDLE = 0;
  const STATE_DRAGGING = 1;
  const STATE_SWINGING = 2;

  function detectInitialQuality() {
    const cores = navigator.hardwareConcurrency || 4;
    const mem = navigator.deviceMemory || 4;
    const saveData = Boolean(navigator.connection && navigator.connection.saveData);
    if (saveData || cores <= 2 || mem <= 2) return 'low';
    if (cores <= 4 || mem <= 4) return 'medium';
    return 'high';
  }

  let qualityTier = detectInitialQuality();
  glassRig.dataset.quality = qualityTier;

  let stageW = 1000;
  let stageH = 380;
  let pinX = 480;
  let pinY = 12;
  let cordLen = 110;
  let glassH = 290;
  let eyeletOffsetY = 150;
  let lensDx = -22.5;
  let lensDy = 63.3;
  let handleDx = -22.5;
  let handleDy = -80.1;
  let comDist = 67.2;
  let wordCenterX = 500;
  let wordCenterY = 178;

  // Cached world positions for glass air-wake & grab solver
  let curCollarX = 480;
  let curCollarY = 122;
  let curLensX = 540;
  let curLensY = 100;
  let curHandleX = 390;
  let curHandleY = 210;

  let theta1 = 0;
  let omega1 = 0;
  let theta2 = THETA_EQ;
  let omega2 = 0;
  let physicsAccum = 0;
  let animState = STATE_IDLE;

  let rafId = 0;
  let lastTs = 0;
  let isVisible = true;
  let isMoving = false;
  let slowFrameStreak = 0;

  // Grab-point drag IK state
  let activePointerId = null;
  let activePointerType = 'mouse';
  let dragStartClientX = 0;
  let dragStartClientY = 0;
  let dragMoved = false;
  let stageRectLeft = 0;
  let stageRectTop = 0;
  let grabLx = 0;
  let grabLy = 0;
  let grabRadius = 0;
  let grabLocalAngle = 0;
  let dragTargetTheta1 = 0;
  let dragTargetTheta2 = THETA_EQ;
  let prevRenderedTheta1 = 0;
  let prevRenderedTheta2 = THETA_EQ;
  let releaseVel1Ema = 0;
  let releaseVel2CssEma = 0;

  // Subtle air disturbance strictly around the magnifying glass itself
  let prevHoverX = 0;
  let prevHoverY = 0;
  let prevHoverTs = 0;
  let lastAirImpulseTs = 0;

  function normalizeAngleDiff(a) {
    let d = a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  function setMovingState(moving) {
    if (isMoving === moving) return;
    isMoving = moving;
    if (moving) {
      glassRig.classList.add('is-moving');
    } else {
      glassRig.classList.remove('is-moving');
    }
  }

  function syncStageOrigin() {
    const r = stage.getBoundingClientRect();
    stageRectLeft = r.left;
    stageRectTop = r.top;
  }

  function measureStage() {
    const stageRect = stage.getBoundingClientRect();
    const wordRect = wordmark.getBoundingClientRect();
    stageRectLeft = stageRect.left;
    stageRectTop = stageRect.top;
    stageW = Math.max(1, stageRect.width);
    stageH = Math.max(1, stageRect.height);

    pinX = cordWrap.offsetLeft ? cordWrap.offsetLeft + cordWrap.offsetWidth * 0.5 : stageW * 0.48;
    pinY = cordWrap.offsetTop || 11;
    cordLen = Math.max(18, cordWrap.offsetHeight - 4);
    glassH = Math.max(60, glassRig.offsetHeight || 280);
    eyeletOffsetY = glassH * EYELET_Y_RATIO;
    lensDx = glassH * LENS_DX_RATIO;
    lensDy = glassH * LENS_DY_RATIO;
    handleDx = glassH * HANDLE_DX_RATIO;
    handleDy = glassH * HANDLE_DY_RATIO;
    comDist = Math.max(30, glassH * COM_DIST_RATIO);

    // Mirror exact SVG wordmark box size into optical lens clone for crisp 1.48x alignment
    if (wordRect.width > 10 && wordRect.height > 4) {
      magWord.style.width = `${wordRect.width.toFixed(1)}px`;
      magWord.style.height = `${wordRect.height.toFixed(1)}px`;
    }

    wordCenterX = wordRect.left - stageRect.left + wordRect.width * 0.5;
    wordCenterY = wordRect.top - stageRect.top + wordRect.height * 0.5;
  }

  function stepFixedSubstep() {
    const l1 = Math.max(24, cordLen);
    const l2 = Math.max(28, comDist);

    let psi2 = -theta2;
    const phi2 = psi2 - PSI_EQ;
    const delta = theta1 - phi2;
    const sinD = Math.sin(delta);
    const cosD = Math.cos(delta);
    const denCommon = 2 * M1 + M2 - M2 * Math.cos(2 * delta);

    const num1 =
      -GRAVITY * (2 * M1 + M2) * Math.sin(theta1) -
      M2 * GRAVITY * Math.sin(theta1 - 2 * phi2) -
      2 * sinD * M2 * (omega2 * omega2 * l2 + omega1 * omega1 * l1 * cosD);
    const alpha1 = num1 / (l1 * denCommon);

    const num2 =
      2 *
      sinD *
      (omega1 * omega1 * l1 * (M1 + M2) +
        GRAVITY * (M1 + M2) * Math.cos(theta1) +
        omega2 * omega2 * l2 * M2 * cosD);
    const alpha2 = num2 / (l2 * denCommon);

    const pivotCouple = (phi2 - theta1) * 14.0;

    omega1 = (omega1 + (alpha1 + pivotCouple) * FIXED_DT) * DAMP_1_STEP;
    omega2 = (omega2 + alpha2 * FIXED_DT) * DAMP_2_STEP;

    theta1 += omega1 * FIXED_DT;
    psi2 += omega2 * FIXED_DT;

    if (theta1 > MAX_CORD_ANGLE) { theta1 = MAX_CORD_ANGLE; omega1 *= -0.35; }
    else if (theta1 < -MAX_CORD_ANGLE) { theta1 = -MAX_CORD_ANGLE; omega1 *= -0.35; }

    const relPsi = psi2 - PSI_EQ;
    if (relPsi > MAX_SWING_REL) { psi2 = PSI_EQ + MAX_SWING_REL; omega2 *= -0.35; }
    else if (relPsi < -MAX_SWING_REL) { psi2 = PSI_EQ - MAX_SWING_REL; omega2 *= -0.35; }

    theta2 = -psi2;
  }

  function renderGlass() {
    const s1 = Math.sin(theta1);
    const c1 = Math.cos(theta1);
    const s2 = Math.sin(theta2);
    const c2 = Math.cos(theta2);

    curCollarX = pinX + cordLen * s1;
    curCollarY = pinY + cordLen * c1;

    cordWrap.style.transform = `rotate(${(-theta1).toFixed(5)}rad)`;

    const offsetX = curCollarX - pinX;
    const offsetY = curCollarY - eyeletOffsetY;
    glassRig.style.transform = `translate3d(${offsetX.toFixed(1)}px, ${offsetY.toFixed(1)}px, 0) rotate(${theta2.toFixed(5)}rad)`;

    curLensX = curCollarX + (lensDx * c2 - lensDy * s2);
    curLensY = curCollarY + (lensDx * s2 + lensDy * c2);
    curHandleX = curCollarX + (handleDx * c2 - handleDy * s2);
    curHandleY = curCollarY + (handleDx * s2 + handleDy * c2);

    const dx = wordCenterX - curLensX;
    const dy = wordCenterY - curLensY;
    magWord.style.transform =
      `rotate(${(-theta2).toFixed(5)}rad) scale(${MAG_ZOOM}) ` +
      `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) translate(-50%, -50%)`;

    const swingDelta = Math.sin(theta2 - THETA_EQ);

    if (lensGlint && qualityTier !== 'low') {
      const gx = (-swingDelta * 7.5).toFixed(1);
      const gy = (Math.abs(swingDelta) * 2.5).toFixed(1);
      lensGlint.style.transform = `translate3d(${gx}px, ${gy}px, 0)`;
    }

    if (glassShadow && qualityTier !== 'low') {
      const shX = (swingDelta * 14).toFixed(1);
      const shY = (8 + Math.abs(swingDelta) * 8).toFixed(1);
      glassShadow.style.transform = `translate3d(calc(-50% + ${shX}px), ${shY}px, 0)`;
    }
  }

  function stopLoop() {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTs = 0;
    physicsAccum = 0;
    setMovingState(false);
  }

  function startLoop() {
    if (reducedMotion || rafId !== 0 || !isVisible || document.hidden) return;
    lastTs = 0;
    setMovingState(true);
    rafId = requestAnimationFrame(tick);
  }

  function nudge(impulseVel2Ccw, impulseVel1Ccw) {
    if (reducedMotion) return;
    animState = STATE_SWINGING;
    omega2 = Math.max(-7.5, Math.min(7.5, omega2 + impulseVel2Ccw));
    if (typeof impulseVel1Ccw === 'number') {
      omega1 = Math.max(-6.5, Math.min(6.5, omega1 + impulseVel1Ccw));
    }
    startLoop();
  }

  function downshiftQualityIfSlow(rawFrameMs) {
    if (qualityTier === 'low' || animState === STATE_DRAGGING) return;
    if (rawFrameMs > 30) {
      slowFrameStreak++;
      if (slowFrameStreak >= 6) {
        slowFrameStreak = 0;
        qualityTier = qualityTier === 'high' ? 'medium' : 'low';
        glassRig.dataset.quality = qualityTier;
        if (qualityTier === 'low' && lensGlint) {
          lensGlint.style.transform = '';
        }
      }
    } else if (slowFrameStreak > 0) {
      slowFrameStreak = 0;
    }
  }

  function tick(ts) {
    if (!isVisible || document.hidden || reducedMotion) {
      rafId = 0;
      lastTs = 0;
      physicsAccum = 0;
      setMovingState(false);
      return;
    }
    if (lastTs === 0) lastTs = ts;
    const rawMs = Math.max(0, ts - lastTs);
    downshiftQualityIfSlow(rawMs);
    const dt = Math.min(rawMs * 0.001, MAX_ACCUM_DT);
    lastTs = ts;

    if (animState === STATE_DRAGGING) {
      const safeDt = Math.max(0.002, dt);
      const followAlpha = 1 - Math.exp(-44 * safeDt);
      prevRenderedTheta1 = theta1;
      prevRenderedTheta2 = theta2;

      theta1 += (dragTargetTheta1 - theta1) * followAlpha;
      theta2 += normalizeAngleDiff(dragTargetTheta2 - theta2) * followAlpha;

      const v1 = Math.max(-10, Math.min(10, (theta1 - prevRenderedTheta1) / safeDt));
      const v2 = Math.max(-12, Math.min(12, normalizeAngleDiff(theta2 - prevRenderedTheta2) / safeDt));
      releaseVel1Ema = releaseVel1Ema * 0.55 + v1 * 0.45;
      releaseVel2CssEma = releaseVel2CssEma * 0.55 + v2 * 0.45;

      physicsAccum = 0;
      renderGlass();
      rafId = requestAnimationFrame(tick);
      return;
    }

    physicsAccum = Math.min(physicsAccum + dt, MAX_ACCUM_DT);
    while (physicsAccum >= FIXED_DT) {
      stepFixedSubstep();
      physicsAccum -= FIXED_DT;
    }
    renderGlass();

    const resting =
      Math.abs(theta1) < 0.0008 &&
      Math.abs(theta2 - THETA_EQ) < 0.0008 &&
      Math.abs(omega1) < 0.002 &&
      Math.abs(omega2) < 0.002;

    if (resting) {
      theta1 = 0;
      theta2 = THETA_EQ;
      omega1 = 0;
      omega2 = 0;
      animState = STATE_IDLE;
      renderGlass();
      stopLoop();
      return;
    }

    rafId = requestAnimationFrame(tick);
  }

  // =========================================================================
  // Position-Based Grab-Point Inverse Kinematics Solver
  // =========================================================================
  function solveDragTarget(clientX, clientY) {
    const lx = clientX - stageRectLeft;
    const ly = clientY - stageRectTop;

    let t1 = dragTargetTheta1;
    let t2 = dragTargetTheta2;
    const nearCollar = grabRadius < glassH * 0.08;

    for (let iter = 0; iter < 2; iter++) {
      const px = pinX + cordLen * Math.sin(t1);
      const py = pinY + cordLen * Math.cos(t1);

      if (nearCollar) {
        t2 = THETA_EQ - t1 * 0.35;
      } else {
        const aimAngle = Math.atan2(ly - py, lx - px);
        const exactT2 = aimAngle - grabLocalAngle;
        const deltaT2 = normalizeAngleDiff(exactT2 - t2);
        const relT2 = Math.max(-MAX_DRAG_REL, Math.min(MAX_DRAG_REL, (t2 + deltaT2) - THETA_EQ));
        t2 = THETA_EQ + relT2;
      }

      const c2 = Math.cos(t2);
      const s2 = Math.sin(t2);
      const gx = grabLx * c2 - grabLy * s2;
      const gy = grabLx * s2 + grabLy * c2;

      const wantCollarX = lx - gx;
      const wantCollarY = ly - gy;
      const safeCollarDy = Math.max(cordLen * 0.35, wantCollarY - pinY);
      const rawT1 = Math.atan2(wantCollarX - pinX, safeCollarDy);
      t1 = Math.max(-MAX_CORD_ANGLE, Math.min(MAX_CORD_ANGLE, rawT1));
    }

    if (!nearCollar) {
      const pxFinal = pinX + cordLen * Math.sin(t1);
      const pyFinal = pinY + cordLen * Math.cos(t1);
      const aimFinal = Math.atan2(ly - pyFinal, lx - pxFinal);
      const dFinal = normalizeAngleDiff(aimFinal - grabLocalAngle - t2);
      const relFinal = Math.max(-MAX_DRAG_REL, Math.min(MAX_DRAG_REL, (t2 + dFinal) - THETA_EQ));
      t2 = THETA_EQ + relFinal;
    }

    dragTargetTheta1 = t1;
    dragTargetTheta2 = t2;
  }

  function onStagePointerMove(e) {
    if (!isVisible || e.pointerType !== 'mouse' || reducedMotion) return;
    if (animState === STATE_DRAGGING || activePointerId !== null) return;

    const now = performance.now();
    if (prevHoverTs === 0) {
      prevHoverX = e.clientX;
      prevHoverY = e.clientY;
      prevHoverTs = now;
      return;
    }

    const dtMs = now - prevHoverTs;
    const dx = e.clientX - prevHoverX;
    const dy = e.clientY - prevHoverY;
    prevHoverX = e.clientX;
    prevHoverY = e.clientY;
    prevHoverTs = now;

    if (dtMs < 6 || dtMs > 120 || now - lastAirImpulseTs < 150) return;

    const lx = e.clientX - stageRectLeft;
    const ly = e.clientY - stageRectTop;
    const distLens = Math.hypot(lx - curLensX, ly - curLensY);
    const distHandle = Math.hypot(lx - curHandleX, ly - curHandleY);
    const minDist = Math.min(distLens, distHandle);
    const airRadius = glassH * 0.34;
    if (minDist > airRadius) return;

    const vx = (dx / dtMs) * 1000;
    const speed = Math.hypot(vx, (dy / dtMs) * 1000);
    if (speed < 180) return;

    const proximityGain = 1 - minDist / airRadius;
    const cappedImpulseCcw = Math.max(-0.3, Math.min(0.3, (vx / 1400) * proximityGain));
    if (Math.abs(cappedImpulseCcw) > 0.04) {
      lastAirImpulseTs = now;
      nudge(cappedImpulseCcw * 0.35, cappedImpulseCcw * 0.85);
    }
  }

  function releaseCaptureSafe(pointerId) {
    if (pointerId === null || typeof glassSvg.releasePointerCapture !== 'function') return;
    try {
      if (typeof glassSvg.hasPointerCapture !== 'function' || glassSvg.hasPointerCapture(pointerId)) {
        glassSvg.releasePointerCapture(pointerId);
      }
    } catch (_) {
      // Ignore synthetic / uncaptured pointer ids
    }
  }

  function finalizePointerSession(triggerTapOrMomentum) {
    if (activePointerId === null && animState !== STATE_DRAGGING) return;
    const pid = activePointerId;
    const wasDragging = animState === STATE_DRAGGING;
    const wasMoved = dragMoved;

    releaseCaptureSafe(pid);
    activePointerId = null;
    dragMoved = false;
    glassRig.classList.remove('is-dragging');

    if (!triggerTapOrMomentum) {
      if (wasDragging && !reducedMotion) {
        animState = STATE_SWINGING;
        startLoop();
      } else {
        animState = (Math.abs(theta1) > 0.001 || Math.abs(theta2 - THETA_EQ) > 0.001) ? STATE_SWINGING : STATE_IDLE;
      }
      return;
    }

    if (!wasMoved) {
      const lx = dragStartClientX - stageRectLeft;
      const tapSide = lx >= curCollarX ? -1 : 1;
      nudge(tapSide * 2.1, tapSide * 1.1);
      return;
    }

    if (wasDragging) {
      animState = STATE_SWINGING;
      omega1 = Math.max(-5.5, Math.min(5.5, releaseVel1Ema * 0.72));
      omega2 = Math.max(-6.5, Math.min(6.5, -releaseVel2CssEma * 0.72));
      startLoop();
    }
  }

  function onPointerDown(e) {
    if (reducedMotion || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.pointerType === 'mouse' && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }

    if (activePointerId !== null) {
      finalizePointerSession(false);
    }

    syncStageOrigin();
    activePointerId = e.pointerId;
    activePointerType = e.pointerType || 'mouse';
    dragStartClientX = e.clientX;
    dragStartClientY = e.clientY;
    dragMoved = false;

    curCollarX = pinX + cordLen * Math.sin(theta1);
    curCollarY = pinY + cordLen * Math.cos(theta1);
    const lx = e.clientX - stageRectLeft;
    const ly = e.clientY - stageRectTop;
    const rx = lx - curCollarX;
    const ry = ly - curCollarY;
    const c2 = Math.cos(theta2);
    const s2 = Math.sin(theta2);
    grabLx = rx * c2 + ry * s2;
    grabLy = -rx * s2 + ry * c2;
    grabRadius = Math.hypot(grabLx, grabLy);
    grabLocalAngle = Math.atan2(grabLy, grabLx);

    dragTargetTheta1 = theta1;
    dragTargetTheta2 = theta2;
    releaseVel1Ema = 0;
    releaseVel2CssEma = 0;

    if (typeof glassSvg.setPointerCapture === 'function') {
      try {
        glassSvg.setPointerCapture(e.pointerId);
      } catch (_) {
        // Ignore synthetic events in non-DOM test harnesses
      }
    }
  }

  function onPointerMove(e) {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const dx = e.clientX - dragStartClientX;
    const dy = e.clientY - dragStartClientY;

    if (animState !== STATE_DRAGGING) {
      if (Math.hypot(dx, dy) < 6) return;
      if (activePointerType === 'touch' && Math.abs(dy) > Math.abs(dx) * 1.15) {
        releaseCaptureSafe(activePointerId);
        activePointerId = null;
        return;
      }
      animState = STATE_DRAGGING;
      dragMoved = true;
      glassRig.classList.add('is-dragging');
      omega1 = 0;
      omega2 = 0;
      dragTargetTheta1 = theta1;
      dragTargetTheta2 = theta2;
      startLoop();
    }

    solveDragTarget(e.clientX, e.clientY);
  }

  function onPointerUp(e) {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    finalizePointerSession(true);
  }

  function onPointerCancelOrBlur(e) {
    if (activePointerId === null) return;
    if (e && typeof e.pointerId === 'number' && e.pointerId !== activePointerId) return;
    finalizePointerSession(false);
  }

  function preventNativeInterference(e) {
    e.preventDefault();
  }

  function onKeyDown(e) {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      nudge(-2.4, 1.1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      nudge(2.4, -1.1);
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      const dir = theta2 >= THETA_EQ ? 2.2 : -2.2;
      nudge(dir, dir * 0.45);
    }
  }

  glassSvg.addEventListener('pointerdown', onPointerDown);
  glassSvg.addEventListener('dblclick', preventNativeInterference);
  glassSvg.addEventListener('dragstart', preventNativeInterference);
  glassSvg.addEventListener('lostpointercapture', onPointerCancelOrBlur);
  glassRig.addEventListener('keydown', onKeyDown);
  stage.addEventListener('pointermove', onStagePointerMove, { passive: true });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancelOrBlur);
  window.addEventListener('blur', onPointerCancelOrBlur);

  let resizeTimer = 0;
  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      measureStage();
      renderGlass();
    }, 80);
  }
  const ro = 'ResizeObserver' in window ? new ResizeObserver(onResize) : null;
  if (ro) ro.observe(stage);
  window.addEventListener('resize', onResize, { passive: true });

  let scrollSyncTimer = 0;
  function syncRectOnScroll() {
    if (scrollSyncTimer) return;
    scrollSyncTimer = window.setTimeout(() => {
      scrollSyncTimer = 0;
      syncStageOrigin();
    }, 64);
  }
  window.addEventListener('scroll', syncRectOnScroll, { passive: true });

  function onMotionChange(e) {
    reducedMotion = e.matches;
    if (reducedMotion) {
      finalizePointerSession(false);
      theta1 = 0;
      theta2 = THETA_EQ;
      omega1 = 0;
      omega2 = 0;
      animState = STATE_IDLE;
      renderGlass();
      stopLoop();
    }
  }
  if (motionQuery && motionQuery.addEventListener) {
    motionQuery.addEventListener('change', onMotionChange);
  }

  function onVisChange() {
    if (document.hidden) {
      finalizePointerSession(false);
      stopLoop();
    } else if (!reducedMotion && isVisible && (Math.abs(theta1) > 0.001 || Math.abs(theta2 - THETA_EQ) > 0.001 || Math.abs(omega2) > 0.002)) {
      startLoop();
    }
  }
  document.addEventListener('visibilitychange', onVisChange);

  let io = null;
  if ('IntersectionObserver' in window) {
    io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          isVisible = entry.intersectionRatio > 0;
          if (isVisible) {
            measureStage();
            if (!reducedMotion && (Math.abs(theta1) > 0.001 || Math.abs(theta2 - THETA_EQ) > 0.001 || Math.abs(omega2) > 0.002)) {
              startLoop();
            } else {
              renderGlass();
            }
          } else {
            finalizePointerSession(false);
            stopLoop();
          }
        }
      },
      { threshold: [0] }
    );
    io.observe(footer);
  }

  window.addEventListener('pagehide', () => {
    finalizePointerSession(false);
    stopLoop();
    clearTimeout(resizeTimer);
    clearTimeout(scrollSyncTimer);
    if (ro) ro.disconnect();
    if (io) io.disconnect();
    if (motionQuery && motionQuery.removeEventListener) {
      motionQuery.removeEventListener('change', onMotionChange);
    }
    glassSvg.removeEventListener('pointerdown', onPointerDown);
    glassSvg.removeEventListener('dblclick', preventNativeInterference);
    glassSvg.removeEventListener('dragstart', preventNativeInterference);
    glassSvg.removeEventListener('lostpointercapture', onPointerCancelOrBlur);
    glassRig.removeEventListener('keydown', onKeyDown);
    stage.removeEventListener('pointermove', onStagePointerMove);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancelOrBlur);
    window.removeEventListener('blur', onPointerCancelOrBlur);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('scroll', syncRectOnScroll);
    document.removeEventListener('visibilitychange', onVisChange);
  });

  // Start calm in IDLE state at -124 deg slant (handle down-left, lens up-right)
  measureStage();
  renderGlass();
})();
