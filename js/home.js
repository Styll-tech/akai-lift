/**
 * AKAI LIFT — Landing Page Interactive Logic
 */

document.addEventListener("DOMContentLoaded", async () => {
  const { escapeHtml, formatInr, showToast, getContrastText, createActionDropdown, syncNavbarAuth, initCartDrawer, initMobileNav, initScrollReveal } = window.GymUI;
  const API = window.GymAPI;

  const FONT_PRESETS = {
    oswald: {
      display: '"Oswald", "Impact", "Arial Narrow", sans-serif',
      sans: '"Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif',
    },
    modern: {
      display: '"Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif',
      sans: '"Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif',
    },
    bold: {
      display: '"Impact", "Oswald", sans-serif',
      sans: '"Segoe UI", system-ui, sans-serif',
    },
    classic: {
      display: 'Georgia, "Times New Roman", serif',
      sans: '"Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif',
    },
  };

  function applySiteContent(content) {
    if (!content || typeof content !== "object") return;

    // 1. Theme (accent, background, font choice)
    const theme = content.theme || {};
    const root = document.documentElement;
    if (theme.accent_color) {
      const lowAcc = theme.accent_color.toLowerCase();
      const hoverCol = lowAcc === "#ba181b" ? "#a4161a" : lowAcc === "#da2c38" ? "#b4202b" : theme.accent_color;
      root.style.setProperty("--accent", theme.accent_color);
      root.style.setProperty("--accent-hover", hoverCol);
      root.style.setProperty("--accent-text", getContrastText(theme.accent_color));
    }
    if (theme.bg_color && root.getAttribute("data-theme") !== "dark") {
      root.style.setProperty("--bg-primary", theme.bg_color);
      root.style.setProperty("--text-primary", getContrastText(theme.bg_color) === "#ffffff" ? "#ffffff" : "#161a1d");
    } else if (root.getAttribute("data-theme") === "dark") {
      root.style.removeProperty("--bg-primary");
      root.style.removeProperty("--text-primary");
    }
    const fontPreset = FONT_PRESETS[theme.font_choice] || FONT_PRESETS.oswald;
    root.style.setProperty("--font-display", fontPreset.display);
    root.style.setProperty("--font-sans", fontPreset.sans);

    // 2. Announcement banner
    const banner = document.getElementById("site-announcement-bar");
    if (banner) {
      if (content.announcement_enabled && content.announcement_text) {
        banner.textContent = content.announcement_text;
        banner.hidden = false;
      } else {
        banner.hidden = true;
      }
    }

    // 3. Hero text & image
    const eyebrowEl = document.getElementById("hero-eyebrow");
    if (eyebrowEl && content.hero_eyebrow) eyebrowEl.textContent = content.hero_eyebrow;
    const headingEl = document.getElementById("hero-heading-prefix");
    if (headingEl && content.hero_title) headingEl.textContent = content.hero_title;
    const subEl = document.getElementById("hero-subtext");
    if (subEl && content.hero_subtext) subEl.textContent = content.hero_subtext;
    const ctaEl = document.getElementById("hero-cta-primary");
    if (ctaEl && content.hero_cta_text) ctaEl.textContent = content.hero_cta_text;
    const bgImg = document.getElementById("hero-bg-img");
    if (bgImg && content.hero_image) bgImg.src = content.hero_image;

    // 4. Section on/off toggles
    const secs = content.sections || {};
    ["programs", "shop", "membership", "contact"].forEach((secId) => {
      const visible = secs[secId] !== false;
      const secEl = document.getElementById(secId);
      if (secEl) secEl.hidden = !visible;
      document.querySelectorAll(`#nav-links a[href="#${secId}"]`).forEach((lnk) => {
        if (lnk.parentElement) lnk.parentElement.hidden = !visible;
      });
    });

    // 5. Programs cards & detail map
    if (Array.isArray(content.programs)) {
      const cards = document.querySelectorAll("#programs-grid > article.card");
      content.programs.forEach((prog, idx) => {
        const card = cards[idx];
        if (!card || !prog) return;
        const tagEl = card.querySelector(".tag");
        const titleEl = card.querySelector("h3");
        const descEl = card.querySelector("p");
        if (tagEl && prog.tag) tagEl.textContent = prog.tag;
        if (titleEl && prog.title) titleEl.textContent = prog.title;
        if (descEl && prog.description) descEl.textContent = prog.description;
        if (prog.key && PROGRAM_INFO[prog.key]) {
          PROGRAM_INFO[prog.key].tag = prog.tag || PROGRAM_INFO[prog.key].tag;
          PROGRAM_INFO[prog.key].title = prog.title || PROGRAM_INFO[prog.key].title;
          PROGRAM_INFO[prog.key].body = prog.description || PROGRAM_INFO[prog.key].body;
        }
      });
    }

    // 6. Membership plans & prices
    const plansObj = content.plans || {};
    document.querySelectorAll("article.pricing-card").forEach((card) => {
      const cta = card.querySelector(".plan-cta");
      const pid = cta?.dataset.plan;
      const pData = pid ? plansObj[pid] : null;
      if (!pData) return;
      const h3 = card.querySelector("h3");
      const pEl = card.querySelector("p");
      const priceVal = card.querySelector(".price-val");
      const perkUl = card.querySelector(".perk-list");
      if (h3 && pData.name) h3.textContent = pData.name;
      if (pEl && pData.tagline) pEl.textContent = pData.tagline;
      if (priceVal) {
        if (pData.monthly_price) priceVal.dataset.monthly = String(pData.monthly_price);
        if (pData.annual_price) priceVal.dataset.annual = String(pData.annual_price);
        const rawP = billingCycle === "annual" ? priceVal.dataset.annual : priceVal.dataset.monthly;
        priceVal.textContent = Number(rawP || 0).toLocaleString("en-IN");
      }
      if (perkUl && Array.isArray(pData.perks) && pData.perks.length) {
        perkUl.textContent = "";
        pData.perks.forEach((line) => {
          const li = document.createElement("li");
          li.textContent = line;
          perkUl.appendChild(li);
        });
      }
    });

    // 7. Contact info, social links & footer text
    const contact = content.contact || {};
    const cAddr = document.getElementById("contact-address");
    const cHours = document.getElementById("contact-hours");
    const cPhone = document.getElementById("contact-phone");
    const cEmail = document.getElementById("club-contact-email");
    if (cAddr && contact.address) cAddr.textContent = contact.address;
    if (cHours && contact.hours) cHours.textContent = contact.hours;
    if (cPhone && contact.phone) cPhone.textContent = contact.phone;
    if (cEmail && contact.email) cEmail.textContent = contact.email;

    const fAddr = document.getElementById("footer-address");
    const fEmail = document.getElementById("footer-email");
    const fPhone = document.getElementById("footer-phone");
    const fTag = document.getElementById("footer-tagline");
    const fCopy = document.getElementById("footer-copyright");
    if (fAddr && contact.address) fAddr.textContent = contact.address;
    if (fEmail && contact.email) fEmail.textContent = contact.email;
    if (fPhone && contact.phone) fPhone.textContent = contact.phone;
    if (fTag && content.footer_tagline) fTag.textContent = content.footer_tagline;
    if (fCopy && content.footer_copyright) fCopy.textContent = content.footer_copyright;

    const fSoc = document.getElementById("footer-socials");
    const socials = content.socials || {};
    if (fSoc) {
      fSoc.textContent = "";
      [
        ["instagram", "Instagram"],
        ["youtube", "YouTube"],
        ["facebook", "Facebook"],
      ].forEach(([key, label]) => {
        const url = socials[key];
        if (url) {
          const a = document.createElement("a");
          a.href = url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = label;
          fSoc.appendChild(a);
        }
      });
    }

    if (window.AkaiLiftEffects && typeof window.AkaiLiftEffects.refreshTypingLayout === "function") {
      window.AkaiLiftEffects.refreshTypingLayout();
    }
  }

  initMobileNav();

  if (window.AkaiLiftEffects) {
    window.AkaiLiftEffects.initAllEffects();
  } else {
    initScrollReveal();
  }
  const currentBundle = await syncNavbarAuth();
  const cartDrawer = initCartDrawer(currentBundle);
  let billingCycle = "monthly";
  let products = API.PRODUCTS || [];
  let selectedShopCat = "All";

  // Modal helpers
  const modal = document.getElementById("info-modal");
  const modalTag = document.getElementById("modal-tag");
  const modalTitle = document.getElementById("modal-title");
  const modalBody = document.getElementById("modal-body");
  const modalActions = document.getElementById("modal-actions");
  const modalCloseBtn = document.getElementById("modal-close-btn");

  function openModal({ tag, title, body, actionsHtml }) {
    modalTag.textContent = tag;
    modalTitle.textContent = title;
    modalBody.textContent = body;
    modalActions.innerHTML = actionsHtml || "";
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeModal() {
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
  }

  modalCloseBtn?.addEventListener("click", closeModal);
  modal?.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
  });

  // Program Detail Modals
  const PROGRAM_INFO = {
    strength: {
      tag: "Strength & Hypertrophy",
      title: "Barbell & Hypertrophy Track",
      body: "4-day upper/lower and full-body strength progressions built around squats, presses, deadlifts, and targeted machine accessories. Suitable for beginners learning technique or advanced lifters chasing PRs.",
    },
    hiit: {
      tag: "Conditioning",
      title: "HIIT & Metcon Engine",
      body: "45-minute high-output interval sessions pairing turf sled sprints, SkiErgs, Assault bikes, and kettlebell complexes. Scaled to your heart-rate zone so every fitness level gets a safe, relentless burn.",
    },
    olympic: {
      tag: "Olympic Lifting",
      title: "Snatch & Clean & Jerk Lab",
      body: "Small-group technical lifting capped at 12 athletes on Eleiko competition platforms. Focuses on bar speed, triple extension, and overhead stability.",
    },
    combat: {
      tag: "Combat Studio",
      title: "Boxing & Muay Thai Conditioning",
      body: "Learn crisp combinations, defensive head movement, and heavy-bag power intervals in our dedicated striking zone. Gloves and wraps available at the desk.",
    },
    mobility: {
      tag: "Longevity",
      title: "Athletic Mobility & Spine Flow",
      body: "Controlled articular rotations, hip/thoracic opening, and loaded stretching designed specifically to unlock deeper squats, healthier shoulders, and faster recovery.",
    },
    recovery: {
      tag: "Contrast Therapy",
      title: "Sauna & 4°C Cold Plunge",
      body: "Alternate between our 92°C Finnish cedar dry sauna and 4°C filtered cold plunge tubs to lower soreness, elevate mood, and improve sleep quality.",
    },
  };

  document.querySelectorAll(".program-detail-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const info = PROGRAM_INFO[btn.dataset.program];
      if (!info) return;
      openModal({
        ...info,
        actionsHtml: `
          <a href="profile.html#schedule" class="btn btn-primary">Book in Member Portal</a>
          <a href="auth.html?mode=signup" class="btn btn-outline">Join Club</a>
        `,
      });
    });
  });

  // Shop Rendering, Product Detail Modal & Verified Reviews
  const shopGrid = document.getElementById("shop-grid");
  const pdModal = document.getElementById("product-detail-modal");
  const pdCloseBtn = document.getElementById("pd-close-btn");
  let activeProductId = null;
  let activeReviewFilter = "all";
  let selectedReviewRating = 5;

  function renderStarsText(avg) {
    const rounded = Math.round(Number(avg) || 0);
    return "★".repeat(Math.max(0, Math.min(5, rounded))) + "☆".repeat(Math.max(0, 5 - rounded));
  }

  function closeProductModal() {
    if (!pdModal) return;
    pdModal.classList.remove("open");
    pdModal.setAttribute("aria-hidden", "true");
    activeProductId = null;
  }

  pdCloseBtn?.addEventListener("click", closeProductModal);
  pdModal?.addEventListener("click", (e) => {
    if (e.target === pdModal) closeProductModal();
  });

  function paintStarPicker(val) {
    selectedReviewRating = val;
    document.querySelectorAll("#pd-star-picker .star-pick-btn").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.star) <= val);
    });
    const lbl = document.getElementById("pd-star-label");
    if (lbl) lbl.textContent = `${val} / 5`;
  }

  document.querySelectorAll("#pd-star-picker .star-pick-btn").forEach((btn) => {
    btn.addEventListener("click", () => paintStarPicker(Number(btn.dataset.star || 5)));
  });

  document.querySelectorAll("#pd-review-filters [data-rev-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeReviewFilter = btn.dataset.revFilter === "verified" ? "verified" : "all";
      document.querySelectorAll("#pd-review-filters [data-rev-filter]").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      if (activeProductId) loadModalReviews(activeProductId);
    });
  });

  async function loadModalReviews(pid) {
    const listEl = document.getElementById("pd-reviews-list");
    const subEl = document.getElementById("pd-reviews-sub");
    const sumEl = document.getElementById("pd-rating-summary");
    if (!listEl) return;
    listEl.innerHTML = `<p style="color:var(--text-muted); margin:0.5rem 0;">Loading reviews...</p>`;
    try {
      const data = await API.getProductReviews(pid, activeReviewFilter === "verified");
      const totalCnt = Number(data.review_count || 0);
      const verCnt = Number(data.verified_count || 0);
      const avg = Number(data.avg_rating || 0).toFixed(1);
      if (sumEl) {
        sumEl.innerHTML = `<span class="product-stars">${renderStarsText(data.avg_rating)}</span> <strong>${avg}</strong> <small>(${totalCnt} review${totalCnt === 1 ? "" : "s"})</small>`;
      }
      if (subEl) {
        subEl.textContent = `${totalCnt} total • ${verCnt} verified buyer${verCnt === 1 ? "" : "s"}`;
      }

      const prodIdx = products.findIndex((p) => p.id === pid);
      if (prodIdx >= 0) {
        products[prodIdx] = { ...products[prodIdx], avg_rating: Number(data.avg_rating || 0), review_count: totalCnt };
      }

      const reviews = data.reviews || [];
      if (!reviews.length) {
        listEl.innerHTML = `<div class="pd-review-empty">${
          activeReviewFilter === "verified"
            ? "No verified buyer reviews yet for this item."
            : "No reviews yet — be the first member to share feedback!"
        }</div>`;
        return;
      }

      listEl.innerHTML = reviews
        .map(
          (r) => `
          <article class="pd-review-item">
            <div class="pd-review-top">
              <div style="display:flex; flex-wrap:wrap; align-items:center; gap:0.45rem;">
                <span class="product-stars">${renderStarsText(r.rating)}</span>
                <strong>${escapeHtml(r.author_name || "Akai Lift Member")}</strong>
                ${
                  r.verified_buyer
                    ? `<span class="verified-buyer-badge">✓ Verified Buyer</span>`
                    : ""
                }
              </div>
              <small style="color:var(--text-muted);">${escapeHtml((r.created_at || "").slice(0, 10))}</small>
            </div>
            ${r.title ? `<div class="pd-review-title">${escapeHtml(r.title)}</div>` : ""}
            <p class="pd-review-comment">${escapeHtml(r.comment)}</p>
            ${
              r.admin_reply
                ? `<div class="pd-admin-reply"><strong>AKAI LIFT Store Reply:</strong> ${escapeHtml(r.admin_reply)}</div>`
                : ""
            }
          </article>
        `
        )
        .join("");
    } catch (err) {
      listEl.innerHTML = `<div class="pd-review-empty">${escapeHtml(err.message || "Could not load reviews.")}</div>`;
    }
  }

  async function openProductModal(pid) {
    const prod = products.find((p) => p.id === pid);
    if (!prod || !pdModal) return;
    activeProductId = pid;
    activeReviewFilter = "all";
    document.querySelectorAll("#pd-review-filters [data-rev-filter]").forEach((b) => {
      b.classList.toggle("active", b.dataset.revFilter === "all");
    });

    const mediaEl = document.getElementById("pd-media");
    if (mediaEl) {
      mediaEl.innerHTML = prod.image
        ? `<img src="${escapeHtml(prod.image)}" alt="${escapeHtml(prod.name)}" />`
        : `<div class="product-icon-wrap">${escapeHtml(prod.icon || "🏋️")}</div>`;
    }
    document.getElementById("pd-category").textContent = prod.category || "Shop";
    document.getElementById("pd-title").textContent = prod.name || "";
    document.getElementById("pd-desc").textContent = prod.description || "";
    document.getElementById("pd-price").textContent = formatInr(prod.price);
    const pdStock = Number(prod.stock ?? 25);
    const pdAddBtn = document.getElementById("pd-add-cart-btn");
    if (pdAddBtn) {
      pdAddBtn.disabled = pdStock <= 0;
      pdAddBtn.textContent = pdStock <= 0 ? "Out of Stock" : pdStock <= 5 ? `Add to Cart (Only ${pdStock} left)` : "Add to Cart";
    }

    const varSel = document.getElementById("pd-variant-select");
    if (varSel) {
      varSel.innerHTML = (prod.variants || ["Standard"])
        .map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`)
        .join("");
    }

    const revForm = document.getElementById("pd-review-form");
    const loginHint = document.getElementById("pd-review-login-hint");
    const errBox = document.getElementById("pd-review-error");
    if (errBox) {
      errBox.textContent = "";
      errBox.classList.remove("show");
    }
    if (API.isLoggedIn() && currentBundle?.user) {
      if (revForm) revForm.style.display = "grid";
      if (loginHint) loginHint.style.display = "none";
      paintStarPicker(5);
    } else {
      if (revForm) revForm.style.display = "none";
      if (loginHint) loginHint.style.display = "flex";
    }

    pdModal.classList.add("open");
    pdModal.setAttribute("aria-hidden", "false");
    await loadModalReviews(pid);
  }

  document.getElementById("pd-add-cart-btn")?.addEventListener("click", () => {
    if (!activeProductId) return;
    const prod = products.find((p) => p.id === activeProductId);
    if (!prod) return;
    const variant = document.getElementById("pd-variant-select")?.value || prod.variants?.[0];
    API.addToCart(prod, variant, 1);
    showToast(`Added ${prod.name} (${variant}) to cart.`, "success");
    closeProductModal();
    if (cartDrawer) cartDrawer.openDrawer();
  });

  document.getElementById("pd-review-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeProductId) return;
    const errBox = document.getElementById("pd-review-error");
    const title = document.getElementById("pd-review-title")?.value.trim() || "";
    const comment = document.getElementById("pd-review-comment")?.value.trim() || "";
    if (errBox) {
      errBox.textContent = "";
      errBox.classList.remove("show");
    }
    try {
      const res = await API.submitProductReview(activeProductId, {
        rating: selectedReviewRating,
        title,
        comment,
      });
      document.getElementById("pd-review-title").value = "";
      document.getElementById("pd-review-comment").value = "";
      showToast(
        res.verified_buyer ? "Review submitted with Verified Buyer badge!" : "Review submitted!",
        "success"
      );
      await loadModalReviews(activeProductId);
      renderShop();
    } catch (err) {
      if (errBox) {
        errBox.textContent = err.message || "Could not submit review.";
        errBox.classList.add("show");
      }
    }
  });

  function renderShop() {
    if (!shopGrid) return;
    const favIds = new Set((currentBundle?.favorites || []).map((f) => f.product_id));
    const filtered = products.filter(
      (p) => selectedShopCat === "All" || p.category === selectedShopCat
    );

    shopGrid.innerHTML = filtered
      .map(
        (prod) => {
          const isFav = favIds.has(prod.id);
          const avg = Number(prod.avg_rating || 0);
          const cnt = Number(prod.review_count || 0);
          const ratingLabel = cnt > 0
            ? `<span class="product-stars">${renderStarsText(avg)}</span> <strong>${avg.toFixed(1)}</strong> <span>(${cnt} review${cnt === 1 ? "" : "s"})</span>`
            : `<span class="product-stars">☆☆☆☆☆</span> <span>No reviews yet</span>`;
          const stockQty = Number(prod.stock ?? 25);
          const stockBadge =
            stockQty <= 0
              ? `<small class="product-stock is-out">Out of Stock</small>`
              : stockQty <= 5
              ? `<small class="product-stock is-low">Only ${stockQty} left!</small>`
              : `<small class="product-stock">In Stock</small>`;
          return `
        <article class="card product-card">
          <div>
            <div class="product-media pd-trigger" data-pd-pid="${escapeHtml(prod.id)}" style="cursor:pointer;">
              ${
                prod.image
                  ? `<img src="${escapeHtml(prod.image)}" alt="${escapeHtml(prod.name)}" loading="lazy" />`
                  : `<div class="product-icon-wrap">${escapeHtml(prod.icon || "🏋️")}</div>`
              }
              <span class="tag tag-accent product-badge">${escapeHtml(prod.badge || prod.category)}</span>
              <button type="button" class="product-fav-btn ${isFav ? "is-fav" : ""}" data-fav-pid="${escapeHtml(prod.id)}" aria-label="${isFav ? "Remove from Favorites" : "Save to Favorites"}" title="${isFav ? "Saved in Favorites" : "Save to Favorites"}"><svg viewBox="0 0 24 24" width="16" height="16" fill="${isFav ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg></button>
            </div>
            <h3 class="product-title pd-trigger" data-pd-pid="${escapeHtml(prod.id)}" style="cursor:pointer;">${escapeHtml(prod.name)}</h3>
            <button type="button" class="product-rating-row pd-trigger" data-pd-pid="${escapeHtml(prod.id)}">${ratingLabel}</button>
            <p class="product-desc">${escapeHtml(prod.description)}</p>
          </div>

          <div class="product-controls">
            <div class="product-price-row">
              <div class="product-price">${formatInr(prod.price)}</div>
              ${stockBadge}
            </div>
            <select class="input product-variant-select" data-pid="${escapeHtml(prod.id)}" style="padding:0.5rem 0.75rem; font-size:0.84rem;">
              ${(prod.variants || ["Standard"]).map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("")}
            </select>
            <div class="product-action-slot" data-pid="${escapeHtml(prod.id)}"></div>
          </div>
        </article>
      `;
        }
      )
      .join("");

    const toggleProductFavorite = async (pid) => {
      if (!API.isLoggedIn()) {
        showToast("Log in to save items to your Favorites.", "info");
        return;
      }
      try {
        currentBundle = await API.toggleFavorite(pid, "toggle");
        const saved = (currentBundle?.favorites || []).some((f) => f.product_id === pid);
        renderShop();
        showToast(saved ? "Saved to your Favorites!" : "Removed from Favorites.", saved ? "success" : "info");
      } catch (err) {
        showToast(err.message || "Could not update favorites.", "error");
      }
    };

    shopGrid.querySelectorAll(".product-fav-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleProductFavorite(btn.dataset.favPid);
      });
    });

    shopGrid.querySelectorAll(".pd-trigger").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest(".product-fav-btn")) return;
        openProductModal(el.dataset.pdPid);
      });
    });

    shopGrid.querySelectorAll(".product-action-slot").forEach((slot) => {
      const pid = slot.dataset.pid;
      const prod = products.find((p) => p.id === pid);
      if (!prod) return;
      const isFav = favIds.has(pid);
      const outOfStock = Number(prod.stock ?? 25) <= 0;
      const optItems = [];
      if (!outOfStock) {
        optItems.push({
          label: "Add to Cart",
          onClick: () => {
            const sel = shopGrid.querySelector(`.product-variant-select[data-pid="${CSS.escape(pid)}"]`);
            const variant = sel ? sel.value : prod.variants?.[0];
            API.addToCart(prod, variant, 1);
            showToast(`Added ${prod.name} (${variant}) to cart.`, "success");
            if (cartDrawer) cartDrawer.openDrawer();
          },
        });
      }
      optItems.push(
        {
          label: `Details & Reviews (${Number(prod.review_count || 0)})`,
          onClick: () => openProductModal(pid),
        },
        {
          label: isFav ? "Remove from Favorites" : "Save to Favorites",
          onClick: () => toggleProductFavorite(pid),
        }
      );
      slot.appendChild(createActionDropdown("Options", optItems, "btn btn-primary btn-sm"));
    });

    if (window.AkaiLiftEffects) {
      window.AkaiLiftEffects.initCardTilt(shopGrid);
      window.AkaiLiftEffects.initStaggeredReveal();
    }
  }

  document.querySelectorAll("#shop-filters .pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#shop-filters .pill-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      selectedShopCat = btn.dataset.cat;
      renderShop();
    });
  });

  try {
    const prodRes = await API.getProducts();
    if (prodRes?.products?.length) products = prodRes.products;
  } catch (_) {}
  renderShop();

  let lastLiveVersion = null;
  const urlParams = new URLSearchParams(window.location.search);
  const isPreviewMode = urlParams.get("preview") === "1";

  async function refreshSiteAndProductsFromServer() {
    try {
      const [cfgRes, prodRes] = await Promise.all([
        fetch("/api/site-content", { cache: "no-store" }),
        fetch("/api/products", { cache: "no-store" }),
      ]);
      if (cfgRes.ok) {
        const cfgJson = await cfgRes.json();
        if (cfgJson.live_version) lastLiveVersion = cfgJson.live_version;
        if (cfgJson.content && !isPreviewMode) {
          applySiteContent(cfgJson.content);
        }
      }
      if (prodRes.ok) {
        const prodJson = await prodRes.json();
        if (Array.isArray(prodJson.products)) {
          products = prodJson.products;
          renderShop();
        }
      }
    } catch (_) {}
  }

  try {
    let siteContent = null;
    if (isPreviewMode) {
      try {
        const rawDraft = localStorage.getItem("ironforge_editor_preview");
        if (rawDraft) siteContent = JSON.parse(rawDraft);
      } catch (_) {}
    }
    if (!siteContent) {
      const cfgRes = await fetch("/api/site-content", { cache: "no-store" });
      if (cfgRes.ok) {
        const cfgJson = await cfgRes.json();
        siteContent = cfgJson.content || null;
        if (cfgJson.live_version) lastLiveVersion = cfgJson.live_version;
      }
    }
    if (siteContent) {
      applySiteContent(siteContent);
      if (isPreviewMode) {
        showToast("Showing Website Editor Preview!", "info");
      }
    }
  } catch (_) {}

  // Instant cross-tab sync when Admin saves Website Editor or Shop edits in another open tab
  function handleIncomingLiveSync(msg) {
    if (!msg || typeof msg !== "object" || isPreviewMode) return;
    if (msg.live_version) lastLiveVersion = msg.live_version;
    if (msg.kind === "website_content" && msg.content) {
      applySiteContent(msg.content);
    } else if (msg.kind === "products_updated") {
      fetch("/api/products", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (j && Array.isArray(j.products)) {
            products = j.products;
            renderShop();
          }
        })
        .catch(() => {});
    }
  }

  if ("BroadcastChannel" in window) {
    try {
      const bc = new BroadcastChannel("ironforge_live_sync");
      bc.addEventListener("message", (ev) => handleIncomingLiveSync(ev.data));
    } catch (_) {}
  }
  window.addEventListener("storage", (ev) => {
    if (ev.key === "ironforge_sync_signal" && ev.newValue) {
      try {
        handleIncomingLiveSync(JSON.parse(ev.newValue));
      } catch (_) {}
    }
  });

  // Also check lightweight /api/live-version on focus, tab return, and 2s interval (syncs across windows/devices)
  let versionCheckBusy = false;
  async function checkLiveVersionNow() {
    if (versionCheckBusy || isPreviewMode || document.hidden) return;
    versionCheckBusy = true;
    try {
      const r = await fetch("/api/live-version", { cache: "no-store" });
      if (!r.ok) return;
      const d = await r.json();
      if (d && d.version && lastLiveVersion !== null && d.version !== lastLiveVersion) {
        lastLiveVersion = d.version;
        await refreshSiteAndProductsFromServer();
      } else if (d && d.version && lastLiveVersion === null) {
        lastLiveVersion = d.version;
      }
    } catch (_) {
    } finally {
      versionCheckBusy = false;
    }
  }

  window.addEventListener("focus", checkLiveVersionNow);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) checkLiveVersionNow();
  });
  setInterval(checkLiveVersionNow, 2000);

  function syncMembershipPlanCTAs() {
    const isSignedIn = Boolean(currentBundle?.user);
    const curPlan = currentBundle?.user?.plan_id || "";
    const curStatus = currentBundle?.user?.membership_status || "active";
    document.querySelectorAll(".plan-cta").forEach((cta) => {
      const plan = cta.dataset.plan;
      cta.href = API.getMembershipCheckoutUrl(plan, billingCycle, isSignedIn);
      if (isSignedIn) {
        if (curPlan === plan) {
          cta.textContent = curStatus === "paused" ? "Complete Payment →" : "Renew Plan →";
        } else {
          cta.textContent = "Buy & Switch →";
        }
      }
    });
    const heroPrimary = document.getElementById("hero-cta-primary");
    if (heroPrimary) {
      heroPrimary.href = isSignedIn
        ? curStatus === "paused"
          ? API.getMembershipCheckoutUrl(curPlan || "performance", billingCycle, true)
          : "#membership"
        : API.getMembershipCheckoutUrl("performance", billingCycle, false);
    }
  }

  // Billing Toggle (Monthly vs Annual)
  document.querySelectorAll("#billing-toggle .pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#billing-toggle .pill-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      billingCycle = btn.dataset.billing;
      document.querySelectorAll(".price-val").forEach((el) => {
        const rawP = billingCycle === "annual" ? el.dataset.annual : el.dataset.monthly;
        el.textContent = Number(rawP || 0).toLocaleString("en-IN");
      });
      syncMembershipPlanCTAs();
    });
  });

  syncMembershipPlanCTAs();

  // Contact / Free Day Pass Form
  document.getElementById("contact-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const submitBtn = form.querySelector('button[type="submit"]');
    const origLabel = submitBtn ? submitBtn.textContent : "";
    const payload = {
      name: document.getElementById("contact-name").value.trim(),
      email: document.getElementById("contact-email").value.trim(),
      phone: window.GymUI.getFullPhoneNumber ? window.GymUI.getFullPhoneNumber("contact-phone-input") : document.getElementById("contact-phone-input").value.trim(),
      interest: document.getElementById("contact-interest").value,
      message: document.getElementById("contact-message").value.trim(),
    };
    if (submitBtn) {
      submitBtn.classList.remove("is-success");
      submitBtn.classList.add("is-loading");
      submitBtn.disabled = true;
      submitBtn.textContent = "Sending Request...";
    }
    try {
      const res = await API.submitContact(payload);
      showToast(res.message || "Request submitted!", "success");
      form.reset();
      if (submitBtn) {
        submitBtn.classList.remove("is-loading");
        submitBtn.classList.add("is-success");
        submitBtn.textContent = "Request Sent ✓";
        setTimeout(() => {
          submitBtn.classList.remove("is-success");
          submitBtn.disabled = false;
          submitBtn.textContent = origLabel;
        }, 1800);
      }
    } catch (err) {
      if (submitBtn) {
        submitBtn.classList.remove("is-loading");
        submitBtn.disabled = false;
        submitBtn.textContent = origLabel;
      }
      showToast(err.message, "error");
    }
  });
});
