/**
 * Theme toggle (dark mode default, static navbar) +
 * per-note scroll-triggered arrival (one after another as you scroll).
 */
(() => {
  'use strict';

  // Single theme toggle button controller
  const root = document.documentElement;
  const toggleBtn = document.getElementById('theme-toggle');
  const STORAGE_KEY = 'phishora-theme';

  function applyTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-pressed', next === 'light' ? 'true' : 'false');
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
    toggleBtn.addEventListener('click', (e) => {
      const current = root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      const next = current === 'light' ? 'dark' : 'light';

      // Spin the theme icon smoothly
      toggleBtn.classList.remove('is-spinning');
      void toggleBtn.offsetWidth;
      toggleBtn.classList.add('is-spinning');

      const updateDOM = () => {
        applyTheme(next);
        try {
          window.localStorage.setItem(STORAGE_KEY, next);
        } catch {
          // Ignore storage errors
        }
      };

      const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!prefersReduced && typeof document.startViewTransition === 'function') {
        const rect = toggleBtn.getBoundingClientRect();
        const x = e.clientX || rect.left + rect.width * 0.5;
        const y = e.clientY || rect.top + rect.height * 0.5;
        const endRadius = Math.hypot(
          Math.max(x, window.innerWidth - x),
          Math.max(y, window.innerHeight - y)
        );

        const transition = document.startViewTransition(updateDOM);
        transition.ready.then(() => {
          document.documentElement.animate(
            {
              clipPath: [
                `circle(0px at ${x}px ${y}px)`,
                `circle(${endRadius}px at ${x}px ${y}px)`,
              ],
            },
            {
              duration: 620,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              pseudoElement: '::view-transition-new(root)',
            }
          );
        });
      } else {
        updateDOM();
      }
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
