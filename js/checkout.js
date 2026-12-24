/**
 * AKAI LIFT — Payout & Checkout Page Logic
 */

document.addEventListener("DOMContentLoaded", async () => {
  const API = window.GymAPI;
  const { SVG_MINUS, SVG_PLUS, escapeHtml, formatInr, showToast, getBillPdfUrl, syncNavbarAuth, initMobileNav } = window.GymUI;

  initMobileNav();

  const bundle = await syncNavbarAuth();
  const pageParams = new URLSearchParams(window.location.search);
  const isMembershipCheckout = pageParams.get("type") === "membership";
  const nextSelf = `checkout.html${window.location.search || ""}`;
  if (!bundle || !bundle.user) {
    window.location.replace(`auth.html?mode=login&next=${encodeURIComponent(nextSelf)}`);
    return;
  }
  let selectedMethod = "card";
  let memPlanId = API.PLANS[(pageParams.get("plan") || "").toLowerCase()]
    ? pageParams.get("plan").toLowerCase()
    : (bundle.user.plan_id || "performance");
  let memBillingCycle = (pageParams.get("billing") || bundle.user.billing_cycle || "monthly") === "annual" ? "annual" : "monthly";
  let memAppliedPromo = "";
  let memLivePricing = null;
  let appliedPromo = isMembershipCheckout ? "" : (API.getAppliedCoupon ? API.getAppliedCoupon() : "");
  let liveTaxPercent = 18;
  try {
    const cfg = await API.getConfig();
    if (typeof cfg?.tax_percent === "number") liveTaxPercent = cfg.tax_percent;
  } catch (_) {}

  const promoInput = document.getElementById("co-promo");
  const applyPromoBtn = document.getElementById("apply-promo-btn");
  const removePromoBtn = document.getElementById("remove-promo-btn");
  const couponFeedbackEl = document.getElementById("co-coupon-feedback");
  if (promoInput && !isMembershipCheckout && appliedPromo) promoInput.value = appliedPromo;
  if (promoInput && isMembershipCheckout) promoInput.placeholder = "Promo Code (EVE10, FIRST200)";

  function showCouponFeedback(msg, isError = false) {
    if (!couponFeedbackEl) return;
    if (!msg) {
      couponFeedbackEl.style.display = "none";
      couponFeedbackEl.textContent = "";
      couponFeedbackEl.classList.remove("is-error", "is-success");
      return;
    }
    couponFeedbackEl.style.display = "block";
    couponFeedbackEl.textContent = msg;
    couponFeedbackEl.classList.toggle("is-error", Boolean(isError));
    couponFeedbackEl.classList.toggle("is-success", !isError);
  }

  // Pre-fill member info if signed in
  if (bundle?.user) {
    document.getElementById("co-name").value = bundle.user.full_name || "";
    document.getElementById("co-email").value = bundle.user.email || "";
    document.getElementById("co-phone").value = bundle.user.phone || "";
    const cardHolderEl = document.getElementById("card-holder");
    if (cardHolderEl && !cardHolderEl.readOnly) {
      cardHolderEl.value = (bundle.user.full_name || "").toUpperCase();
    }
  }

  // Render deterministic UPI QR SVG
  function renderUpiQr() {
    const box = document.getElementById("upi-qr-box");
    if (!box) return;
    const size = 9;
    let seed = 48271;
    const cells = [];
    const cs = 8;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const finder = (r < 3 && c < 3) || (r < 3 && c >= size - 3) || (r >= size - 3 && c < 3);
        seed = (seed * 1664525 + 1013904223) >>> 0;
        if (finder || (seed & 3) !== 0) {
          cells.push(`<rect x="${c * cs}" y="${r * cs}" width="${cs - 1}" height="${cs - 1}" fill="#212529" rx="1"/>`);
        }
      }
    }
    const px = size * cs;
    box.innerHTML = `<svg width="${px}" height="${px}" viewBox="0 0 ${px} ${px}" xmlns="http://www.w3.org/2000/svg">${cells.join("")}</svg>`;
  }
  renderUpiQr();

  // Format card number & expiry
  const cardNumInput = document.getElementById("card-number");
  cardNumInput?.addEventListener("input", () => {
    const digits = cardNumInput.value.replace(/\D/g, "").slice(0, 16);
    cardNumInput.value = digits.replace(/(.{4})/g, "$1 ").trim();
  });

  const cardExpInput = document.getElementById("card-expiry");
  cardExpInput?.addEventListener("input", () => {
    const digits = cardExpInput.value.replace(/\D/g, "").slice(0, 4);
    cardExpInput.value = digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
  });

  // Delivery vs Pickup toggle (Shop orders)
  const deliveryField = document.getElementById("co-delivery-field");
  const deliverySelect = document.getElementById("co-delivery-mode");
  const addrInput = document.getElementById("co-address");
  const addrWrap = document.getElementById("co-address-wrap");
  if (isMembershipCheckout) {
    const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setText("co-page-eyebrow", "Membership Payout");
    setText("co-page-title", "Membership Payment & Activation");
    setText("co-page-subtitle", "Select Monthly or Annual billing, apply any eligible coupon, and pay securely to activate your AKAI LIFT membership.");
    setText("co-step1-eyebrow", "Step 1 · Member Information");
    setText("co-step1-title", "Account & Billing Details");
    setText("co-summary-eyebrow", "Plan Summary");
    setText("co-summary-title", "Selected Membership Tier");
    if (deliveryField) deliveryField.style.display = "none";
    if (addrWrap) addrWrap.style.display = "none";
    if (addrInput) {
      addrInput.required = false;
      addrInput.value = "Club Membership Desk — 420 Forge District Blvd";
    }
    const codBtn = document.querySelector('#payment-methods .payment-option-btn[data-method="cod"] span');
    if (codBtn) codBtn.textContent = "Reserve now & pay at club desk";
    const shipRow = document.getElementById("co-shipping-row");
    if (shipRow) shipRow.style.display = "none";
  }

  deliverySelect?.addEventListener("change", () => {
    if (isMembershipCheckout) return;
    if (deliverySelect.value === "pickup") {
      addrInput.value = "Club Desk Pickup — 420 Forge District Blvd";
      addrWrap.style.opacity = "0.75";
    } else {
      if (addrInput.value.startsWith("Club Desk Pickup")) addrInput.value = "";
      addrWrap.style.opacity = "1";
    }
    renderCheckout();
  });

  // Payment method switching
  document.querySelectorAll("#payment-methods .payment-option-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedMethod = btn.dataset.method;
      document.querySelectorAll("#payment-methods .payment-option-btn").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".payment-panel").forEach((p) => p.classList.toggle("active", p.id === `pay-panel-${selectedMethod}`));
      renderCheckout();
    });
  });

  async function refreshMembershipPricing(showFeedbackOnResult = false) {
    try {
      const res = await API.validateMembershipCoupon(memPlanId, memBillingCycle, memAppliedPromo);
      memLivePricing = res.pricing;
      if (showFeedbackOnResult) {
        if (memAppliedPromo && res.valid) {
          showCouponFeedback(res.message || `${memAppliedPromo} applied!`, false);
          showToast(res.message || `${memAppliedPromo} applied!`, "success");
        } else if (memAppliedPromo && !res.valid) {
          const msg = res.message || "Coupon is not valid for memberships.";
          memAppliedPromo = "";
          showCouponFeedback(msg, true);
          showToast(msg, "error");
        }
      }
    } catch (err) {
      memLivePricing = API.computeMembershipTotals(memPlanId, memBillingCycle, memAppliedPromo, liveTaxPercent);
      if (showFeedbackOnResult) {
        memAppliedPromo = "";
        showCouponFeedback(err.message || "Could not validate coupon.", true);
      }
    }
    renderCheckout();
  }

  // Promo / Coupon Code Validation via backend
  applyPromoBtn?.addEventListener("click", async () => {
    const code = (promoInput?.value || "").trim().toUpperCase();
    if (!code) {
      showCouponFeedback(isMembershipCheckout ? "Enter EVE10 or FIRST200." : "Enter EVE10, FIRST200, or PRO15.", true);
      return;
    }
    if (isMembershipCheckout) {
      memAppliedPromo = code;
      await refreshMembershipPricing(true);
      return;
    }
    try {
      const isPickup = deliverySelect?.value === "pickup";
      const res = await API.validateCoupon(code, API.getCart(), selectedMethod, isPickup);
      if (res.valid) {
        appliedPromo = code;
        API.setAppliedCoupon(code);
        showCouponFeedback(res.message || `${code} applied!`, false);
        showToast(res.message || `${code} applied!`, "success");
      } else {
        appliedPromo = "";
        API.setAppliedCoupon("");
        showCouponFeedback(res.message || "Coupon not eligible for current cart.", true);
        showToast(res.message || "Coupon not eligible.", "error");
      }
    } catch (err) {
      showCouponFeedback(err.message || "Could not validate coupon.", true);
      showToast(err.message || "Coupon validation error.", "error");
    }
    renderCheckout();
  });

  removePromoBtn?.addEventListener("click", () => {
    if (isMembershipCheckout) {
      memAppliedPromo = "";
      if (promoInput) promoInput.value = "";
      showCouponFeedback("Coupon removed.", false);
      refreshMembershipPricing(false);
      return;
    }
    appliedPromo = "";
    API.setAppliedCoupon("");
    if (promoInput) promoInput.value = "";
    showCouponFeedback("Coupon removed.", false);
    renderCheckout();
  });

  function renderMembershipCheckout() {
    const emptyEl = document.getElementById("checkout-empty");
    const workspaceEl = document.getElementById("checkout-workspace");
    const receiptEl = document.getElementById("checkout-receipt");
    if (receiptEl.style.display === "block") return;
    emptyEl.style.display = "none";
    workspaceEl.style.display = "grid";

    const pricing = memLivePricing || API.computeMembershipTotals(memPlanId, memBillingCycle, memAppliedPromo, liveTaxPercent);
    const planInfo = pricing.plan || API.PLANS[memPlanId] || API.PLANS.performance;
    const perks = (planInfo.perks || API.PLANS[memPlanId]?.perks || []).slice(0, 4);

    const shipWrap = document.getElementById("co-shipping-progress");
    const bundleBadgeEl = document.getElementById("co-bundle-badge");
    const bundleRow = document.getElementById("co-bundle-row");
    if (shipWrap) shipWrap.style.display = "none";
    if (bundleBadgeEl) bundleBadgeEl.style.display = "none";
    if (bundleRow) bundleRow.style.display = "none";

    const listEl = document.getElementById("co-items-list");
    listEl.innerHTML = `
      <div style="background:rgba(255,255,255,0.06); border:1px solid rgba(255,255,255,0.14); border-radius:12px; padding:1rem; display:grid; gap:0.85rem;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.75rem; flex-wrap:wrap;">
          <div>
            <strong style="color:#fff; font-size:1.05rem;">AKAI LIFT ${escapeHtml(planInfo.name)}</strong>
            <div style="font-size:0.82rem; color:var(--pale-slate); margin-top:0.2rem;">
              ${memBillingCycle === "annual" ? "12 Months Access · 20% Annual Savings" : "30 Days Access · Monthly Plan"}
            </div>
          </div>
          <strong style="color:#fff; font-size:1.05rem;">${formatInr(pricing.subtotal)}</strong>
        </div>

        <div style="display:grid; gap:0.45rem;">
          <label for="co-mem-plan-select" style="font-size:0.75rem; text-transform:uppercase; letter-spacing:0.06em; color:var(--pale-slate);">Membership Tier</label>
          <select id="co-mem-plan-select" class="input" style="background:rgba(248,249,250,0.95); color:#161a1d;">
            ${Object.values(API.PLANS)
              .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === memPlanId ? "selected" : ""}>${escapeHtml(p.name)} — ₹${Number(p.monthly_price).toLocaleString("en-IN")}/mo</option>`)
              .join("")}
          </select>
        </div>

        <div style="display:flex; gap:0.45rem;" id="co-mem-cycle-toggle">
          <button type="button" class="pill-btn ${memBillingCycle === "monthly" ? "active" : ""}" data-cycle="monthly" style="flex:1;">Monthly</button>
          <button type="button" class="pill-btn ${memBillingCycle === "annual" ? "active" : ""}" data-cycle="annual" style="flex:1;">Annual (Save 20%)</button>
        </div>

        ${perks.length ? `<ul style="margin:0; padding-left:1.1rem; display:grid; gap:0.25rem; font-size:0.8rem; color:var(--pale-slate);">${perks.map((pk) => `<li>${escapeHtml(pk)}</li>`).join("")}</ul>` : ""}
      </div>
    `;

    document.getElementById("co-mem-plan-select")?.addEventListener("change", (e) => {
      memPlanId = e.target.value;
      refreshMembershipPricing(false);
    });
    document.querySelectorAll("#co-mem-cycle-toggle .pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        memBillingCycle = btn.dataset.cycle === "annual" ? "annual" : "monthly";
        refreshMembershipPricing(false);
      });
    });

    if (removePromoBtn && applyPromoBtn) {
      const hasValidCoupon = Boolean(pricing.coupon_valid);
      removePromoBtn.style.display = hasValidCoupon ? "inline-flex" : "none";
      applyPromoBtn.style.display = hasValidCoupon ? "none" : "inline-flex";
    }

    document.getElementById("co-subtotal").textContent = formatInr(pricing.subtotal);
    const discRow = document.getElementById("co-discount-row");
    if (Number(pricing.coupon_discount || 0) > 0) {
      discRow.style.display = "flex";
      document.getElementById("co-discount-label").textContent = `Coupon (${pricing.coupon_code})`;
      document.getElementById("co-discount").textContent = `-${formatInr(pricing.coupon_discount)}`;
    } else {
      discRow.style.display = "none";
    }

    const taxRate = Number(pricing.tax_rate ?? liveTaxPercent);
    const halfRate = (taxRate / 2).toFixed(1).replace(/\.0$/, "");
    const cgstRateEl = document.getElementById("co-cgst-rate");
    const sgstRateEl = document.getElementById("co-sgst-rate");
    if (cgstRateEl) cgstRateEl.textContent = halfRate;
    if (sgstRateEl) sgstRateEl.textContent = halfRate;
    document.getElementById("co-cgst").textContent = formatInr(pricing.cgst_amount);
    document.getElementById("co-sgst").textContent = formatInr(pricing.sgst_amount);
    document.getElementById("co-total").textContent = formatInr(pricing.total);
    document.getElementById("place-order-btn").textContent =
      selectedMethod === "cod"
        ? `Confirm Plan (${formatInr(pricing.total)} Pay at Gym Desk)`
        : `Pay ${formatInr(pricing.total)} & Activate Membership`;
  }

  function renderCheckout() {
    if (isMembershipCheckout) {
      renderMembershipCheckout();
      return;
    }
    const items = API.getCart();
    const emptyEl = document.getElementById("checkout-empty");
    const workspaceEl = document.getElementById("checkout-workspace");
    const receiptEl = document.getElementById("checkout-receipt");
    if (receiptEl.style.display === "block") return;

    if (!items.length) {
      emptyEl.style.display = "block";
      workspaceEl.style.display = "none";
      return;
    }
    emptyEl.style.display = "none";
    workspaceEl.style.display = "grid";

    const listEl = document.getElementById("co-items-list");
    listEl.innerHTML = items
      .map(
        (item) => `
        <div class="co-item-row">
          <div class="co-item-info">
            <strong class="co-item-name">${escapeHtml(item.name)}</strong>
            <small class="co-item-variant">${escapeHtml(item.variant)} • ${formatInr(item.price)} each</small>
          </div>
          <div class="co-item-actions">
            <button type="button" class="qty-btn co-qty-btn" data-key="${escapeHtml(item.key)}" data-delta="-1" aria-label="Decrease quantity">${SVG_MINUS}</button>
            <span class="qty-value co-qty-value">${item.qty}</span>
            <button type="button" class="qty-btn co-qty-btn" data-key="${escapeHtml(item.key)}" data-delta="1" aria-label="Increase quantity">${SVG_PLUS}</button>
            <strong class="co-item-price">${formatInr(item.price * item.qty)}</strong>
          </div>
        </div>
      `
      )
      .join("");

    listEl.querySelectorAll(".co-qty-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        API.updateCartQty(btn.dataset.key, Number(btn.dataset.delta));
        renderCheckout();
      });
    });

    const isPickup = deliverySelect?.value === "pickup";
    const totals = API.computeTotals(items, bundle, appliedPromo, selectedMethod, isPickup, liveTaxPercent);

    if (appliedPromo && !totals.couponValid) {
      showCouponFeedback(totals.couponMessage, true);
    }
    if (removePromoBtn && applyPromoBtn) {
      const hasValidCoupon = Boolean(totals.couponValid);
      removePromoBtn.style.display = hasValidCoupon ? "inline-flex" : "none";
      applyPromoBtn.style.display = hasValidCoupon ? "none" : "inline-flex";
    }

    const shipWrap = document.getElementById("co-shipping-progress");
    const shipMsg = document.getElementById("co-ship-msg");
    const shipPct = document.getElementById("co-ship-pct");
    const shipFill = document.getElementById("co-ship-fill");
    const pct = Math.min(100, Math.round((totals.taxableAmount / totals.freeShippingThreshold) * 100));
    if (shipWrap && shipMsg && shipPct && shipFill) {
      shipWrap.classList.toggle("is-unlocked", Boolean(totals.freeShippingUnlocked));
      shipMsg.textContent = totals.freeShippingUnlocked
        ? "You've unlocked FREE delivery!"
        : `Add ${formatInr(totals.amountToFreeShipping)} more for FREE delivery`;
      shipPct.textContent = `${pct}%`;
      shipFill.style.width = `${pct}%`;
    }

    const bundleBadgeEl = document.getElementById("co-bundle-badge");
    if (bundleBadgeEl) {
      if (totals.bundleApplied) {
        bundleBadgeEl.style.display = "block";
        bundleBadgeEl.textContent = totals.bundleBadge;
      } else {
        bundleBadgeEl.style.display = "none";
      }
    }

    document.getElementById("co-subtotal").textContent = formatInr(totals.subtotal);
    const bundleRow = document.getElementById("co-bundle-row");
    if (bundleRow) {
      if (totals.bundleDiscount > 0) {
        bundleRow.style.display = "flex";
        document.getElementById("co-bundle-amt").textContent = `-${formatInr(totals.bundleDiscount)}`;
      } else {
        bundleRow.style.display = "none";
      }
    }

    const discRow = document.getElementById("co-discount-row");
    if (totals.couponDiscount > 0) {
      discRow.style.display = "flex";
      document.getElementById("co-discount-label").textContent = `Coupon (${totals.couponCode})`;
      document.getElementById("co-discount").textContent = `-${formatInr(totals.couponDiscount)}`;
    } else {
      discRow.style.display = "none";
    }

    const halfRate = (totals.taxRate / 2).toFixed(1).replace(/\.0$/, "");
    const cgstRateEl = document.getElementById("co-cgst-rate");
    const sgstRateEl = document.getElementById("co-sgst-rate");
    const cgstEl = document.getElementById("co-cgst");
    const sgstEl = document.getElementById("co-sgst");
    if (cgstRateEl) cgstRateEl.textContent = halfRate;
    if (sgstRateEl) sgstRateEl.textContent = halfRate;
    if (cgstEl) cgstEl.textContent = formatInr(totals.cgstAmount);
    if (sgstEl) sgstEl.textContent = formatInr(totals.sgstAmount);

    document.getElementById("co-shipping").textContent = totals.shipping === 0 ? "FREE" : formatInr(totals.shipping);
    document.getElementById("co-total").textContent = formatInr(totals.total);
    document.getElementById("place-order-btn").textContent =
      selectedMethod === "cod"
        ? `Confirm Order (${formatInr(totals.total)} Pay on Delivery / Desk)`
        : `Pay ${formatInr(totals.total)} & Confirm Order`;
  }

  // Submit Payout
  const errBox = document.getElementById("checkout-error");
  function showErr(msg) {
    if (!msg) {
      errBox.classList.remove("show");
      errBox.textContent = "";
      return;
    }
    errBox.textContent = msg;
    errBox.classList.add("show");
  }

  document.getElementById("checkout-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    showErr("");
    const items = isMembershipCheckout ? [] : API.getCart();
    if (!isMembershipCheckout && !items.length) {
      showErr("Your cart is empty.");
      return;
    }

    let paymentSummary = "";
    if (selectedMethod === "card") {
      const holder = document.getElementById("card-holder").value.trim();
      const digits = document.getElementById("card-number").value.replace(/\D/g, "");
      const exp = document.getElementById("card-expiry").value.trim();
      const cvv = document.getElementById("card-cvv").value.trim();
      if (holder.length < 2 || digits.length < 12 || !/^\d{2}\/\d{2}$/.test(exp) || cvv.length < 3) {
        showErr("Please enter valid card details (name, card number, MM/YY expiry, and CVV).");
        return;
      }
      paymentSummary = `Card •••• ${digits.slice(-4)}`;
    } else if (selectedMethod === "upi") {
      const upiId = document.getElementById("upi-id").value.trim();
      if (!upiId.includes("@")) {
        showErr("Please enter a valid UPI ID (e.g. name@okaxis).");
        return;
      }
      paymentSummary = `UPI (${upiId})`;
    } else if (selectedMethod === "wallet") {
      paymentSummary = document.getElementById("wallet-provider").value;
    } else {
      paymentSummary = isMembershipCheckout || deliverySelect.value === "pickup" ? "Pay at Club Desk" : "Cash on Delivery";
    }

    const submitBtn = document.getElementById("place-order-btn");
    if (submitBtn) submitBtn.disabled = true;

    try {
      let res;
      if (isMembershipCheckout) {
        res = await API.checkoutMembership({
          customer_name: document.getElementById("co-name").value.trim(),
          customer_email: document.getElementById("co-email").value.trim(),
          customer_phone: window.GymUI.getFullPhoneNumber ? window.GymUI.getFullPhoneNumber("co-phone") : document.getElementById("co-phone").value.trim(),
          plan_id: memPlanId,
          billing_cycle: memBillingCycle,
          payment_method: selectedMethod,
          payment_summary: paymentSummary,
          promo_code: memAppliedPromo,
        });
      } else {
        const payload = {
          customer_name: document.getElementById("co-name").value.trim(),
          customer_email: document.getElementById("co-email").value.trim(),
          customer_phone: window.GymUI.getFullPhoneNumber ? window.GymUI.getFullPhoneNumber("co-phone") : document.getElementById("co-phone").value.trim(),
          shipping_address: document.getElementById("co-address").value.trim(),
          payment_method: selectedMethod,
          payment_summary: paymentSummary,
          promo_code: appliedPromo,
          items: items.map((i) => ({ id: i.id, variant: i.variant, qty: i.qty })),
        };
        res = await API.placeOrder(payload);
      }
      const order = res.order;
      document.getElementById("checkout-workspace").style.display = "none";
      const receipt = document.getElementById("checkout-receipt");
      receipt.style.display = "block";

      if (isMembershipCheckout) {
        const rTag = document.getElementById("receipt-tag");
        const rTitle = document.getElementById("receipt-title");
        const rShop = document.getElementById("receipt-shop-link");
        const rProf = document.getElementById("receipt-profile-link");
        if (rTag) rTag.textContent = "Membership Active";
        if (rTitle) rTitle.textContent = `${order.items?.[0]?.name || "Membership"} Activated`;
        if (rProf) rProf.textContent = "Open Member Portal";
        if (rShop) {
          rShop.textContent = "Back to Home";
          rShop.href = "index.html";
        }
      }

      document.getElementById("receipt-subtitle").textContent = isMembershipCheckout
        ? `Confirmation & invoice ${order.invoice_number || "Bill Ready"} sent for ${order.customer_email}. Your club membership is now active!`
        : `Confirmation sent for ${order.customer_email}. Order ${order.order_code} (${order.invoice_number || "Bill Ready"}) is placed.`;
      document.getElementById("receipt-meta").innerHTML = `
        <li><span>Invoice Number</span><strong>${escapeHtml(order.invoice_number || "—")}</strong></li>
        <li><span>Order ID</span><strong>${escapeHtml(order.order_code)}</strong></li>
        <li><span>Payment Mode</span><strong>${escapeHtml(order.payment_summary)} (${escapeHtml(order.payment_status || "Paid")})</strong></li>
        <li><span>${isMembershipCheckout ? "Activation" : "Fulfillment"}</span><strong>${escapeHtml(order.shipping_address)}</strong></li>
        ${Number(order.bundle_discount || 0) > 0 ? `<li><span>Combo Deal (-10%)</span><strong>−${formatInr(order.bundle_discount)}</strong></li>` : ""}
        ${Number(order.coupon_discount || 0) > 0 ? `<li><span>Coupon (${escapeHtml(order.coupon_code || "")})</span><strong>−${formatInr(order.coupon_discount)}</strong></li>` : ""}
        <li><span>CGST (9%) + SGST (9%)</span><strong>${formatInr(order.cgst_amount || 0)} + ${formatInr(order.sgst_amount || 0)}</strong></li>
        ${isMembershipCheckout ? "" : `<li><span>Delivery Fee</span><strong>${Number(order.shipping || 0) === 0 ? "FREE" : formatInr(order.shipping)}</strong></li>`}
        <li><span>Total Paid</span><strong>${formatInr(order.total)}</strong></li>
      `;
      const pdfBtn = document.getElementById("receipt-pdf-btn");
      if (pdfBtn && (order.receipt_sig || bundle?.user)) {
        pdfBtn.href = getBillPdfUrl(order.order_code, order.receipt_sig || "");
        pdfBtn.style.display = "inline-flex";
      }
      document.getElementById("receipt-print-btn")?.addEventListener("click", () => window.print());
      document.getElementById("receipt-items").innerHTML = (order.items || [])
        .map(
          (it) => `
          <div class="workout-item">
            <div>
              <strong>${escapeHtml(it.name)}</strong>
              <div style="font-size:0.84rem; color:var(--text-secondary);">${escapeHtml(it.variant)} • Qty ${it.qty}</div>
            </div>
            <strong>${formatInr(it.line_total)}</strong>
          </div>
        `
        )
        .join("");
      showToast(isMembershipCheckout ? `${res.message || "Membership activated!"}` : `Order ${order.order_code} confirmed!`, "success");
    } catch (err) {
      if (submitBtn) submitBtn.disabled = false;
      showErr(err.message);
    }
  });

  if (isMembershipCheckout) {
    await refreshMembershipPricing(false);
  } else {
    renderCheckout();
  }
});
