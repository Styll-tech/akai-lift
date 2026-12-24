/**
 * AKAI LIFT — Visual Reveal Module
 * Keeps clean section & card scroll reveals while leaving navigation,
 * cursors, and card hover states fast and natural.
 */
(function (global) {
  const HERO_PHRASES = ["Master Your Engine."];

  const REDUCED_MOTION = () =>
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function initPageLoader() {
    const loader = document.getElementById("page-loader");
    if (loader) loader.remove();
  }

  function initCustomCursor() {}

  function initHeroTyping(customPhrases) {
    const target = document.getElementById("hero-typing");
    if (!target) return;
    const phrases = Array.isArray(customPhrases) && customPhrases.length ? customPhrases : HERO_PHRASES;
    target.textContent = phrases[0];
  }

  function initParticleBackground() {}

  function initStaggeredReveal() {
    const groups = document.querySelectorAll(
      "#programs-grid, #shop-grid, #membership .grid-3, .quick-list, .facility-list"
    );
    groups.forEach((group) => {
      Array.from(group.children).forEach((child, idx) => {
        child.classList.add("reveal-item");
        child.style.setProperty("--stagger-delay", `${Math.min(idx, 7) * 55}ms`);
      });
    });

    const targets = document.querySelectorAll(".reveal, .reveal-item");
    if (!targets.length) return;

    if (!("IntersectionObserver" in window) || REDUCED_MOTION()) {
      targets.forEach((el) => el.classList.add("revealed"));
      return;
    }

    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("revealed");
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -24px 0px" }
    );

    targets.forEach((el) => io.observe(el));
  }

  function initCardTilt() {}

  function initAllEffects() {
    initPageLoader();
    initHeroTyping();
    initStaggeredReveal();
  }

  global.AkaiLiftEffects = {
    HERO_PHRASES,
    initPageLoader,
    initCustomCursor,
    initHeroTyping,
    refreshTypingLayout: () => {},
    initParticleBackground,
    initStaggeredReveal,
    initCardTilt,
    initAllEffects,
  };
})(window);
