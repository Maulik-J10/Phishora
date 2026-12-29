/**
 * Theme toggle (dark mode default, static navbar) +
 * per-note scroll-triggered arrival (one after another as you scroll).
 */
(() => {
  'use strict';

  // Single theme toggle button + 3-layer Cinematic Eclipse Reveal controller
  const root = document.documentElement;
  const toggleBtn = document.getElementById('theme-toggle');
  const STORAGE_KEY = 'phishora-theme';
  // Total 980ms coordinated timeline: 82% (~804ms) full-viewport expansion + 18% (~176ms) final settle
  const ECLIPSE_DURATION = 980;
  const ECLIPSE_EXPAND_END = 0.82;
  const ECLIPSE_EASING = 'cubic-bezier(0.42, 0.04, 0.22, 1)';
  let activeEclipse = null;
  let eclipseSeq = 0;
  let pressTimer = 0;
  let sparkleTimer = 0;
  let dimTimer = 0;

  function applyTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-pressed', next === 'light' ? 'true' : 'false');
    }
    if (typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
      window.dispatchEvent(new Event('phishora:themechange'));
    }
  }

  function saveTheme(next) {
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors
    }
  }

  function getToggleOrigin() {
    if (!toggleBtn) {
      return {
        x: window.innerWidth * 0.5,
        y: 36,
        endRadius: Math.hypot(window.innerWidth, window.innerHeight) + 72,
      };
    }
    const rect = toggleBtn.getBoundingClientRect();
    const x = rect.left + rect.width * 0.5;
    const y = rect.top + rect.height * 0.5;
    const endRadius =
      Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y)) + 72;
    return { x, y, endRadius };
  }

  // Exact outer (CW) + inner (CCW) 4-cubic circle annulus with constant command topology for WAAPI
  function buildAnnulusPath(cx, cy, rInner, rOuter) {
    const K = 0.5522847498;
    const f = (n) => n.toFixed(1);
    const ko = rOuter * K;
    const outer =
      `M ${f(cx)},${f(cy - rOuter)} ` +
      `C ${f(cx + ko)},${f(cy - rOuter)} ${f(cx + rOuter)},${f(cy - ko)} ${f(cx + rOuter)},${f(cy)} ` +
      `C ${f(cx + rOuter)},${f(cy + ko)} ${f(cx + ko)},${f(cy + rOuter)} ${f(cx)},${f(cy + rOuter)} ` +
      `C ${f(cx - ko)},${f(cy + rOuter)} ${f(cx - rOuter)},${f(cy + ko)} ${f(cx - rOuter)},${f(cy)} ` +
      `C ${f(cx - rOuter)},${f(cy - ko)} ${f(cx - ko)},${f(cy - rOuter)} ${f(cx)},${f(cy - rOuter)} Z`;

    const ri = Math.max(0, rInner);
    if (ri <= 0.1) {
      const s = `${f(cx)},${f(cy)}`;
      return `${outer} M ${s} C ${s} ${s} ${s} C ${s} ${s} ${s} C ${s} ${s} ${s} C ${s} ${s} ${s} Z`;
    }
    const ki = ri * K;
    const innerCCW =
      `M ${f(cx)},${f(cy - ri)} ` +
      `C ${f(cx - ki)},${f(cy - ri)} ${f(cx - ri)},${f(cy - ki)} ${f(cx - ri)},${f(cy)} ` +
      `C ${f(cx - ri)},${f(cy + ki)} ${f(cx - ki)},${f(cy + ri)} ${f(cx)},${f(cy + ri)} ` +
      `C ${f(cx + ki)},${f(cy + ri)} ${f(cx + ri)},${f(cy + ki)} ${f(cx + ri)},${f(cy)} ` +
      `C ${f(cx + ri)},${f(cy - ki)} ${f(cx + ki)},${f(cy - ri)} ${f(cx)},${f(cy - ri)} Z`;
    return `${outer} ${innerCCW}`;
  }

  // Computes piecewise-linear radius locked identically to circle(r(t)) keyframes across expansion + settle
  function radiusAtOffset(t, endRadius) {
    if (t <= ECLIPSE_EXPAND_END) {
      return (t / ECLIPSE_EXPAND_END) * endRadius;
    }
    const tail = (t - ECLIPSE_EXPAND_END) / (1 - ECLIPSE_EXPAND_END);
    return endRadius * (1 + 0.05 * tail);
  }

  function buildRingKeyframes(cx, cy, endRadius, innerStops, outerStops, opacities, rotFrom, rotTo) {
    const offsets = [0, 0.14, 0.5, ECLIPSE_EXPAND_END, 1];
    const origin = `${cx}px ${cy}px`;
    return offsets.map((t, i) => {
      const rCenter = radiusAtOffset(t, endRadius);
      const rIn = Math.max(0, rCenter + innerStops[i]);
      const rOut = Math.max(rIn + 2, rCenter + outerStops[i]);
      const rot = rotFrom + (rotTo - rotFrom) * t;
      return {
        offset: t,
        clipPath: `path('${buildAnnulusPath(cx, cy, rIn, rOut)}')`,
        opacity: opacities[i],
        transformOrigin: origin,
        transform: `rotate(${rot.toFixed(1)}deg)`,
      };
    });
  }

  function cleanupEclipse(eclipse) {
    if (!eclipse || eclipse.cleaned) return;
    eclipse.cleaned = true;
    for (let i = 0; i < eclipse.anims.length; i++) {
      try {
        eclipse.anims[i].cancel();
      } catch {
        // Ignore already finished animations
      }
    }
    eclipse.anims.length = 0;
    if (eclipse.onResize) {
      window.removeEventListener('resize', eclipse.onResize);
      eclipse.onResize = null;
    }
    for (let i = 0; i < eclipse.elements.length; i++) {
      const el = eclipse.elements[i];
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
    eclipse.elements.length = 0;
    if (activeEclipse === eclipse) {
      root.classList.remove('is-portal-transitioning');
      root.removeAttribute('data-portal-dir');
      activeEclipse = null;
    }
  }

  function createEclipseLayer(className, x, y) {
    const el = document.createElement('div');
    el.className = `eclipse-layer ${className}`;
    el.setAttribute('aria-hidden', 'true');
    el.style.setProperty('--px', `${x}px`);
    el.style.setProperty('--py', `${y}px`);
    return el;
  }

  function runFallbackEclipse(seq, next, dir) {
    let origin = getToggleOrigin();
    const discEl = createEclipseLayer('eclipse-fallback-layer', origin.x, origin.y);
    const coronaEl = createEclipseLayer('eclipse-fallback-layer', origin.x, origin.y);

    discEl.style.background =
      dir === 'to-dark'
        ? `radial-gradient(circle at ${origin.x}px ${origin.y}px, rgba(2,5,10,0.88), rgba(7,20,32,0.52), transparent)`
        : `radial-gradient(circle at ${origin.x}px ${origin.y}px, rgba(255,252,240,0.8), rgba(243,234,203,0.44), transparent)`;
    coronaEl.style.background =
      dir === 'to-dark'
        ? `conic-gradient(from 35deg at ${origin.x}px ${origin.y}px, rgba(43,217,115,0.75), rgba(56,189,248,0.8), rgba(243,234,203,0.7), rgba(43,217,115,0.75))`
        : `conic-gradient(from 24deg at ${origin.x}px ${origin.y}px, rgba(255,252,240,0.9), rgba(121,217,167,0.75), rgba(243,234,203,0.85), rgba(255,252,240,0.9))`;

    root.setAttribute('data-portal-dir', dir);
    document.body.appendChild(discEl);
    document.body.appendChild(coronaEl);
    applyTheme(next);
    saveTheme(next);

    const eclipse = {
      seq,
      anims: [],
      elements: [discEl, coronaEl],
      onResize: null,
      skip: () => cleanupEclipse(eclipse),
    };
    activeEclipse = eclipse;

    if (typeof coronaEl.animate === 'function') {
      eclipse.anims.push(
        discEl.animate(
          [
            { offset: 0, clipPath: `circle(0px at ${origin.x}px ${origin.y}px)`, opacity: 0.72 },
            { offset: 0.45, clipPath: `circle(${(origin.endRadius * 0.55).toFixed(1)}px at ${origin.x}px ${origin.y}px)`, opacity: 0.42 },
            { offset: ECLIPSE_EXPAND_END, clipPath: `circle(${origin.endRadius.toFixed(1)}px at ${origin.x}px ${origin.y}px)`, opacity: 0.1 },
            { offset: 1, clipPath: `circle(${(origin.endRadius * 1.05).toFixed(1)}px at ${origin.x}px ${origin.y}px)`, opacity: 0 },
          ],
          { duration: 760, easing: ECLIPSE_EASING, fill: 'forwards' }
        )
      );
      const coronaAnim = coronaEl.animate(
        buildRingKeyframes(origin.x, origin.y, origin.endRadius, [-2, -4, -3, -2, -1], [4, 7, 8, 5, 2], [0, 0.9, 0.85, 0.3, 0], 14, -22),
        { duration: 760, easing: ECLIPSE_EASING, fill: 'forwards' }
      );
      eclipse.anims.push(coronaAnim);
      coronaAnim.finished
        .then(() => {
          if (seq === eclipseSeq) cleanupEclipse(eclipse);
        })
        .catch(() => {
          if (seq === eclipseSeq) cleanupEclipse(eclipse);
        });
    } else {
      cleanupEclipse(eclipse);
    }
  }

  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') {
      applyTheme(saved);
    }
  } catch {
    // Ignore storage access errors
  }

  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      const current = root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      const next = current === 'light' ? 'dark' : 'light';
      const dir = next === 'dark' ? 'to-dark' : 'to-light';
      const seq = ++eclipseSeq;

      // Subtle press feedback + synchronized eclipse dimming / star sparkle on toggle icon
      clearTimeout(pressTimer);
      clearTimeout(sparkleTimer);
      clearTimeout(dimTimer);
      toggleBtn.classList.add('is-pressing');
      pressTimer = window.setTimeout(() => toggleBtn.classList.remove('is-pressing'), 120);

      toggleBtn.classList.remove('is-morph-sparkle', 'is-eclipse-dim');
      void toggleBtn.offsetWidth;
      toggleBtn.classList.add('is-eclipse-dim');
      dimTimer = window.setTimeout(() => toggleBtn.classList.remove('is-eclipse-dim'), 460);
      if (next === 'dark') {
        toggleBtn.classList.add('is-morph-sparkle');
        sparkleTimer = window.setTimeout(() => toggleBtn.classList.remove('is-morph-sparkle'), 540);
      }

      // Preempt any in-flight eclipse cleanly so rapid clicks never create overlapping eclipses
      if (activeEclipse) {
        const prev = activeEclipse;
        if (prev.skip) prev.skip();
        cleanupEclipse(prev);
      }

      const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (prefersReduced) {
        applyTheme(next);
        saveTheme(next);
        return;
      }

      if (typeof document.startViewTransition !== 'function') {
        runFallbackEclipse(seq, next, dir);
        return;
      }

      const { x, y, endRadius } = getToggleOrigin();
      const startW = window.innerWidth;
      const startH = window.innerHeight;

      const discEl = createEclipseLayer('eclipse-disc', x, y);
      const haloEl = createEclipseLayer('eclipse-halo', x, y);
      const coronaEl = createEclipseLayer('eclipse-corona', x, y);

      const eclipse = {
        seq,
        anims: [],
        elements: [discEl, haloEl, coronaEl],
        vt: null,
        onResize: null,
        skip: () => {
          if (eclipse.vt) {
            try {
              eclipse.vt.skipTransition();
            } catch {
              // Ignore already-finished ViewTransition
            }
          }
        },
      };
      activeEclipse = eclipse;

      eclipse.onResize = () => {
        if (Math.abs(window.innerWidth - startW) > 2 || Math.abs(window.innerHeight - startH) > 2) {
          // Recalculate dimensions on resize and settle cleanly to the new viewport geometry
          getToggleOrigin();
          eclipse.skip();
          cleanupEclipse(eclipse);
        }
      };
      window.addEventListener('resize', eclipse.onResize, { passive: true });

      const updateDOM = () => {
        root.classList.add('is-portal-transitioning');
        root.setAttribute('data-portal-dir', dir);
        if (!discEl.parentNode) document.body.appendChild(discEl);
        if (!haloEl.parentNode) document.body.appendChild(haloEl);
        if (!coronaEl.parentNode) document.body.appendChild(coronaEl);
        applyTheme(next);
        saveTheme(next);
        // Let hero-shield MutationObserver update canvas palette before the new snapshot
        return new Promise((resolve) => queueMicrotask(resolve));
      };

      let vt;
      try {
        vt = document.startViewTransition(updateDOM);
        eclipse.vt = vt;
      } catch {
        cleanupEclipse(eclipse);
        runFallbackEclipse(seq, next, dir);
        return;
      }

      vt.ready
        .then(() => {
          if (seq !== eclipseSeq || eclipse.cleaned) return;
          const originStr = `${x}px ${y}px`;
          const timing = { duration: ECLIPSE_DURATION, easing: ECLIPSE_EASING, fill: 'both' };
          const rFull = `${endRadius.toFixed(1)}px`;
          const rOver = `${(endRadius * 1.05).toFixed(1)}px`;

          // Reveal target world inside the expanding circular eclipse + subtle depth settle
          eclipse.anims.push(
            root.animate(
              [
                { offset: 0, clipPath: `circle(0px at ${originStr})`, transformOrigin: originStr, transform: 'scale(1.016)' },
                { offset: 0.5, transformOrigin: originStr, transform: 'scale(1.005)' },
                { offset: ECLIPSE_EXPAND_END, clipPath: `circle(${rFull} at ${originStr})`, transformOrigin: originStr, transform: 'scale(1.001)' },
                { offset: 1, clipPath: `circle(${rOver} at ${originStr})`, transformOrigin: originStr, transform: 'scale(1)' },
              ],
              { ...timing, pseudoElement: '::view-transition-new(root)' }
            )
          );

          // Outgoing world stays clean outside while yielding subtly into shadow
          eclipse.anims.push(
            root.animate(
              [
                { offset: 0, transformOrigin: originStr, transform: 'scale(1)', opacity: 1 },
                { offset: ECLIPSE_EXPAND_END, transformOrigin: originStr, transform: 'scale(0.994)', opacity: 0.96 },
                { offset: 1, transformOrigin: originStr, transform: 'scale(0.994)', opacity: 0.96 },
              ],
              { ...timing, pseudoElement: '::view-transition-old(root)' }
            )
          );

          // Layer A: Celestial disc (dark totality disc / warm luminous disc) locked to eclipse expansion, then parting smoothly during settle
          const discOp = next === 'dark' ? [0.15, 0.9, 0.72, 0.24, 0] : [0.2, 0.78, 0.54, 0.16, 0];
          eclipse.anims.push(
            root.animate(
              [
                { offset: 0, clipPath: `circle(0px at ${originStr})`, opacity: discOp[0] },
                { offset: 0.14, clipPath: `circle(${radiusAtOffset(0.14, endRadius).toFixed(1)}px at ${originStr})`, opacity: discOp[1] },
                { offset: 0.5, clipPath: `circle(${radiusAtOffset(0.5, endRadius).toFixed(1)}px at ${originStr})`, opacity: discOp[2] },
                { offset: ECLIPSE_EXPAND_END, clipPath: `circle(${rFull} at ${originStr})`, opacity: discOp[3] },
                { offset: 1, clipPath: `circle(${rOver} at ${originStr})`, opacity: discOp[4] },
              ],
              { ...timing, pseudoElement: '::view-transition-new(eclipse-disc)' }
            )
          );

          // Layer C: Atmospheric light halo diffusing gently outside & across the corona
          eclipse.anims.push(
            root.animate(
              buildRingKeyframes(
                x,
                y,
                endRadius,
                [-4, -14, -18, -12, -4],
                [18, 34, 46, 30, 10],
                [0, 0.76, 0.72, 0.28, 0],
                -12,
                24
              ),
              { ...timing, pseudoElement: '::view-transition-new(eclipse-halo)' }
            )
          );

          // Layer B: Luminous eclipse corona locked tightly to circular disc boundary + light sweep
          eclipse.anims.push(
            root.animate(
              buildRingKeyframes(
                x,
                y,
                endRadius,
                [0, -2.5, -3.2, -2, -0.8],
                [3, 5.8, 7.2, 4.2, 1.5],
                [0, 0.96, 0.92, 0.42, 0],
                14,
                -22
              ),
              { ...timing, pseudoElement: '::view-transition-new(eclipse-corona)' }
            )
          );
        })
        .catch(() => {
          // Skipped or aborted transitions are expected on rapid toggle/resize
        });

      vt.finished
        .catch(() => {})
        .finally(() => {
          cleanupEclipse(eclipse);
        });
    });
  }

  // Navbar morph controller: transparent at top -> compact floating pill on scroll
  const navbar = document.querySelector('.navbar');
  if (navbar) {
    let navTicking = false;
    function updateNavbar() {
      navbar.classList.toggle('is-scrolled', window.scrollY > 36);
      navTicking = false;
    }
    window.addEventListener(
      'scroll',
      () => {
        if (!navTicking) {
          navTicking = true;
          requestAnimationFrame(updateNavbar);
        }
      },
      { passive: true }
    );
    updateNavbar();
  }

  // Workflow section header + one-by-one sticky note reveal on scroll
  const section = document.getElementById('workflow');
  if (!section) return;

  const notes = section.querySelectorAll('.sticky-note');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function revealNote(note) {
    if (note.classList.contains('is-in-view')) return;
    note.classList.add('is-in-view');
    if (reducedMotion) return;

    window.setTimeout(() => {
      note.classList.add('is-idle');
    }, 760);
  }

    if (reducedMotion || !('IntersectionObserver' in window)) {
    section.classList.add('is-visible');
    notes.forEach(revealNote);
    return;
  }

  let isSectionOffscreen = false;
  function syncOffscreenState() {
    section.classList.toggle('workflow-offscreen', document.hidden || isSectionOffscreen);
  }

  // Pause CSS animations completely when Workflow scrolls completely out of view or tab is hidden
  const offscreenObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        isSectionOffscreen = entry.intersectionRatio === 0;
        syncOffscreenState();
      }
    },
    { threshold: 0 }
  );
  offscreenObserver.observe(section);
  document.addEventListener('visibilitychange', syncOffscreenState);

  // Reveal section header & vertical flow line when Workflow enters view
  const sectionObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          section.classList.add('is-visible');
          sectionObserver.disconnect();
          break;
        }
      }
    },
    { threshold: 0.08 }
  );
  sectionObserver.observe(section);

  // Reveal each sticky note individually, one after another as you scroll down
  const noteObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          revealNote(entry.target);
          noteObserver.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.22, rootMargin: '0px 0px -40px 0px' }
  );

  notes.forEach((note) => noteObserver.observe(note));

  window.addEventListener('pagehide', () => {
    offscreenObserver.disconnect();
    sectionObserver.disconnect();
    noteObserver.disconnect();
    document.removeEventListener('visibilitychange', syncOffscreenState);
  });
})();
