/**
 * AKAI LIFT — Main Page Motion & Interaction Layer (index.html)
 * Pure Vanilla JS; clean scroll-spy, count-ups, filter stagger, cart bump & back-to-top.
 */
(function () {
  "use strict";

  const REDUCED_MOTION = () =>
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const IS_TOUCH = () =>
    (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) ||
    ("ontouchstart" in window && navigator.maxTouchPoints > 0);

  let isTabHidden = Boolean(document.hidden);
  const activeCountUpRafs = new Set();

  function createBackToTop() {
    let btn = document.getElementById("back-to-top-btn") || document.querySelector(".back-to-top-btn");
    if (btn) return btn;
    btn = document.createElement("button");
    btn.type = "button";
    btn.id = "back-to-top-btn";
    btn.className = "back-to-top-btn";
    btn.setAttribute("aria-label", "Back to top");
    btn.title = "Back to top";

    const inner = document.createElement("span");
    inner.className = "back-to-top-inner";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.4");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    poly.setAttribute("points", "18 15 12 9 6 15");
    svg.appendChild(poly);
    inner.appendChild(svg);
    btn.appendChild(inner);

    btn.addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: REDUCED_MOTION() ? "auto" : "smooth" });
    });
    document.body.appendChild(btn);
    return btn;
  }

  function initScrollPipeline() {
    const navbar = document.querySelector("header.navbar");
    const backToTop = createBackToTop();
    const heroSection = document.querySelector("section.hero");
    const heroBgImg = document.getElementById("hero-bg-img");
    const navLinks = Array.from(document.querySelectorAll('#nav-links a[href^="#"]'));
    const sections = navLinks
      .map((a) => {
        const id = a.getAttribute("href").slice(1);
        const sec = document.getElementById(id);
        return sec ? { id, link: a, el: sec } : null;
      })
      .filter(Boolean);

    let scrollRaf = null;

    function updateOnScroll() {
      scrollRaf = null;
      if (isTabHidden) return;

      const y = window.scrollY || window.pageYOffset || 0;
      if (navbar) navbar.classList.toggle("is-scrolled", y > 40);
      if (backToTop) backToTop.classList.toggle("is-visible", y > 600);

      if (heroBgImg && heroSection && !IS_TOUCH() && !REDUCED_MOTION()) {
        const heroH = heroSection.offsetHeight || 700;
        if (y <= heroH + 80) {
          const offset = Math.min(48, y * 0.12);
          heroBgImg.style.transform = `translate3d(0, ${offset.toFixed(1)}px, 0) scale(1.03)`;
        }
      }

      if (sections.length) {
        const triggerLine = y + 135;
        let currentId = "";
        for (let i = 0; i < sections.length; i += 1) {
          if (triggerLine >= sections[i].el.offsetTop) currentId = sections[i].id;
        }
        sections.forEach((s) => {
          s.link.classList.toggle("is-spy-active", s.id === currentId);
        });
      }
    }

    function scheduleScrollUpdate() {
      if (isTabHidden || scrollRaf !== null) return;
      scrollRaf = requestAnimationFrame(updateOnScroll);
    }

    window.addEventListener("scroll", scheduleScrollUpdate, { passive: true });
    window.addEventListener("resize", scheduleScrollUpdate, { passive: true });
    updateOnScroll();

    document.addEventListener("visibilitychange", () => {
      isTabHidden = Boolean(document.hidden);
      if (isTabHidden) {
        if (scrollRaf !== null) {
          cancelAnimationFrame(scrollRaf);
          scrollRaf = null;
        }
        activeCountUpRafs.forEach((id) => cancelAnimationFrame(id));
        activeCountUpRafs.clear();
      } else {
        scheduleScrollUpdate();
      }
    });
  }

  function animateStatValue(el) {
    if (!el || el.dataset.counted === "1") return;
    el.dataset.counted = "1";

    const targetVal = Number(el.dataset.target);
    if (!Number.isFinite(targetVal)) return;
    const decimals = Number(el.dataset.decimals || 0);
    const suffix = el.dataset.suffix || "";
    const formatNum = (val) => {
      const fixed = decimals > 0 ? Number(val).toFixed(decimals) : String(Math.round(val));
      if (decimals === 0 && targetVal >= 1000) {
        return Number(fixed).toLocaleString("en-US") + suffix;
      }
      return fixed + suffix;
    };

    if (REDUCED_MOTION()) {
      el.textContent = formatNum(targetVal);
      return;
    }

    const duration = 680;
    const start = performance.now();
    function step(now) {
      if (isTabHidden) {
        el.textContent = formatNum(targetVal);
        return;
      }
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = formatNum(targetVal * eased);
      if (t < 1) {
        const raf = requestAnimationFrame(step);
        activeCountUpRafs.add(raf);
      } else {
        el.textContent = formatNum(targetVal);
      }
    }
    const firstRaf = requestAnimationFrame(step);
    activeCountUpRafs.add(firstRaf);
  }

  function initScrollObservers() {
    const footerInner = document.querySelector(".footer .container");
    const statNums = document.querySelectorAll(".hero-stats strong[data-target]");

    if (!("IntersectionObserver" in window) || REDUCED_MOTION()) {
      if (footerInner) footerInner.classList.add("is-footer-visible");
      statNums.forEach((s) => animateStatValue(s));
      return;
    }

    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const target = entry.target;
          if (footerInner && target === footerInner) {
            target.classList.add("is-footer-visible");
          } else if (target.hasAttribute("data-target")) {
            animateStatValue(target);
          }
          io.unobserve(target);
        });
      },
      { threshold: 0.15, rootMargin: "0px 0px -20px 0px" }
    );

    if (footerInner) io.observe(footerInner);
    statNums.forEach((s) => io.observe(s));
  }

  function initShopAndCartAnimations() {
    const shopGrid = document.getElementById("shop-grid");
    if (shopGrid && "MutationObserver" in window) {
      let initialPassDone = false;
      const gridObs = new MutationObserver(() => {
        const cards = shopGrid.querySelectorAll(".product-card");
        if (!cards.length) return;
        if (!initialPassDone) {
          initialPassDone = true;
          return;
        }
        if (REDUCED_MOTION()) return;
        cards.forEach((card, idx) => {
          card.classList.remove("is-shop-entering");
          card.style.setProperty("--shop-stagger", `${Math.min(idx, 8) * 50}ms`);
          void card.offsetWidth;
          card.classList.add("is-shop-entering");
          card.addEventListener(
            "animationend",
            () => card.classList.remove("is-shop-entering"),
            { once: true }
          );
        });
      });
      gridObs.observe(shopGrid, { childList: true });
    }

    const badges = document.querySelectorAll(".cart-count-badge");
    let armedForBump = false;
    setTimeout(() => {
      armedForBump = true;
    }, 350);

    function bumpCartButtons() {
      if (!armedForBump || REDUCED_MOTION()) return;
      document.querySelectorAll("[data-open-cart]").forEach((btn) => {
        btn.classList.remove("is-cart-bumped");
        void btn.offsetWidth;
        btn.classList.add("is-cart-bumped");
        btn.addEventListener(
          "animationend",
          () => btn.classList.remove("is-cart-bumped"),
          { once: true }
        );
      });
    }

    if (badges.length && "MutationObserver" in window) {
      badges.forEach((badge) => {
        let lastVal = badge.textContent;
        const badgeObs = new MutationObserver(() => {
          const nextVal = badge.textContent;
          if (nextVal !== lastVal) {
            lastVal = nextVal;
            bumpCartButtons();
          }
        });
        badgeObs.observe(badge, { childList: true, characterData: true, subtree: true });
      });
    }
  }

  function initContactFormPolish() {
    const form = document.getElementById("contact-form");
    if (!form) return;
    form.addEventListener(
      "invalid",
      (e) => {
        if (REDUCED_MOTION()) return;
        const field = e.target;
        if (!field || !field.classList) return;
        field.classList.remove("is-invalid-shake");
        void field.offsetWidth;
        field.classList.add("is-invalid-shake");
        field.addEventListener(
          "animationend",
          () => field.classList.remove("is-invalid-shake"),
          { once: true }
        );
      },
      true
    );
  }

  document.addEventListener("DOMContentLoaded", () => {
    initScrollPipeline();
    initScrollObservers();
    initShopAndCartAnimations();
    initContactFormPolish();
  });
})();
