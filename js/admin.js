/**
 * AKAI LIFT — Admin Panel Client Script (Phase 1)
 * Pure Vanilla JS: server-backed admin session/CSRF auth, responsive sidebar,
 * confirmation modal, plain-English helpers, and SVG Dashboard charts.
 */

(function () {
  const PAGE_META = {
    dashboard: {
      title: "Dashboard",
      helper: "See your gym numbers, recent orders, and quick shortcuts in one place.",
    },
    editor: {
      title: "Website Editor",
      helper: "Edit hero text, sections, plans, colors, and footer without touching code.",
    },
    shop: {
      title: "Shop Manager",
      helper: "Add, edit, hide, or delete store products and keep stock up to date.",
    },
    orders: {
      title: "Orders and Bills",
      helper: "Filter shop orders, update shipping status, and print or download PDF bills.",
    },
    memberships: {
      title: "Membership Records",
      helper: "Check days remaining and extend, pause, renew, or cancel memberships.",
    },
    "demo-users": {
      title: "Demo Users",
      helper: "Track trial visitors and convert them into full members.",
    },
    members: {
      title: "Members and Profiles",
      helper: "Edit member profiles, fix daily streaks, or block accounts.",
    },
    favorites: {
      title: "User Orders & Favorites",
      helper: "Pick any user to view their orders, bills, and saved items.",
    },
    reports: {
      title: "Excel Reports",
      helper: "Download separate Excel (.xlsx) reports for orders, revenue, memberships, members, stock, and logs.",
    },
    checkin: {
      title: "Front-Desk Check-In",
      helper: "Search a member by name, email, phone, or Pass ID to log today's attendance and streak.",
    },
    classes: {
      title: "Classes & Bookings",
      helper: "Manage weekly gym classes, coach slots, room limits, and see who booked each session.",
    },
    coupons: {
      title: "Promo Codes",
      helper: "Create, pause, or delete shop discount codes used at checkout.",
    },
    inquiries: {
      title: "Customer Inquiries",
      helper: "Track website leads, trial pass requests, and convert visitors into 3-day demo users.",
    },
    support: {
      title: "Customer Support",
      helper: "Answer member help requests, order cancellation questions, and billing tickets.",
    },
    reviews: {
      title: "Product Reviews",
      helper: "Read customer ratings, reply to buyers, or hide inappropriate comments.",
    },
    settings: {
      title: "Settings",
      helper: "Manage Owner/Staff accounts, maintenance mode, bill details, and backups.",
      ownerOnly: true,
    },
    activity: {
      title: "Activity Log",
      helper: "See a record of what changed, who changed it, and when.",
    },
  };

  const SHORTCUTS = [
    { page: "checkin", title: "Front-Desk Check-In", desc: "Log attendance by Pass ID" },
    { page: "shop", title: "Shop Manager", desc: "Add or edit products" },
    { page: "orders", title: "Orders and Bills", desc: "Status updates & PDF bills" },
    { page: "memberships", title: "Membership Records", desc: "Check days remaining" },
    { page: "classes", title: "Classes & Bookings", desc: "Edit schedule & rosters" },
    { page: "coupons", title: "Promo Codes", desc: "Manage checkout discounts" },
    { page: "inquiries", title: "Customer Inquiries", desc: "Reply or give 3-day demo" },
    { page: "support", title: "Customer Support", desc: "Reply to help & order tickets" },
    { page: "reviews", title: "Product Reviews", desc: "Reply or moderate ratings" },
    { page: "demo-users", title: "Demo Users", desc: "Convert trial visitors" },
    { page: "members", title: "Members and Profiles", desc: "Edit profiles & streaks" },
    { page: "favorites", title: "Orders & Favorites", desc: "View a member's items" },
    { page: "reports", title: "Excel Reports", desc: "Separate .xlsx reports" },
    { page: "editor", title: "Website Editor", desc: "Change site text & theme" },
    { page: "settings", title: "Settings", desc: "Admins, maintenance & DB", ownerOnly: true },
    { page: "activity", title: "Activity Log", desc: "Audit recent changes" },
  ];

  const state = {
    admin: null,
    csrfToken: "",
    activePage: "dashboard",
    products: [],
    orders: [],
    memberships: [],
    demoUsers: [],
    members: [],
    classesList: [],
    couponsList: [],
    inquiriesList: [],
    supportTickets: [],
    reviewsList: [],
    checkinResults: [],
    maintenanceMode: false,
    activeMemberDetail: null,
    activeFavUserId: null,
    activeFavTab: "orders",
    allProducts: [],
    plans: {},
    activeBillCode: "",
    apiCache: new Map(),
    inFlightGet: new Map(),
  };

  /* ---------- Small Helpers & Live Sync ---------- */
  function el(id) {
    return document.getElementById(id);
  }

  function debounce(fn, waitMs = 140) {
    let timer = null;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), waitMs);
    };
  }

  let liveChannel = null;
  try {
    if ("BroadcastChannel" in window) {
      liveChannel = new BroadcastChannel("ironforge_live_sync");
    }
  } catch (_) {}

  function broadcastLiveSync(kind, content = null, liveVersion = null) {
    const msg = { kind, content, live_version: liveVersion, ts: Date.now() };
    try {
      if (liveChannel) liveChannel.postMessage(msg);
    } catch (_) {}
    try {
      localStorage.setItem("ironforge_sync_signal", JSON.stringify(msg));
    } catch (_) {}
  }

  function formatMoney(val) {
    return "₹" + Number(val || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function normalizeOrderStatus(st) {
    const s = String(st || "").trim().toLowerCase();
    if (s === "pending" || s === "confirmed" || s === "order placed") return "Order Placed";
    if (s === "packed") return "Packed";
    if (s === "shipped" || s === "dispatched") return "Dispatched";
    if (s === "delivered") return "Delivered";
    if (s === "cancelled") return "Cancelled";
    return "Order Placed";
  }

  function showToast(message, type = "info") {
    const wrap = el("admin-toasts");
    if (!wrap) return;
    const item = document.createElement("div");
    item.className = `toast toast-${type}`;
    item.textContent = message;
    wrap.appendChild(item);
    requestAnimationFrame(() => item.classList.add("show"));
    setTimeout(() => {
      item.classList.remove("show");
      setTimeout(() => item.remove(), 250);
    }, 3200);
  }

  function setStatusBanner(message = "", isError = false) {
    const box = el("admin-status-banner");
    if (!box) return;
    if (!message) {
      box.hidden = true;
      box.textContent = "";
      box.classList.remove("error");
      return;
    }
    box.hidden = false;
    box.textContent = message;
    box.classList.toggle("error", Boolean(isError));
  }

  async function apiRequest(path, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const force = Boolean(options.force);
    const cacheableGet = method === "GET" && path !== "/api/admin/me" && !path.includes("/bill");

    if (method !== "GET" && method !== "HEAD") {
      state.apiCache.clear();
    } else if (cacheableGet && !force) {
      const hit = state.apiCache.get(path);
      if (hit && Date.now() - hit.ts < 12000) {
        return hit.data;
      }
      const pending = state.inFlightGet.get(path);
      if (pending) return pending;
    }

    const headers = { ...(options.headers || {}) };
    if (options.body && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    if (method !== "GET" && method !== "HEAD" && state.csrfToken) {
      headers["X-CSRF-Token"] = state.csrfToken;
    }

    const exec = (async () => {
      const res = await fetch(path, {
        ...options,
        method,
        headers,
        credentials: "same-origin",
      });

      const data = await res.json().catch(() => ({}));
      if (res.status === 401 && path !== "/api/admin/login") {
        showLoginView();
        throw new Error(data.error || "Please sign in again.");
      }
      if (!res.ok) {
        throw new Error(data.error || "Request failed.");
      }
      if (cacheableGet) {
        state.apiCache.set(path, { data, ts: Date.now() });
      }
      return data;
    })();

    if (cacheableGet) {
      state.inFlightGet.set(path, exec);
      exec.finally(() => state.inFlightGet.delete(path));
    }
    return exec;
  }

  async function downloadBlobWithAuth(url, fallbackFilename, triggerBtn = null) {
    const prevText = triggerBtn ? triggerBtn.textContent : "";
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = "Downloading...";
    }
    try {
      const res = await fetch(url, { credentials: "same-origin" });
      if (res.status === 401) {
        showLoginView();
        throw new Error("Please sign in again.");
      }
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || "Download failed.");
      }
      const disp = res.headers.get("Content-Disposition") || "";
      const match = disp.match(/filename="([^"]+)"/i);
      const filename = match ? match[1] : fallbackFilename;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
      showToast(`Downloaded ${filename}`, "success");
    } catch (err) {
      showToast(err.message || "Could not download file.", "error");
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = prevText;
      }
    }
  }

  /* ---------- Reusable Action Dropdown Menus ---------- */
  let activeFloatingMenu = null;
  let activeFloatingTrigger = null;

  function closeAllActionDropdowns() {
    if (activeFloatingMenu) {
      activeFloatingMenu.remove();
      activeFloatingMenu = null;
    }
    if (activeFloatingTrigger) {
      activeFloatingTrigger.setAttribute("aria-expanded", "false");
      activeFloatingTrigger = null;
    }
    document.querySelectorAll(".admin-inline-menu").forEach((m) => {
      m.hidden = true;
    });
    document.querySelectorAll(".admin-dd-toggle").forEach((b) => {
      b.setAttribute("aria-expanded", "false");
    });
  }

  document.addEventListener("click", (e) => {
    const toggle = e.target.closest(".admin-dd-toggle");
    if (toggle) {
      e.stopPropagation();
      const wrap = toggle.closest(".admin-inline-dropdown");
      const menu = wrap?.querySelector(".admin-inline-menu");
      if (!menu) return;
      const willOpen = menu.hidden;
      closeAllActionDropdowns();
      if (willOpen) {
        menu.hidden = false;
        toggle.setAttribute("aria-expanded", "true");
      }
      return;
    }
    if (e.target.closest(".admin-floating-menu") || e.target.closest(".admin-inline-menu")) {
      if (e.target.closest(".admin-menu-item")) {
        setTimeout(closeAllActionDropdowns, 0);
      }
      return;
    }
    if (!e.target.closest(".admin-action-dd-wrap")) {
      closeAllActionDropdowns();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeAllActionDropdowns();
  });
  window.addEventListener("resize", closeAllActionDropdowns);

  function createActionDropdown(label = "Actions", items = []) {
    const cleanItems = (items || []).filter(Boolean);
    const wrap = document.createElement("div");
    wrap.className = "admin-action-dd-wrap";

    if (!cleanItems.length) {
      const none = document.createElement("span");
      none.className = "admin-subtext";
      none.textContent = "—";
      wrap.appendChild(none);
      return wrap;
    }

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "btn btn-outline btn-sm admin-action-dd-btn";
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    const labelSpan = document.createElement("span");
    labelSpan.textContent = label;
    const chev = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    chev.setAttribute("viewBox", "0 0 24 24");
    chev.setAttribute("width", "14");
    chev.setAttribute("height", "14");
    chev.setAttribute("fill", "none");
    chev.setAttribute("stroke", "currentColor");
    chev.setAttribute("stroke-width", "2.4");
    chev.setAttribute("stroke-linecap", "round");
    chev.setAttribute("stroke-linejoin", "round");
    chev.setAttribute("aria-hidden", "true");
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    poly.setAttribute("points", "6 9 12 15 18 9");
    chev.appendChild(poly);
    trigger.appendChild(labelSpan);
    trigger.appendChild(chev);

    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      const wasSame = activeFloatingTrigger === trigger;
      closeAllActionDropdowns();
      if (wasSame) return;

      const menu = document.createElement("div");
      menu.className = "admin-floating-menu";
      menu.setAttribute("role", "menu");

      cleanItems.forEach((it) => {
        if (it.divider) {
          const div = document.createElement("div");
          div.className = "admin-menu-divider";
          menu.appendChild(div);
          return;
        }
        let node;
        if (it.href) {
          node = document.createElement("a");
          node.href = it.href;
          if (it.download !== false) node.setAttribute("download", "");
        } else {
          node = document.createElement("button");
          node.type = "button";
        }
        node.className = `admin-menu-item${it.danger ? " is-danger" : ""}`;
        node.setAttribute("role", "menuitem");
        node.textContent = it.label;
        if (it.onClick) {
          node.addEventListener("click", () => {
            closeAllActionDropdowns();
            it.onClick();
          });
        } else {
          node.addEventListener("click", () => closeAllActionDropdowns());
        }
        menu.appendChild(node);
      });

      document.body.appendChild(menu);
      const rect = trigger.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const top = spaceBelow >= menuRect.height + 10 ? rect.bottom + 6 : Math.max(8, rect.top - menuRect.height - 6);
      const left = Math.min(window.innerWidth - menuRect.width - 10, Math.max(10, rect.right - menuRect.width));
      menu.style.top = `${top}px`;
      menu.style.left = `${left}px`;

      activeFloatingMenu = menu;
      activeFloatingTrigger = trigger;
      trigger.setAttribute("aria-expanded", "true");
    });

    wrap.appendChild(trigger);
    return wrap;
  }

  /* ---------- Confirmation Dialog ("Are you sure?") ---------- */
  function confirmAction(title = "Are you sure?", message = "Please confirm before continuing.") {
    const modal = el("admin-confirm-modal");
    const titleEl = el("confirm-title");
    const msgEl = el("confirm-message");
    const cancelBtn = el("confirm-cancel-btn");
    const okBtn = el("confirm-ok-btn");
    if (!modal) return Promise.resolve(true);

    titleEl.textContent = title;
    msgEl.textContent = message;
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");

    return new Promise((resolve) => {
      function finish(result) {
        modal.classList.remove("open");
        modal.setAttribute("aria-hidden", "true");
        cancelBtn.removeEventListener("click", onCancel);
        okBtn.removeEventListener("click", onOk);
        modal.removeEventListener("click", onBackdrop);
        resolve(result);
      }
      function onCancel() { finish(false); }
      function onOk() { finish(true); }
      function onBackdrop(e) {
        if (e.target === modal) finish(false);
      }
      cancelBtn.addEventListener("click", onCancel);
      okBtn.addEventListener("click", onOk);
      modal.addEventListener("click", onBackdrop);
    });
  }

  /* ---------- Login & App View Switching ---------- */
  function showLoginView() {
    state.admin = null;
    state.csrfToken = "";
    el("admin-app").hidden = true;
    el("admin-login-view").hidden = false;
  }

  function showAdminApp(admin, csrfToken) {
    state.admin = admin;
    state.csrfToken = csrfToken || "";
    el("admin-login-view").hidden = true;
    el("admin-app").hidden = false;

    const initials = (admin.full_name || "AD")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0].toUpperCase())
      .join("");
    el("admin-user-avatar").textContent = initials || "AD";
    el("admin-user-name").textContent = admin.full_name || "Admin";
    el("admin-user-email").textContent = admin.email || "";
    el("admin-user-role").textContent = admin.role === "owner" ? "Owner" : "Staff";

    const isOwner = admin.role === "owner";
    document.querySelectorAll("[data-owner-only='1']").forEach((node) => {
      node.hidden = !isOwner;
    });

    renderShortcuts();
    switchPage("dashboard");

    // Idle prefetch for common tabs after Dashboard paints
    const idlePrefetch = () => {
      if (!state.admin) return;
      apiRequest("/api/admin/products").then((d) => { if (d?.products) state.products = d.products; }).catch(() => {});
      apiRequest("/api/admin/website").then((d) => { if (d?.content) state.siteContent = d.content; }).catch(() => {});
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(idlePrefetch, { timeout: 1200 });
    else setTimeout(idlePrefetch, 350);
  }

  /* ---------- Responsive Mobile Sidebar Drawer ---------- */
  function setMobileMenu(open) {
    const sidebar = el("admin-sidebar");
    const backdrop = el("admin-sidebar-backdrop");
    const menuBtn = el("admin-menu-btn");
    if (!sidebar || !backdrop || !menuBtn) return;
    sidebar.classList.toggle("open", open);
    backdrop.hidden = !open;
    menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  /* ---------- SVG Bar Charts (Zero External Libraries) ---------- */
  function renderBarChartSvg(containerId, items, formatter) {
    const box = el(containerId);
    if (!box) return;
    box.replaceChildren();

    if (!items || !items.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = "No chart data yet.";
      box.appendChild(empty);
      return;
    }

    const ns = "http://www.w3.org/2000/svg";
    const width = 560;
    const height = 220;
    const padLeft = 18;
    const padRight = 18;
    const padTop = 28;
    const padBottom = 34;
    const innerW = width - padLeft - padRight;
    const innerH = height - padTop - padBottom;
    const maxVal = Math.max(1, ...items.map((d) => Number(d.value) || 0));

    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("class", "admin-chart-svg");

    // Subtle horizontal guide lines
    [0, 0.5, 1].forEach((ratio) => {
      const y = padTop + innerH * (1 - ratio);
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", String(padLeft));
      line.setAttribute("x2", String(width - padRight));
      line.setAttribute("y1", y.toFixed(1));
      line.setAttribute("y2", y.toFixed(1));
      line.setAttribute("stroke", ratio === 0 ? "#d4d4d8" : "#e4e4e7");
      line.setAttribute("stroke-width", "1");
      svg.appendChild(line);
    });

    const slotW = innerW / items.length;
    const barW = Math.min(48, slotW * 0.54);

    items.forEach((item, idx) => {
      const val = Number(item.value) || 0;
      const barH = Math.max(val > 0 ? 6 : 2, (val / maxVal) * innerH);
      const x = padLeft + idx * slotW + (slotW - barW) / 2;
      const y = padTop + innerH - barH;

      const rect = document.createElementNS(ns, "rect");
      rect.setAttribute("x", x.toFixed(1));
      rect.setAttribute("y", y.toFixed(1));
      rect.setAttribute("width", barW.toFixed(1));
      rect.setAttribute("height", barH.toFixed(1));
      rect.setAttribute("rx", "6");
      rect.setAttribute("fill", idx === items.length - 1 ? "#ba181b" : "#161a1d");
      svg.appendChild(rect);

      const valText = document.createElementNS(ns, "text");
      valText.setAttribute("x", (x + barW / 2).toFixed(1));
      valText.setAttribute("y", Math.max(14, y - 6).toFixed(1));
      valText.setAttribute("text-anchor", "middle");
      valText.setAttribute("font-size", "11");
      valText.setAttribute("font-weight", "700");
      valText.setAttribute("fill", "#0b090a");
      valText.textContent = formatter(val);
      svg.appendChild(valText);

      const lblText = document.createElementNS(ns, "text");
      lblText.setAttribute("x", (x + barW / 2).toFixed(1));
      lblText.setAttribute("y", String(height - 10));
      lblText.setAttribute("text-anchor", "middle");
      lblText.setAttribute("font-size", "12");
      lblText.setAttribute("font-weight", "600");
      lblText.setAttribute("fill", "#575253");
      lblText.textContent = item.label || "";
      svg.appendChild(lblText);
    });

    box.appendChild(svg);
  }

  /* ---------- Render Dashboard Data ---------- */
  function renderShortcuts() {
    const grid = el("dashboard-shortcuts");
    if (!grid) return;
    grid.replaceChildren();
    const isOwner = state.admin && state.admin.role === "owner";

    SHORTCUTS.forEach((sc) => {
      if (sc.ownerOnly && !isOwner) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "admin-shortcut-btn";

      const top = document.createElement("div");
      top.className = "admin-shortcut-top";

      const navIcon = document.querySelector(`.admin-nav-btn[data-page="${sc.page}"] .admin-nav-icon`);
      if (navIcon) {
        const iconBox = document.createElement("span");
        iconBox.className = "admin-shortcut-icon";
        iconBox.setAttribute("aria-hidden", "true");
        const clone = navIcon.cloneNode(true);
        clone.setAttribute("class", "");
        clone.setAttribute("width", "15");
        clone.setAttribute("height", "15");
        iconBox.appendChild(clone);
        top.appendChild(iconBox);
      }

      const strong = document.createElement("strong");
      strong.textContent = sc.title;
      top.appendChild(strong);

      const span = document.createElement("span");
      span.textContent = sc.desc;
      btn.append(top, span);
      btn.addEventListener("click", () => switchPage(sc.page));
      grid.appendChild(btn);
    });
  }

  function renderSimpleTable(containerId, headers, rows, emptyText) {
    const wrap = el(containerId);
    if (!wrap) return;
    wrap.replaceChildren();

    if (!rows || !rows.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = emptyText;
      wrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const trHead = document.createElement("tr");
    headers.forEach((h) => {
      const th = document.createElement("th");
      th.textContent = h;
      trHead.appendChild(th);
    });
    thead.appendChild(trHead);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    rows.forEach((cells) => {
      const tr = document.createElement("tr");
      cells.forEach((cellVal) => {
        const td = document.createElement("td");
        td.textContent = String(cellVal ?? "");
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  async function loadDashboard() {
    if (!state.dashboardLoaded) setStatusBanner("Loading dashboard numbers...");
    try {
      const data = await apiRequest("/api/admin/dashboard");
      state.dashboardLoaded = true;
      setStatusBanner("");

      const c = data.cards || {};
      el("kpi-total-members").textContent = String(c.total_members ?? 0);
      el("kpi-active-memberships").textContent = String(c.active_memberships ?? 0);
      el("kpi-expiring-7d").textContent = String(c.expiring_in_7_days ?? 0);
      el("kpi-demo-users").textContent = String(c.demo_users ?? 0);
      el("kpi-orders-today").textContent = String(c.orders_today ?? 0);
      el("kpi-revenue-month").textContent = formatMoney(c.revenue_this_month ?? 0);
      renderDashboardAlerts(data.alerts || {});

      renderBarChartSvg(
        "chart-revenue",
        data.charts?.revenue_per_month || [],
        (v) => (v >= 1000 ? `₹${(v / 1000).toFixed(1)}k` : `₹${Math.round(v)}`)
      );
      renderBarChartSvg(
        "chart-members",
        data.charts?.new_members_per_month || [],
        (v) => String(Math.round(v))
      );

      const orderRows = (data.recent_orders || []).map((o) => [
        o.order_code,
        o.customer_name,
        formatMoney(o.total),
        o.status,
        (o.created_at || "").slice(0, 10),
      ]);
      renderSimpleTable(
        "dashboard-recent-orders",
        ["Order", "Customer", "Total", "Status", "Date"],
        orderRows,
        "No orders yet"
      );

      const activityRows = (data.recent_activity || []).map((a) => [
        a.action,
        a.admin_email,
        a.details || "—",
        (a.created_at || "").slice(0, 16).replace("T", " "),
      ]);
      renderSimpleTable(
        "dashboard-recent-activity",
        ["Action", "Admin", "Details", "Time"],
        activityRows,
        "No admin activity yet"
      );
    } catch (err) {
      setStatusBanner(err.message || "Could not load dashboard.", true);
    }
  }

  /* ---------- Shop Manager (Phase 2) ---------- */
  async function loadProducts() {
    if (state.products.length) renderProductsTable();
    else setStatusBanner("Loading shop products...");
    const q = el("shop-search")?.value.trim() || "";
    const cat = el("shop-cat-filter")?.value || "All";
    const vis = el("shop-vis-filter")?.value || "all";
    const qs = new URLSearchParams({ q, category: cat, visible: vis }).toString();
    try {
      const data = await apiRequest(`/api/admin/products?${qs}`);
      setStatusBanner("");
      state.products = data.products || [];
      renderProductsTable();
    } catch (err) {
      setStatusBanner(err.message || "Could not load products.", true);
    }
  }

  function renderProductsTable() {
    const wrap = el("shop-table-wrap");
    if (!wrap) return;
    wrap.replaceChildren();

    if (!state.products.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = "No products match your search yet.";
      wrap.appendChild(empty);
      return;
    }

    const isOwner = state.admin?.role === "owner";
    const table = document.createElement("table");
    table.className = "admin-table";
    table.innerHTML = `
      <thead>
        <tr>
          <th>Product</th>
          <th>Category</th>
          <th>Weight</th>
          <th>Price</th>
          <th>Stock</th>
          <th>Popularity</th>
          <th>Visibility</th>
          <th>Actions</th>
        </tr>
      </thead>
    `;
    const tbody = document.createElement("tbody");

    state.products.forEach((p) => {
      const tr = document.createElement("tr");

      // Product cell (thumbnail + name)
      const tdName = document.createElement("td");
      const nameBox = document.createElement("div");
      nameBox.style.cssText = "display:flex; align-items:center; gap:0.65rem;";
      if (p.image) {
        const img = document.createElement("img");
        img.src = p.image;
        img.alt = p.name;
        img.className = "admin-thumb";
        nameBox.appendChild(img);
      }
      const txtWrap = document.createElement("div");
      const strong = document.createElement("strong");
      strong.textContent = p.name;
      txtWrap.appendChild(strong);
      if (p.badge) {
        const small = document.createElement("small");
        small.style.cssText = "display:block; color:#6c757d; font-size:0.75rem;";
        small.textContent = p.badge;
        txtWrap.appendChild(small);
      }
      nameBox.appendChild(txtWrap);
      tdName.appendChild(nameBox);

      const tdCat = document.createElement("td");
      tdCat.textContent = p.category;

      const tdWeight = document.createElement("td");
      tdWeight.textContent = `${p.weight_grams || 0} g`;

      const tdPrice = document.createElement("td");
      tdPrice.textContent = formatMoney(p.price);

      const tdStock = document.createElement("td");
      tdStock.textContent = String(p.stock ?? 0);

      const tdPop = document.createElement("td");
      tdPop.textContent = `${p.popularity ?? 0}/100`;

      // Toggle visibility
      const tdVis = document.createElement("td");
      const visBtn = document.createElement("button");
      visBtn.type = "button";
      visBtn.className = `admin-pill-badge ${p.is_visible ? "status-visible" : "status-hidden"}`;
      visBtn.style.cursor = "pointer";
      visBtn.textContent = p.is_visible ? "Visible" : "Hidden";
      visBtn.addEventListener("click", () => toggleProductVisibility(p));
      tdVis.appendChild(visBtn);

      // Actions dropdown
      const tdAct = document.createElement("td");
      const actionItems = [
        { label: "Edit Product", onClick: () => openProductModal(p) },
      ];
      if (isOwner) {
        actionItems.push({ divider: true });
        actionItems.push({ label: "Delete Product", danger: true, onClick: () => deleteProduct(p) });
      }
      tdAct.appendChild(createActionDropdown("Actions", actionItems));

      tr.append(tdName, tdCat, tdWeight, tdPrice, tdStock, tdPop, tdVis, tdAct);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function openProductModal(prod = null) {
    const modal = el("product-modal");
    const errEl = el("product-form-error");
    errEl.classList.remove("show");
    errEl.textContent = "";

    el("product-modal-title").textContent = prod ? "Edit Product" : "Add Product";
    el("prod-id").value = prod ? prod.id : "";
    el("prod-name").value = prod ? prod.name : "";
    el("prod-category").value = prod ? prod.category : "Protein & Supplements";
    el("prod-price").value = prod ? prod.price : "";
    el("prod-weight").value = prod ? prod.weight_grams : 500;
    el("prod-stock").value = prod ? prod.stock : 25;
    el("prod-popularity").value = prod ? prod.popularity : 60;
    el("prod-badge").value = prod ? prod.badge : "";
    el("prod-image").value = prod ? prod.image : "";
    el("prod-variants").value = prod ? (prod.variants || []).join(", ") : "Standard";
    el("prod-description").value = prod ? prod.description : "";
    el("prod-visible").checked = prod ? Boolean(prod.is_visible) : true;

    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeProductModal() {
    const modal = el("product-modal");
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
  }

  async function toggleProductVisibility(prod) {
    try {
      const res = await apiRequest(`/api/admin/products/${encodeURIComponent(prod.id)}`, {
        method: "PUT",
        body: JSON.stringify({ is_visible: !prod.is_visible }),
      });
      broadcastLiveSync("products_updated", null, res.live_version || null);
      showToast(prod.is_visible ? "Product hidden from Shop." : "Product is now visible in Shop.", "success");
      loadProducts();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function deleteProduct(prod) {
    const ok = await confirmAction(
      "Are you sure?",
      `Delete "${prod.name}" from your shop? This cannot be undone.`
    );
    if (!ok) return;
    try {
      const res = await apiRequest(`/api/admin/products/${encodeURIComponent(prod.id)}`, { method: "DELETE" });
      broadcastLiveSync("products_updated", null, res.live_version || null);
      showToast(`Deleted ${prod.name}.`, "info");
      loadProducts();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  /* ---------- Orders and Bills (Phase 2) ---------- */
  async function loadOrders() {
    if (state.orders.length) renderOrdersTable();
    else setStatusBanner("Loading orders and bills...");
    const q = el("orders-search")?.value.trim() || "";
    const status = el("orders-status-filter")?.value || "All";
    const dateVal = el("orders-date-filter")?.value || "";
    const cust = el("orders-customer-filter")?.value.trim() || "";
    const qs = new URLSearchParams({ q, status, date: dateVal, customer: cust }).toString();
    try {
      const data = await apiRequest(`/api/admin/orders?${qs}`);
      setStatusBanner("");
      state.orders = data.orders || [];
      renderOrdersTable();
    } catch (err) {
      setStatusBanner(err.message || "Could not load orders.", true);
    }
  }

  function renderOrdersTable() {
    const wrap = el("orders-table-wrap");
    if (!wrap) return;
    wrap.replaceChildren();

    if (!state.orders.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = "No orders yet";
      wrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";
    table.innerHTML = `
      <thead>
        <tr>
          <th>Invoice #</th>
          <th>Order ID</th>
          <th>Date</th>
          <th>Customer</th>
          <th>Items</th>
          <th>Payment</th>
          <th>Total</th>
          <th>Status</th>
          <th>Bills</th>
        </tr>
      </thead>
    `;
    const tbody = document.createElement("tbody");
    const frag = document.createDocumentFragment();

    state.orders.forEach((o) => {
      const tr = document.createElement("tr");

      const tdInv = document.createElement("td");
      const invStrong = document.createElement("strong");
      invStrong.textContent = o.invoice_number || "—";
      tdInv.appendChild(invStrong);

      const tdCode = document.createElement("td");
      tdCode.textContent = o.order_code;

      const tdDate = document.createElement("td");
      tdDate.textContent = (o.created_at || "").slice(0, 10);

      const tdCust = document.createElement("td");
      const custName = document.createElement("strong");
      custName.textContent = o.customer_name;
      const custMail = document.createElement("small");
      custMail.style.cssText = "display:block; color:#6c757d;";
      custMail.textContent = o.customer_email;
      tdCust.append(custName, custMail);

      const tdItems = document.createElement("td");
      const summary = (o.items || []).map((i) => `${i.name} × ${i.qty}`).join(", ");
      tdItems.textContent = summary.length > 42 ? summary.slice(0, 40) + "…" : summary || "—";

      const tdPay = document.createElement("td");
      const paySpan = document.createElement("span");
      paySpan.className = `admin-pill-badge status-${String(o.payment_status || "Paid").toLowerCase()}`;
      paySpan.textContent = `${o.payment_method.toUpperCase()} • ${o.payment_status || "Paid"}`;
      tdPay.appendChild(paySpan);

      const tdTotal = document.createElement("td");
      const totStrong = document.createElement("strong");
      totStrong.textContent = formatMoney(o.total);
      tdTotal.appendChild(totStrong);

      const tdStatus = document.createElement("td");
      const sel = document.createElement("select");
      sel.className = "input admin-status-select";
      const curSt = normalizeOrderStatus(o.status_display || o.status);
      ["Order Placed", "Packed", "Dispatched", "Delivered", "Cancelled"].forEach((st) => {
        const opt = document.createElement("option");
        opt.value = st;
        opt.textContent = st;
        if (curSt === st) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener("change", () => updateOrderStatus(o.order_code, sel.value, o.payment_status || "Paid"));
      tdStatus.appendChild(sel);
      if (curSt === "Cancelled" && (o.cancelled_from_stage || o.cancel_reason)) {
        const cNote = document.createElement("small");
        cNote.style.cssText = "display:block; color:#b91c1c; font-size:0.74rem; margin-top:0.25rem; white-space:normal; max-width:170px;";
        cNote.textContent = `${o.cancelled_from_stage ? `From ${o.cancelled_from_stage}` : "Cancelled"}${o.cancel_reason ? `: ${o.cancel_reason}` : ""}`;
        tdStatus.appendChild(cNote);
      }

      const tdBills = document.createElement("td");
      tdBills.appendChild(
        createActionDropdown("Actions", [
          { label: "View / Print Bill", onClick: () => openBillModal(o.order_code) },
          { label: "Download PDF Bill", href: `/api/admin/orders/${encodeURIComponent(o.order_code)}/bill.pdf` },
        ])
      );
      tr.append(tdInv, tdCode, tdDate, tdCust, tdItems, tdPay, tdTotal, tdStatus, tdBills);
      frag.appendChild(tr);
    });

    tbody.appendChild(frag);
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  async function updateOrderStatus(orderCode, status, paymentStatus) {
    if (status === "Cancelled") {
      const ok = await confirmAction(
        "Are you sure?",
        `Mark order ${orderCode} as Cancelled?`
      );
      if (!ok) {
        loadOrders();
        return;
      }
    }
    try {
      await apiRequest(`/api/admin/orders/${encodeURIComponent(orderCode)}`, {
        method: "PUT",
        body: JSON.stringify({ status, payment_status: paymentStatus }),
      });
      showToast(`Order ${orderCode} updated to ${status}.`, "success");
      if (state.activePage === "orders") loadOrders();
      else if (state.activePage === "favorites") loadUserOrdersFavorites(state.activeFavUserId);
      else if (state.activePage === "dashboard") loadDashboard();
    } catch (err) {
      showToast(err.message, "error");
      if (state.activePage === "orders") loadOrders();
    }
  }

  async function openBillModal(orderCode) {
    try {
      const data = await apiRequest(`/api/admin/orders/${encodeURIComponent(orderCode)}/bill`);
      const bill = data.bill;
      const biz = data.business || {};
      state.activeBillCode = bill.order_code;

      el("bill-biz-name").textContent = biz.name || "AKAI LIFT";
      el("bill-biz-meta").textContent = `${biz.address || ""} • GST: ${biz.gst_number || "—"}`;
      el("bill-inv-no").textContent = bill.invoice_number || "—";
      el("bill-ord-code").textContent = `Order: ${bill.order_code}`;

      el("bill-cust-name").textContent = bill.customer_name || "—";
      el("bill-cust-email").textContent = bill.customer_email || "";
      el("bill-cust-phone").textContent = bill.customer_phone || "No phone listed";
      el("bill-cust-addr").textContent = bill.shipping_address || "";

      el("bill-date-row").textContent = `Date: ${(bill.created_at || "").slice(0, 10)}`;
      el("bill-status-row").textContent = `Status: ${bill.status || "Pending"}`;
      el("bill-pay-row").textContent = `Payment: ${bill.payment_summary || ""} (${bill.payment_status || "Paid"})`;

      const tbody = el("bill-items-body");
      tbody.replaceChildren();
      (bill.items || []).forEach((it) => {
        const tr = document.createElement("tr");
        [
          it.name,
          it.variant || "Standard",
          formatMoney(it.price),
          String(it.qty || 1),
          formatMoney(it.line_total),
        ].forEach((val) => {
          const td = document.createElement("td");
          td.textContent = val;
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });

      const totalsBox = el("bill-totals-box");
      totalsBox.replaceChildren();
      const rows = [["Subtotal", formatMoney(bill.subtotal)]];
      if (Number(bill.bundle_discount) > 0) rows.push(["Combo Bundle (-10%)", `-${formatMoney(bill.bundle_discount)}`]);
      if (Number(bill.coupon_discount) > 0) {
        rows.push([`Coupon (${bill.coupon_code || "Promo"})`, `-${formatMoney(bill.coupon_discount)}`]);
      } else if (Number(bill.discount) > 0 && !Number(bill.bundle_discount)) {
        rows.push(["Discount", `-${formatMoney(bill.discount)}`]);
      }
      const taxR = Number(bill.tax_rate || 18);
      const halfR = (taxR / 2).toFixed(1).replace(/\.0$/, "");
      const taxAmt = Number(bill.tax_amount || 0);
      const cgst = Number(bill.cgst_amount || taxAmt / 2);
      const sgst = Number(bill.sgst_amount || taxAmt - cgst);
      rows.push([`CGST (${halfR}%)`, formatMoney(cgst)]);
      rows.push([`SGST (${halfR}%)`, formatMoney(sgst)]);
      rows.push(["Shipping", Number(bill.shipping) === 0 ? "FREE" : formatMoney(bill.shipping)]);
      rows.forEach(([k, v]) => {
        const row = document.createElement("div");
        const s = document.createElement("span");
        s.textContent = k;
        const b = document.createElement("strong");
        b.textContent = v;
        row.append(s, b);
        totalsBox.appendChild(row);
      });
      const grand = document.createElement("div");
      grand.className = "bill-grand-total";
      const gs = document.createElement("span");
      gs.textContent = "Grand Total";
      const gb = document.createElement("strong");
      gb.textContent = formatMoney(bill.total);
      grand.append(gs, gb);
      totalsBox.appendChild(grand);

      el("bill-status-select").value = normalizeOrderStatus(bill.status_display || bill.status);
      el("bill-pay-select").value = bill.payment_status || "Paid";
      el("bill-pdf-link").href = `/api/admin/orders/${encodeURIComponent(bill.order_code)}/bill.pdf`;

      const modal = el("bill-modal");
      modal.classList.add("open");
      modal.setAttribute("aria-hidden", "false");
    } catch (err) {
      showToast(err.message || "Could not open bill.", "error");
    }
  }

  function closeBillModal() {
    const modal = el("bill-modal");
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
    document.body.classList.remove("admin-printing");
  }

  /* ---------- Membership Records (Phase 3) ---------- */
  function defaultPlanAmount(planId, cycle) {
    const fallback = {
      essential: { monthly: 1499, annual: 1199 },
      performance: { monthly: 2999, annual: 2399 },
      elite: { monthly: 4999, annual: 3999 },
    };
    const p = state.plans[planId] || fallback[planId] || fallback.performance;
    return cycle === "annual" ? Number(p.annual_price || p.annual || 2399) * 12 : Number(p.monthly_price || p.monthly || 2999);
  }

  function todayIsoLocal() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  async function loadMemberships() {
    const wrap = el("memberships-table-wrap");
    if (!wrap) return;
    if (state.memberships.length) renderMembershipsTable(state.memberships);
    else wrap.textContent = "Loading membership records...";
    setStatusBanner("");
    try {
      const q = encodeURIComponent(el("mem-search")?.value.trim() || "");
      const status = encodeURIComponent(el("mem-status-filter")?.value || "all");
      const data = await apiRequest(`/api/admin/memberships?q=${q}&status=${status}`);
      state.memberships = data.memberships || [];
      if (data.plans) state.plans = data.plans;
      renderMembershipsTable(state.memberships);
    } catch (err) {
      wrap.textContent = "";
      setStatusBanner(err.message || "Could not load memberships.", "error");
    }
  }

  function renderMembershipsTable(items) {
    const wrap = el("memberships-table-wrap");
    wrap.textContent = "";
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty-text";
      empty.textContent = "No memberships match this filter yet.";
      wrap.appendChild(empty);
      return;
    }

    const isOwner = state.admin?.role === "owner";
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Name", "Phone", "Email", "Plan", "Start Date", "End Date", "Paid", "Days Left", "Actions"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    items.forEach((rec) => {
      const tr = document.createElement("tr");

      const tdName = document.createElement("td");
      const strong = document.createElement("strong");
      strong.textContent = rec.customer_name || "Member";
      tdName.appendChild(strong);

      const tdPhone = document.createElement("td");
      tdPhone.textContent = rec.phone || "-";

      const tdEmail = document.createElement("td");
      tdEmail.textContent = rec.email || "-";

      const tdPlan = document.createElement("td");
      const pName = document.createElement("span");
      pName.textContent = rec.plan_name || rec.plan_id;
      const pCycle = document.createElement("span");
      pCycle.className = "admin-subtext";
      pCycle.textContent = rec.billing_cycle === "annual" ? "Annual" : "Monthly";
      tdPlan.append(pName, pCycle);

      const tdStart = document.createElement("td");
      tdStart.textContent = (rec.start_date || "").slice(0, 10) || "-";

      const tdEnd = document.createElement("td");
      tdEnd.textContent = (rec.end_date || "").slice(0, 10) || "-";

      const tdPaid = document.createElement("td");
      tdPaid.textContent = formatMoney(rec.amount_paid || 0);

      const tdStatus = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `admin-pill-badge badge-${rec.color_label || "grey"}`;
      if (rec.status === "paused" || rec.status === "cancelled") {
        badge.textContent = rec.display_status;
      } else if (rec.days_remaining > 0) {
        badge.textContent = `${rec.days_remaining}d left (${rec.display_status})`;
      } else if (rec.days_remaining === 0 && rec.filter_bucket !== "expired") {
        badge.textContent = "Ends today";
      } else {
        badge.textContent = `Expired (${Math.abs(rec.days_remaining)}d ago)`;
      }
      tdStatus.appendChild(badge);

      const tdAct = document.createElement("td");
      const isPaused = rec.status === "paused";
      const memActions = [
        { label: "Edit Plan & Details", onClick: () => openEditMembershipModal(rec) },
        { label: "Extend Days", onClick: () => openExtendRenewModal(rec, "extend") },
        { label: "Renew Plan", onClick: () => openExtendRenewModal(rec, "renew") },
        {
          label: isPaused ? "Resume Membership" : "Pause Membership",
          onClick: async () => {
            const ok = await confirmAction(
              "Are you sure?",
              isPaused
                ? `Resume membership for ${rec.customer_name}?`
                : `Pause membership for ${rec.customer_name}?`
            );
            if (!ok) return;
            await runMembershipAction(rec.id, { action: isPaused ? "resume" : "pause" }, isPaused ? "Membership resumed." : "Membership paused.");
          },
        },
      ];

      if (rec.status !== "cancelled") {
        memActions.push({
          label: "Cancel Membership",
          danger: true,
          onClick: async () => {
            const ok = await confirmAction(
              "Are you sure?",
              `Cancel ${rec.customer_name}'s membership? This marks it as cancelled.`
            );
            if (!ok) return;
            await runMembershipAction(rec.id, { action: "cancel" }, "Membership cancelled.");
          },
        });
      }

      if (isOwner) {
        memActions.push({ divider: true });
        memActions.push({
          label: "Delete Record",
          danger: true,
          onClick: async () => {
            const ok = await confirmAction(
              "Are you sure?",
              `Permanently delete membership record for ${rec.customer_name}? This cannot be undone.`
            );
            if (!ok) return;
            try {
              await apiRequest(`/api/admin/memberships/${encodeURIComponent(rec.id)}`, { method: "DELETE" });
              showToast("Membership record deleted.", "success");
              loadMemberships();
            } catch (err) {
              showToast(err.message || "Could not delete record.", "error");
            }
          },
        });
      }

      tdAct.appendChild(createActionDropdown("Actions", memActions));
      tr.append(tdName, tdPhone, tdEmail, tdPlan, tdStart, tdEnd, tdPaid, tdStatus, tdAct);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  async function runMembershipAction(memId, payload, successMsg) {
    try {
      await apiRequest(`/api/admin/memberships/${encodeURIComponent(memId)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      showToast(successMsg, "success");
      loadMemberships();
    } catch (err) {
      showToast(err.message || "Could not update membership.", "error");
    }
  }

  function openAddMembershipModal() {
    const errEl = el("membership-form-error");
    errEl.classList.remove("show");
    errEl.textContent = "";
    el("membership-form").reset();
    el("mem-id").value = "";
    el("membership-modal-title").textContent = "Add Membership";
    el("membership-modal-desc").textContent = "Record a new paid gym membership or walk-in sign-up.";
    el("mem-status-field").hidden = true;
    el("mem-status").value = "active";
    el("mem-plan").value = "performance";
    el("mem-cycle").value = "monthly";
    el("mem-amount").value = defaultPlanAmount("performance", "monthly");
    el("mem-start").value = todayIsoLocal();
    el("mem-end").value = "";
    const modal = el("membership-modal");
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function openEditMembershipModal(rec) {
    const errEl = el("membership-form-error");
    errEl.classList.remove("show");
    errEl.textContent = "";
    el("membership-form").reset();
    el("mem-id").value = String(rec.id || "");
    el("membership-modal-title").textContent = `Edit Membership: ${rec.customer_name || "Member"}`;
    el("membership-modal-desc").textContent = "Change plan, billing cycle, dates, contact info, or membership status.";
    el("mem-name").value = rec.customer_name || "";
    el("mem-email").value = rec.email || "";
    el("mem-phone").value = rec.phone || "";
    el("mem-plan").value = rec.plan_id || "performance";
    el("mem-cycle").value = rec.billing_cycle === "annual" ? "annual" : "monthly";
    el("mem-amount").value = Number(rec.amount_paid ?? defaultPlanAmount(el("mem-plan").value, el("mem-cycle").value));
    el("mem-start").value = (rec.start_date || "").slice(0, 10) || todayIsoLocal();
    el("mem-end").value = (rec.end_date || "").slice(0, 10) || "";
    el("mem-status").value = ["active", "paused", "cancelled"].includes(rec.status) ? rec.status : "active";
    el("mem-status-field").hidden = false;
    const modal = el("membership-modal");
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeAddMembershipModal() {
    const modal = el("membership-modal");
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
  }

  function openExtendRenewModal(rec, mode) {
    const errEl = el("extend-form-error");
    errEl.classList.remove("show");
    errEl.textContent = "";
    el("extend-mem-id").value = rec.id;
    el("extend-mode").value = mode;
    const isRenew = mode === "renew";
    el("extend-modal-title").textContent = isRenew ? `Renew: ${rec.customer_name}` : `Extend: ${rec.customer_name}`;
    el("extend-modal-desc").textContent = isRenew
      ? "Pick the renewal plan, cycle, and payment amount."
      : `Add extra days onto ${(rec.end_date || "").slice(0, 10) || "today"}.`;
    el("extend-days-field").hidden = isRenew;
    el("renew-fields").hidden = !isRenew;
    if (isRenew) {
      el("renew-plan").value = rec.plan_id || "performance";
      el("renew-cycle").value = rec.billing_cycle || "monthly";
      el("renew-amount").value = defaultPlanAmount(el("renew-plan").value, el("renew-cycle").value);
    } else {
      el("extend-days").value = 30;
    }
    const modal = el("extend-modal");
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeExtendRenewModal() {
    const modal = el("extend-modal");
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
  }

  /* ---------- Demo / Trial Users (Phase 3) ---------- */
  async function loadDemoUsers() {
    const wrap = el("demo-users-table-wrap");
    if (!wrap) return;
    if (state.demoUsers.length) renderDemoUsersTable(state.demoUsers);
    else wrap.textContent = "Loading demo visitors...";
    setStatusBanner("");
    try {
      const q = encodeURIComponent(el("demo-search")?.value.trim() || "");
      const status = encodeURIComponent(el("demo-status-filter")?.value || "all");
      const data = await apiRequest(`/api/admin/demo-users?q=${q}&status=${status}`);
      state.demoUsers = data.demo_users || [];
      if (data.plans) state.plans = data.plans;
      renderDemoUsersTable(state.demoUsers);
    } catch (err) {
      wrap.textContent = "";
      setStatusBanner(err.message || "Could not load demo users.", "error");
    }
  }

  function renderDemoUsersTable(items) {
    const wrap = el("demo-users-table-wrap");
    wrap.textContent = "";
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty-text";
      empty.textContent = "No demo or trial visitors found.";
      wrap.appendChild(empty);
      return;
    }

    const isOwner = state.admin?.role === "owner";
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Name", "Contact", "Start Date", "End Date", "Days Left", "Status", "Actions"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    items.forEach((rec) => {
      const tr = document.createElement("tr");

      const tdName = document.createElement("td");
      const strong = document.createElement("strong");
      strong.textContent = rec.name || "Visitor";
      tdName.appendChild(strong);
      if (rec.notes) {
        const note = document.createElement("span");
        note.className = "admin-subtext";
        note.textContent = rec.notes;
        tdName.appendChild(note);
      }

      const tdContact = document.createElement("td");
      tdContact.textContent = rec.contact || rec.email || rec.phone || "-";

      const tdStart = document.createElement("td");
      tdStart.textContent = (rec.start_date || "").slice(0, 10) || "-";

      const tdEnd = document.createElement("td");
      tdEnd.textContent = (rec.end_date || "").slice(0, 10) || "-";

      const tdDays = document.createElement("td");
      if (rec.effective_status === "converted") {
        tdDays.textContent = "Member";
      } else {
        tdDays.textContent = rec.days_left > 0 ? `${rec.days_left}d` : "0d";
      }

      const tdStatus = document.createElement("td");
      const badge = document.createElement("span");
      const colorClass =
        rec.effective_status === "converted"
          ? "badge-green"
          : rec.effective_status === "active"
          ? "badge-orange"
          : "badge-grey";
      badge.className = `admin-pill-badge ${colorClass}`;
      badge.textContent = rec.display_status || rec.effective_status;
      tdStatus.appendChild(badge);

      const tdAct = document.createElement("td");
      const demoActions = [];

      if (rec.effective_status !== "converted") {
        demoActions.push({ label: "Convert to Member", onClick: () => openConvertDemoModal(rec) });
      }

      if (rec.effective_status === "active") {
        demoActions.push({
          label: "End Trial",
          onClick: async () => {
            const ok = await confirmAction("Are you sure?", `Mark ${rec.name}'s trial as ended?`);
            if (!ok) return;
            try {
              await apiRequest(`/api/admin/demo-users/${encodeURIComponent(rec.id)}`, {
                method: "PUT",
                body: JSON.stringify({ status: "ended" }),
              });
              showToast("Demo user marked as ended.", "info");
              loadDemoUsers();
            } catch (err) {
              showToast(err.message || "Could not update demo user.", "error");
            }
          },
        });
      }

      if (isOwner) {
        if (demoActions.length) demoActions.push({ divider: true });
        demoActions.push({
          label: "Delete Visitor",
          danger: true,
          onClick: async () => {
            const ok = await confirmAction(
              "Are you sure?",
              `Delete demo visitor ${rec.name}? This cannot be undone.`
            );
            if (!ok) return;
            try {
              await apiRequest(`/api/admin/demo-users/${encodeURIComponent(rec.id)}`, { method: "DELETE" });
              showToast("Demo user deleted.", "success");
              loadDemoUsers();
            } catch (err) {
              showToast(err.message || "Could not delete demo user.", "error");
            }
          },
        });
      }

      if (!demoActions.length) {
        const doneTxt = document.createElement("span");
        doneTxt.className = "admin-subtext";
        doneTxt.textContent = "Converted";
        tdAct.appendChild(doneTxt);
      } else {
        tdAct.appendChild(createActionDropdown("Actions", demoActions));
      }
      tr.append(tdName, tdContact, tdStart, tdEnd, tdDays, tdStatus, tdAct);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function openAddDemoModal() {
    const errEl = el("demo-form-error");
    errEl.classList.remove("show");
    errEl.textContent = "";
    el("demo-form").reset();
    const today = todayIsoLocal();
    const endDate = new Date();
    endDate.setDate(endDate.getDate() + 3);
    const endStr = `${endDate.getFullYear()}-${String(endDate.getMonth() + 1).padStart(2, "0")}-${String(
      endDate.getDate()
    ).padStart(2, "0")}`;
    el("demo-start").value = today;
    el("demo-end").value = endStr;
    const modal = el("demo-modal");
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeAddDemoModal() {
    const modal = el("demo-modal");
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
  }

  function openConvertDemoModal(rec) {
    const errEl = el("convert-form-error");
    errEl.classList.remove("show");
    errEl.textContent = "";
    el("convert-demo-id").value = rec.id;
    el("convert-modal-desc").textContent = `Move ${rec.name} from Demo Users into active Membership Records.`;
    el("convert-email").value = rec.email || "";
    el("convert-phone").value = rec.phone || "";
    el("convert-plan").value = "performance";
    el("convert-cycle").value = "monthly";
    el("convert-amount").value = defaultPlanAmount("performance", "monthly");
    const modal = el("convert-demo-modal");
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeConvertDemoModal() {
    const modal = el("convert-demo-modal");
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
  }

  /* ---------- Members and Profiles & Streak Controls (Phase 4) ---------- */
  function buildMemberAvatar(member, sizePx = 38) {
    const av = document.createElement("div");
    av.className = "admin-user-avatar";
    av.style.width = `${sizePx}px`;
    av.style.height = `${sizePx}px`;
    av.style.overflow = "hidden";
    av.style.background = member.avatar_color || "#212529";
    if (member.avatar_url) {
      const img = document.createElement("img");
      img.src = member.avatar_url;
      img.alt = member.full_name || "Member";
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.objectFit = "cover";
      av.appendChild(img);
    } else {
      const initials = (member.full_name || "IF")
        .split(" ")
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0].toUpperCase())
        .join("");
      av.textContent = initials || "IF";
    }
    return av;
  }

  async function loadMembers() {
    const wrap = el("members-table-wrap");
    if (!wrap) return;
    if (state.members.length) renderMembersTable(state.members);
    else wrap.textContent = "Loading members...";
    setStatusBanner("");
    try {
      const q = encodeURIComponent(el("members-search")?.value.trim() || "");
      const status = encodeURIComponent(el("members-status-filter")?.value || "all");
      const data = await apiRequest(`/api/admin/members?q=${q}&status=${status}`);
      state.members = data.members || [];
      if (data.plans) state.plans = data.plans;
      renderMembersTable(state.members);
    } catch (err) {
      wrap.textContent = "";
      setStatusBanner(err.message || "Could not load members.", "error");
    }
  }

  function renderMembersTable(items) {
    const wrap = el("members-table-wrap");
    wrap.textContent = "";
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty-text";
      empty.textContent = "No members match this search.";
      wrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Member", "Contact", "Plan", "Streak", "Last Check-In", "Account", "Actions"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    items.forEach((m) => {
      const tr = document.createElement("tr");

      const tdMember = document.createElement("td");
      const cell = document.createElement("div");
      cell.className = "admin-member-cell";
      const av = buildMemberAvatar(m, 38);
      const info = document.createElement("div");
      const nm = document.createElement("strong");
      nm.textContent = m.full_name || "Member";
      const code = document.createElement("span");
      code.className = "admin-subtext";
      code.textContent = m.member_code || "";
      info.append(nm, code);
      cell.append(av, info);
      tdMember.appendChild(cell);

      const tdContact = document.createElement("td");
      const em = document.createElement("span");
      em.textContent = m.email || "-";
      const ph = document.createElement("span");
      ph.className = "admin-subtext";
      ph.textContent = m.phone || "No phone";
      tdContact.append(em, ph);

      const tdPlan = document.createElement("td");
      const pn = document.createElement("span");
      pn.textContent = m.plan_name || m.plan_id;
      const ms = document.createElement("span");
      ms.className = "admin-subtext";
      ms.textContent = m.membership_status || "";
      tdPlan.append(pn, ms);

      const tdStreak = document.createElement("td");
      const stCur = document.createElement("strong");
      stCur.textContent = `🔥 ${m.streak_current}d`;
      const stBest = document.createElement("span");
      stBest.className = "admin-subtext";
      stBest.textContent = `Best: ${m.streak_longest}d • ${m.total_checkins} total`;
      tdStreak.append(stCur, stBest);

      const tdLast = document.createElement("td");
      tdLast.textContent = m.last_checkin || "Never";

      const tdAcc = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `admin-pill-badge ${m.is_blocked ? "badge-red" : "badge-green"}`;
      badge.textContent = m.is_blocked ? "Blocked" : "Active";
      tdAcc.appendChild(badge);

      const tdAct = document.createElement("td");
      tdAct.appendChild(
        createActionDropdown("Actions", [
          { label: "Edit Profile & Streak", onClick: () => openMemberDetailModal(m.id, "profile") },
          {
            label: `Orders & Favorites (${m.orders_count || 0})`,
            onClick: () => {
              state.activeFavUserId = m.id;
              switchPage("favorites");
            },
          },
          { label: "Download Data (JSON)", href: `/api/admin/members/${encodeURIComponent(m.id)}/export.json` },
          { divider: true },
          {
            label: m.is_blocked ? "Unblock User" : "Block User",
            danger: !m.is_blocked,
            onClick: async () => {
              const ok = await confirmAction(
                "Are you sure?",
                m.is_blocked
                  ? `Unblock ${m.full_name} so they can log in again?`
                  : `Block ${m.full_name}? They will be logged out immediately and cannot sign in.`
              );
              if (!ok) return;
              try {
                await apiRequest(`/api/admin/members/${encodeURIComponent(m.id)}`, {
                  method: "PUT",
                  body: JSON.stringify({ action: m.is_blocked ? "unblock" : "block" }),
                });
                showToast(m.is_blocked ? "Member unblocked." : "Member blocked.", m.is_blocked ? "success" : "info");
                loadMembers();
              } catch (err) {
                showToast(err.message || "Could not update member.", "error");
              }
            },
          },
        ])
      );
      tr.append(tdMember, tdContact, tdPlan, tdStreak, tdLast, tdAcc, tdAct);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function setMemberModalTab(tabName) {
    document.querySelectorAll("[data-md-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.mdTab === tabName);
    });
    el("md-panel-profile").hidden = tabName !== "profile";
    el("md-panel-streak").hidden = tabName !== "streak";
  }

  async function openMemberDetailModal(userId, defaultTab = "profile") {
    const errEl = el("md-form-error");
    errEl.classList.remove("show");
    errEl.textContent = "";
    try {
      const detail = await apiRequest(`/api/admin/members/${encodeURIComponent(userId)}`);
      state.activeMemberDetail = detail;
      populateMemberDetailModal(detail);
      setMemberModalTab(defaultTab);
      const modal = el("member-detail-modal");
      modal.classList.add("open");
      modal.setAttribute("aria-hidden", "false");
    } catch (err) {
      showToast(err.message || "Could not open member details.", "error");
    }
  }

  function closeMemberDetailModal() {
    const modal = el("member-detail-modal");
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
  }

  function populateMemberDetailModal(detail) {
    const u = detail.user;
    const mem = detail.membership;
    const streak = detail.streak || { current: 0, longest: 0, total_days: 0 };
    const checkins = detail.checkins || [];

    const avWrap = el("md-avatar");
    avWrap.textContent = "";
    avWrap.style.background = u.avatar_color || "#212529";
    avWrap.style.overflow = "hidden";
    if (u.avatar_url) {
      const img = document.createElement("img");
      img.src = u.avatar_url;
      img.alt = u.full_name || "Member";
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.objectFit = "cover";
      avWrap.appendChild(img);
    } else {
      const initials = (u.full_name || "IF")
        .split(" ")
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0].toUpperCase())
        .join("");
      avWrap.textContent = initials || "IF";
    }

    el("md-modal-title").textContent = u.full_name || "Member Profile";
    el("md-subtitle").textContent = `${u.member_code} • Joined ${u.member_since || "-"} • ${(detail.workouts || []).length} workouts logged`;

    const badge = el("md-status-badge");
    badge.className = `admin-pill-badge ${u.is_blocked ? "badge-red" : "badge-green"}`;
    badge.textContent = u.is_blocked ? "Blocked" : "Active";

    const strip = el("md-membership-strip");
    strip.textContent = "";
    const leftTxt = document.createElement("span");
    leftTxt.textContent = mem
      ? `Membership: ${mem.plan_name} (${mem.billing_cycle}) • Ends ${(mem.end_date || "").slice(0, 10)} (${mem.days_remaining}d left)`
      : `Plan: ${u.plan_name} (${u.billing_cycle})`;
    const rightTxt = document.createElement("span");
    rightTxt.textContent = `Last Check-In: ${checkins[0]?.checkin_date || "Never"}`;
    strip.append(leftTxt, rightTxt);

    el("md-user-id").value = u.id;
    el("md-name").value = u.full_name || "";
    el("md-email").value = u.email || "";
    el("md-phone").value = u.phone || "";
    el("md-avatar-url").value = u.avatar_url || "";
    el("md-plan").value = u.plan_id || "performance";
    el("md-cycle").value = u.billing_cycle || "monthly";
    el("md-goal").value = u.fitness_goal || "";
    el("md-level").value = u.experience_level || "Intermediate";
    el("md-age").value = u.age || 26;
    el("md-height").value = u.height_cm || 175;
    el("md-weight").value = u.weight_kg || 75;
    el("md-target-weight").value = u.target_weight_kg || 72;
    el("md-emergency").value = u.emergency_contact || "";
    el("md-bio").value = u.bio || "";
    el("md-notes").value = u.admin_notes || "";

    const expJsonBtn = el("md-export-json-btn");
    if (expJsonBtn) {
      expJsonBtn.href = `/api/admin/members/${encodeURIComponent(u.id)}/export.json`;
    }

    const blkBtn = el("md-block-btn");
    blkBtn.textContent = u.is_blocked ? "Unblock User" : "Block User";
    blkBtn.className = `admin-menu-item${u.is_blocked ? "" : " is-danger"}`;

    // Streak Controls tab values
    el("md-streak-current").textContent = `${streak.current} day${streak.current === 1 ? "" : "s"}`;
    el("md-streak-longest").textContent = `${streak.longest} day${streak.longest === 1 ? "" : "s"}`;
    el("md-streak-total").textContent = String(streak.total_days || 0);
    el("md-streak-last").textContent = checkins[0]?.checkin_date || "None";
    const dateInp = el("md-checkin-date");
    if (dateInp) {
      dateInp.value = todayIsoLocal();
      dateInp.max = todayIsoLocal();
    }
    el("md-fix-streak-val").value = streak.current || 0;

    renderMemberStreakWeek(u.id, streak);
    renderMemberCheckinsHistory(u.id, checkins);
  }

  function renderMemberStreakWeek(userId, streak) {
    const wrap = el("md-streak-week-editor");
    if (!wrap) return;
    wrap.textContent = "";
    const days = Array.isArray(streak?.last_7_days) ? streak.last_7_days : [];
    days.forEach((d, idx) => {
      const isToday = idx === days.length - 1;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `admin-streak-day-btn${d.done ? " is-done" : ""}${isToday ? " is-today" : ""}`;
      btn.title = d.done
        ? `${d.label} (${d.date}) — Checked in (click to remove)`
        : `${d.label} (${d.date}) — Skipped (click to fill)`;

      const dot = document.createElement("span");
      dot.className = "day-dot";
      dot.textContent = d.done ? "✓" : "+";

      const lbl = document.createElement("small");
      lbl.textContent = `${d.label} ${String(d.date || "").slice(8)}`;

      btn.append(dot, lbl);
      btn.addEventListener("click", async () => {
        if (d.done) {
          const ok = await confirmAction("Are you sure?", `Remove check-in for ${d.date}?`);
          if (!ok) return;
          await runMemberStreakAction(userId, { action: "remove_date", checkin_date: d.date }, `Removed check-in for ${d.date}.`);
        } else {
          await runMemberStreakAction(userId, { action: "add_checkin", checkin_date: d.date }, `Filled skipped day (${d.date})!`);
        }
      });
      wrap.appendChild(btn);
    });
  }

  function renderMemberCheckinsHistory(userId, checkins) {
    const wrap = el("md-checkins-wrap");
    wrap.textContent = "";
    if (!checkins.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty-text";
      empty.textContent = "No check-ins recorded for this member yet.";
      wrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Check-In Date", "Logged At", "Action"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    checkins.forEach((c) => {
      const tr = document.createElement("tr");
      const tdDate = document.createElement("td");
      tdDate.textContent = c.checkin_date;
      const tdCreated = document.createElement("td");
      tdCreated.textContent = (c.created_at || "").slice(0, 19).replace("T", " ");
      const tdAct = document.createElement("td");
      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "btn btn-ghost btn-sm";
      rmBtn.textContent = "Remove";
      rmBtn.addEventListener("click", async () => {
        const ok = await confirmAction("Are you sure?", `Remove check-in for ${c.checkin_date}?`);
        if (!ok) return;
        await runMemberStreakAction(userId, { action: "remove_date", checkin_date: c.checkin_date }, "Check-in removed.");
      });
      tdAct.appendChild(rmBtn);
      tr.append(tdDate, tdCreated, tdAct);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  async function runMemberStreakAction(userId, payload, successMsg) {
    try {
      const res = await apiRequest(`/api/admin/members/${encodeURIComponent(userId)}/streak`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      showToast(successMsg, "success");
      if (state.activeMemberDetail && Number(state.activeMemberDetail.user.id) === Number(userId)) {
        state.activeMemberDetail.streak = res.streak;
        state.activeMemberDetail.checkins = res.checkins;
        populateMemberDetailModal(state.activeMemberDetail);
      }
      loadMembers();
    } catch (err) {
      showToast(err.message || "Could not update streak.", "error");
    }
  }

  /* ---------- User Orders & Favorites (Phase 4) ---------- */
  function setFavTab(tabName) {
    state.activeFavTab = tabName;
    document.querySelectorAll("[data-fav-tab]").forEach((btn) => {
      const on = btn.dataset.favTab === tabName;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    el("fav-panel-orders").hidden = tabName !== "orders";
    el("fav-panel-favorites").hidden = tabName !== "favorites";
  }

  async function loadUserOrdersFavorites(forceUserId = null) {
    const select = el("fav-user-select");
    const ordersWrap = el("fav-orders-table-wrap");
    const favsWrap = el("fav-items-table-wrap");
    if (!select) return;
    setStatusBanner("");

    try {
      const mRes = await apiRequest("/api/admin/members?status=all");
      state.members = mRes.members || [];

      select.textContent = "";
      if (!state.members.length) {
        el("fav-user-summary").textContent = "No member accounts found yet.";
        ordersWrap.textContent = "";
        favsWrap.textContent = "";
        return;
      }

      state.members.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = String(m.id);
        opt.textContent = `${m.full_name} (${m.email})`;
        select.appendChild(opt);
      });

      const chosenId = forceUserId || state.activeFavUserId || state.members[0].id;
      const validId = state.members.some((m) => Number(m.id) === Number(chosenId)) ? chosenId : state.members[0].id;
      state.activeFavUserId = Number(validId);
      select.value = String(validId);

      ordersWrap.textContent = "Loading orders...";
      favsWrap.textContent = "Loading favorites...";

      const data = await apiRequest(`/api/admin/members/${encodeURIComponent(validId)}/orders-favorites`);
      state.allProducts = data.products || [];

      const u = data.user;
      const banner = el("fav-user-summary");
      banner.textContent = "";
      const left = document.createElement("strong");
      left.textContent = `${u.full_name} (${u.member_code}) • ${u.email}`;
      const right = document.createElement("span");
      right.textContent = `${(data.orders || []).length} orders • ${(data.favorites || []).length} favorites`;
      banner.append(left, right);

      const prodSelect = el("fav-add-product-select");
      prodSelect.textContent = "";
      state.allProducts.forEach((p) => {
        const opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = `${p.name} — ${formatMoney(p.price)}`;
        prodSelect.appendChild(opt);
      });

      renderFavOrdersTable(data.orders || []);
      renderFavItemsTable(data.favorites || [], validId);
      setFavTab(state.activeFavTab || "orders");
    } catch (err) {
      ordersWrap.textContent = "";
      favsWrap.textContent = "";
      setStatusBanner(err.message || "Could not load member orders and favorites.", "error");
    }
  }

  function renderFavOrdersTable(orders) {
    const wrap = el("fav-orders-table-wrap");
    wrap.textContent = "";
    if (!orders.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty-text";
      empty.textContent = "This user has not placed any shop orders yet.";
      wrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Order / Bill", "Date", "Items", "Total", "Order Status", "Actions"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    orders.forEach((o) => {
      const tr = document.createElement("tr");

      const tdCode = document.createElement("td");
      const strong = document.createElement("strong");
      strong.textContent = o.order_code;
      const inv = document.createElement("span");
      inv.className = "admin-subtext";
      inv.textContent = o.invoice_number || "";
      tdCode.append(strong, inv);

      const tdDate = document.createElement("td");
      tdDate.textContent = (o.created_at || "").slice(0, 10) || "-";

      const tdItems = document.createElement("td");
      tdItems.textContent = (o.items || []).map((i) => `${i.name} × ${i.qty}`).join(", ");

      const tdTotal = document.createElement("td");
      tdTotal.textContent = formatMoney(o.total || 0);

      const tdStatus = document.createElement("td");
      const sel = document.createElement("select");
      sel.className = "input";
      sel.style.minWidth = "130px";
      const curSt = normalizeOrderStatus(o.status_display || o.status);
      ["Order Placed", "Packed", "Dispatched", "Delivered", "Cancelled"].forEach((st) => {
        const opt = document.createElement("option");
        opt.value = st;
        opt.textContent = st;
        if (curSt === st) opt.selected = true;
        sel.appendChild(opt);
      });
      tdStatus.appendChild(sel);

      const tdAct = document.createElement("td");
      tdAct.appendChild(
        createActionDropdown("Actions", [
          {
            label: "Save Status",
            onClick: async () => {
              await updateOrderStatus(o.order_code, sel.value, o.payment_status || "Paid");
              loadUserOrdersFavorites(state.activeFavUserId);
            },
          },
          { label: "View / Print Bill", onClick: () => openBillModal(o.order_code) },
          { label: "Download PDF Bill", href: `/api/admin/orders/${encodeURIComponent(o.order_code)}/bill.pdf` },
        ])
      );
      tr.append(tdCode, tdDate, tdItems, tdTotal, tdStatus, tdAct);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function renderFavItemsTable(favorites, userId) {
    const wrap = el("fav-items-table-wrap");
    wrap.textContent = "";
    if (!favorites.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty-text";
      empty.textContent = "No favorite items saved for this user yet.";
      wrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Product", "Category", "Price", "Stock", "Actions"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    favorites.forEach((f) => {
      const tr = document.createElement("tr");

      const tdProd = document.createElement("td");
      const row = document.createElement("div");
      row.className = "admin-member-cell";
      if (f.image) {
        const img = document.createElement("img");
        img.src = f.image;
        img.alt = f.name || "";
        img.className = "admin-thumb";
        row.appendChild(img);
      }
      const nm = document.createElement("strong");
      nm.textContent = f.name || f.product_id;
      row.appendChild(nm);
      tdProd.appendChild(row);

      const tdCat = document.createElement("td");
      tdCat.textContent = f.category || "Shop";

      const tdPrice = document.createElement("td");
      tdPrice.textContent = formatMoney(f.price || 0);

      const tdStock = document.createElement("td");
      tdStock.textContent = String(f.stock ?? "-");

      const tdAct = document.createElement("td");
      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "btn btn-danger btn-sm";
      rmBtn.textContent = "Remove";
      rmBtn.addEventListener("click", async () => {
        const ok = await confirmAction("Are you sure?", `Remove "${f.name}" from this user's favorites?`);
        if (!ok) return;
        try {
          await apiRequest(`/api/admin/members/${encodeURIComponent(userId)}/favorites`, {
            method: "POST",
            body: JSON.stringify({ action: "remove", product_id: f.product_id }),
          });
          showToast("Removed from user's favorites.", "info");
          loadUserOrdersFavorites(userId);
        } catch (err) {
          showToast(err.message || "Could not remove favorite.", "error");
        }
      });
      tdAct.appendChild(rmBtn);

      tr.append(tdProd, tdCat, tdPrice, tdStock, tdAct);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  /* ---------- Website Editor (Phase 5) ---------- */
  async function loadWebsiteEditor() {
    setStatusBanner("");
    if (state.siteContent) populateWebsiteEditor(state.siteContent);
    try {
      const res = await apiRequest("/api/admin/website");
      state.siteContent = res.content;
      populateWebsiteEditor(res.content);
    } catch (err) {
      setStatusBanner(err.message || "Could not load website editor.", "error");
    }
  }

  function populateWebsiteEditor(c) {
    if (!c) return;
    const theme = c.theme || {};
    el("ed-accent-color").value = theme.accent_color || "#ba181b";
    el("ed-bg-color").value = theme.bg_color || "#f5f3f4";
    el("ed-font-choice").value = theme.font_choice || "oswald";

    el("ed-ann-enabled").checked = Boolean(c.announcement_enabled);
    el("ed-ann-text").value = c.announcement_text || "";
    const secs = c.sections || {};
    el("ed-sec-programs").checked = secs.programs !== false;
    el("ed-sec-shop").checked = secs.shop !== false;
    el("ed-sec-membership").checked = secs.membership !== false;
    el("ed-sec-contact").checked = secs.contact !== false;

    el("ed-hero-eyebrow").value = c.hero_eyebrow || "";
    el("ed-hero-title").value = c.hero_title || "";
    el("ed-hero-cta").value = c.hero_cta_text || "";
    el("ed-hero-image").value = c.hero_image || "";
    el("ed-hero-subtext").value = c.hero_subtext || "";

    // Programs cards editor
    const progWrap = el("ed-programs-list");
    progWrap.textContent = "";
    (c.programs || []).forEach((prog, idx) => {
      const box = document.createElement("div");
      box.style.padding = "0.75rem";
      box.style.borderRadius = "10px";
      box.style.background = "#ffffff";
      box.style.border = "1px solid var(--alabaster-grey)";
      box.dataset.progIdx = String(idx);
      box.dataset.progKey = prog.key || "";

      const grid = document.createElement("div");
      grid.className = "form-grid";

      const f1 = document.createElement("div");
      f1.className = "field";
      const l1 = document.createElement("label");
      l1.textContent = `Program ${idx + 1} Tag`;
      const i1 = document.createElement("input");
      i1.type = "text";
      i1.className = "input ed-prog-tag";
      i1.value = prog.tag || "";
      f1.append(l1, i1);

      const f2 = document.createElement("div");
      f2.className = "field";
      const l2 = document.createElement("label");
      l2.textContent = `Program ${idx + 1} Title`;
      const i2 = document.createElement("input");
      i2.type = "text";
      i2.className = "input ed-prog-title";
      i2.value = prog.title || "";
      f2.append(l2, i2);

      const f3 = document.createElement("div");
      f3.className = "field field-full";
      const l3 = document.createElement("label");
      l3.textContent = `Program ${idx + 1} Description`;
      const i3 = document.createElement("input");
      i3.type = "text";
      i3.className = "input ed-prog-desc";
      i3.value = prog.description || "";
      f3.append(l3, i3);

      grid.append(f1, f2, f3);
      box.appendChild(grid);
      progWrap.appendChild(box);
    });

    // Plans editor
    const plansWrap = el("ed-plans-list");
    plansWrap.textContent = "";
    const plansObj = c.plans || {};
    ["essential", "performance", "elite"].forEach((pid) => {
      const pl = plansObj[pid];
      if (!pl) return;
      const box = document.createElement("div");
      box.style.padding = "0.75rem";
      box.style.borderRadius = "10px";
      box.style.background = "#ffffff";
      box.style.border = "1px solid var(--alabaster-grey)";
      box.dataset.planId = pid;

      const grid = document.createElement("div");
      grid.className = "form-grid";

      const f1 = document.createElement("div");
      f1.className = "field";
      const l1 = document.createElement("label");
      l1.textContent = `${pid.toUpperCase()} Name`;
      const i1 = document.createElement("input");
      i1.type = "text";
      i1.className = "input ed-plan-name";
      i1.value = pl.name || "";
      f1.append(l1, i1);

      const f2 = document.createElement("div");
      f2.className = "field";
      const l2 = document.createElement("label");
      l2.textContent = "Monthly Price (₹)";
      const i2 = document.createElement("input");
      i2.type = "number";
      i2.min = "1";
      i2.className = "input ed-plan-monthly";
      i2.value = pl.monthly_price || 1499;
      f2.append(l2, i2);

      const f3 = document.createElement("div");
      f3.className = "field";
      const l3 = document.createElement("label");
      l3.textContent = "Annual Price (₹/mo)";
      const i3 = document.createElement("input");
      i3.type = "number";
      i3.min = "1";
      i3.className = "input ed-plan-annual";
      i3.value = pl.annual_price || 1199;
      f3.append(l3, i3);

      const f4 = document.createElement("div");
      f4.className = "field";
      const l4 = document.createElement("label");
      l4.textContent = "Short Tagline";
      const i4 = document.createElement("input");
      i4.type = "text";
      i4.className = "input ed-plan-tagline";
      i4.value = pl.tagline || "";
      f4.append(l4, i4);

      const f5 = document.createElement("div");
      f5.className = "field field-full";
      const l5 = document.createElement("label");
      l5.textContent = "Perks (one per line)";
      const i5 = document.createElement("textarea");
      i5.rows = 3;
      i5.className = "input ed-plan-perks";
      i5.value = (pl.perks || []).join("\n");
      f5.append(l5, i5);

      grid.append(f1, f2, f3, f4, f5);
      box.appendChild(grid);
      plansWrap.appendChild(box);
    });

    const contact = c.contact || {};
    el("ed-contact-address").value = contact.address || "";
    el("ed-contact-phone").value = contact.phone || "";
    el("ed-contact-email").value = contact.email || "";
    el("ed-contact-hours").value = contact.hours || "";

    const socials = c.socials || {};
    el("ed-social-ig").value = socials.instagram || "";
    el("ed-social-yt").value = socials.youtube || "";
    el("ed-social-fb").value = socials.facebook || "";

    el("ed-footer-tagline").value = c.footer_tagline || "";
    el("ed-footer-copy").value = c.footer_copyright || "";
  }

  function collectWebsiteEditorContent() {
    const programs = [];
    document.querySelectorAll("#ed-programs-list > div").forEach((box) => {
      programs.push({
        key: box.dataset.progKey || "",
        tag: box.querySelector(".ed-prog-tag")?.value.trim() || "",
        title: box.querySelector(".ed-prog-title")?.value.trim() || "",
        description: box.querySelector(".ed-prog-desc")?.value.trim() || "",
      });
    });

    const plans = {};
    document.querySelectorAll("#ed-plans-list > div").forEach((box) => {
      const pid = box.dataset.planId;
      if (!pid) return;
      const perksRaw = box.querySelector(".ed-plan-perks")?.value || "";
      plans[pid] = {
        name: box.querySelector(".ed-plan-name")?.value.trim() || pid,
        monthly_price: Number(box.querySelector(".ed-plan-monthly")?.value || 1499),
        annual_price: Number(box.querySelector(".ed-plan-annual")?.value || 1199),
        tagline: box.querySelector(".ed-plan-tagline")?.value.trim() || "",
        perks: perksRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
      };
    });

    return {
      announcement_enabled: el("ed-ann-enabled").checked,
      announcement_text: el("ed-ann-text").value.trim(),
      hero_eyebrow: el("ed-hero-eyebrow").value.trim(),
      hero_title: el("ed-hero-title").value.trim(),
      hero_cta_text: el("ed-hero-cta").value.trim(),
      hero_image: el("ed-hero-image").value.trim(),
      hero_subtext: el("ed-hero-subtext").value.trim(),
      sections: {
        programs: el("ed-sec-programs").checked,
        shop: el("ed-sec-shop").checked,
        membership: el("ed-sec-membership").checked,
        contact: el("ed-sec-contact").checked,
      },
      programs,
      plans,
      contact: {
        address: el("ed-contact-address").value.trim(),
        phone: el("ed-contact-phone").value.trim(),
        email: el("ed-contact-email").value.trim(),
        hours: el("ed-contact-hours").value.trim(),
      },
      socials: {
        instagram: el("ed-social-ig").value.trim(),
        youtube: el("ed-social-yt").value.trim(),
        facebook: el("ed-social-fb").value.trim(),
      },
      footer_tagline: el("ed-footer-tagline").value.trim(),
      footer_copyright: el("ed-footer-copy").value.trim(),
      theme: {
        accent_color: el("ed-accent-color").value,
        bg_color: el("ed-bg-color").value,
        font_choice: el("ed-font-choice").value,
      },
    };
  }

  /* ---------- Settings (Owner Only — Phase 5) ---------- */
  async function loadSettings() {
    setStatusBanner("");
    try {
      const res = await apiRequest("/api/admin/settings");
      const biz = res.business || {};
      el("set-biz-name").value = biz.name || "";
      el("set-biz-gst").value = biz.gst_number || "";
      el("set-biz-phone").value = biz.phone || "";
      el("set-biz-email").value = biz.email || "";
      el("set-biz-tax").value = biz.tax_percent ?? 5.0;
      el("set-biz-address").value = biz.address || "";
      state.maintenanceMode = Boolean(res.maintenance_mode);
      renderMaintenanceControls(res.maintenance_mode, res.system_stats || {});
      renderAdminsTable(res.admins || []);
    } catch (err) {
      setStatusBanner(err.message || "Could not load settings.", "error");
    }
  }

  function renderAdminsTable(admins) {
    const wrap = el("settings-admins-wrap");
    wrap.textContent = "";
    if (!admins.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty-text";
      empty.textContent = "No admin accounts found.";
      wrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Name", "Email", "Role", "Status", "Actions"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    admins.forEach((a) => {
      const isSelf = Number(a.id) === Number(state.admin?.id);
      const tr = document.createElement("tr");

      const tdName = document.createElement("td");
      const strong = document.createElement("strong");
      strong.textContent = a.full_name + (isSelf ? " (You)" : "");
      tdName.appendChild(strong);

      const tdEmail = document.createElement("td");
      tdEmail.textContent = a.email;

      const tdRole = document.createElement("td");
      const roleSel = document.createElement("select");
      roleSel.className = "input";
      roleSel.style.minWidth = "110px";
      roleSel.disabled = isSelf;
      [
        ["owner", "Owner"],
        ["staff", "Staff"],
      ].forEach(([val, lbl]) => {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = lbl;
        if (a.role === val) opt.selected = true;
        roleSel.appendChild(opt);
      });
      tdRole.appendChild(roleSel);

      const tdStatus = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `admin-pill-badge ${a.is_active ? "badge-green" : "badge-grey"}`;
      badge.textContent = a.is_active ? "Active" : "Inactive";
      tdStatus.appendChild(badge);

      const tdAct = document.createElement("td");
      if (!isSelf) {
        tdAct.appendChild(
          createActionDropdown("Actions", [
            {
              label: "Save Role",
              onClick: async () => {
                try {
                  await apiRequest(`/api/admin/settings/admins/${encodeURIComponent(a.id)}`, {
                    method: "PUT",
                    body: JSON.stringify({ role: roleSel.value, is_active: a.is_active }),
                  });
                  showToast("Admin role updated!", "success");
                  loadSettings();
                } catch (err) {
                  showToast(err.message || "Could not update admin.", "error");
                }
              },
            },
            {
              label: a.is_active ? "Disable Access" : "Enable Access",
              onClick: async () => {
                const ok = await confirmAction(
                  "Are you sure?",
                  `${a.is_active ? "Disable" : "Enable"} admin access for ${a.email}?`
                );
                if (!ok) return;
                try {
                  await apiRequest(`/api/admin/settings/admins/${encodeURIComponent(a.id)}`, {
                    method: "PUT",
                    body: JSON.stringify({ role: a.role, is_active: !a.is_active }),
                  });
                  showToast(a.is_active ? "Admin disabled." : "Admin enabled.", "info");
                  loadSettings();
                } catch (err) {
                  showToast(err.message || "Could not update admin.", "error");
                }
              },
            },
            { divider: true },
            {
              label: "Delete Admin",
              danger: true,
              onClick: async () => {
                const ok = await confirmAction(
                  "Are you sure?",
                  `Remove admin account ${a.email}? This cannot be undone.`
                );
                if (!ok) return;
                try {
                  await apiRequest(`/api/admin/settings/admins/${encodeURIComponent(a.id)}`, { method: "DELETE" });
                  showToast("Admin account removed.", "success");
                  loadSettings();
                } catch (err) {
                  showToast(err.message || "Could not remove admin.", "error");
                }
              },
            },
          ])
        );
      } else {
        const selfTxt = document.createElement("span");
        selfTxt.className = "admin-subtext";
        selfTxt.textContent = "Current Session";
        tdAct.appendChild(selfTxt);
      }
      tr.append(tdName, tdEmail, tdRole, tdStatus, tdAct);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  /* ---------- Activity Log (Phase 5) ---------- */
  async function loadActivityLog() {
    const wrap = el("activity-table-wrap");
    if (!wrap) return;
    wrap.textContent = "Loading activity log...";
    setStatusBanner("");
    try {
      const q = encodeURIComponent(el("act-search")?.value.trim() || "");
      const role = encodeURIComponent(el("act-role-filter")?.value || "all");
      const data = await apiRequest(`/api/admin/activity?q=${q}&role=${role}`);
      renderActivityTable(data.activity || []);
    } catch (err) {
      wrap.textContent = "";
      setStatusBanner(err.message || "Could not load activity log.", "error");
    }
  }

  function renderActivityTable(items) {
    const wrap = el("activity-table-wrap");
    wrap.textContent = "";
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty-text";
      empty.textContent = "No matching admin activity recorded yet.";
      wrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["When", "Admin", "Role", "Action", "Details"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    items.forEach((log) => {
      const tr = document.createElement("tr");
      const tdWhen = document.createElement("td");
      tdWhen.textContent = (log.created_at || "").slice(0, 19).replace("T", " ");

      const tdWho = document.createElement("td");
      tdWho.textContent = log.admin_email || "-";

      const tdRole = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `admin-pill-badge ${log.admin_role === "owner" ? "badge-green" : "badge-grey"}`;
      badge.textContent = log.admin_role === "owner" ? "Owner" : "Staff";
      tdRole.appendChild(badge);

      const tdAct = document.createElement("td");
      const strong = document.createElement("strong");
      strong.textContent = log.action || "";
      tdAct.appendChild(strong);

      const tdDet = document.createElement("td");
      tdDet.textContent = log.details || `${log.target_type} ${log.target_id}`;

      tr.append(tdWhen, tdWho, tdRole, tdAct, tdDet);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  /* ---------- Dashboard Alerts & Settings Health ---------- */
  function renderDashboardAlerts(alerts) {
    const strip = el("dashboard-alerts");
    if (!strip) return;
    strip.replaceChildren();

    const pills = [];
    if (alerts.maintenance_mode) {
      pills.push({ text: "Maintenance Mode ON (Public site paused)", cls: "is-danger", page: "settings", ownerOnly: true });
    }
    if (Number(alerts.low_stock_count || 0) > 0) {
      const oos = Number(alerts.out_of_stock_count || 0);
      const txt = oos > 0
        ? `Low Stock: ${alerts.low_stock_count} items (${oos} out of stock)`
        : `Low Stock Alert: ${alerts.low_stock_count} product${alerts.low_stock_count === 1 ? "" : "s"} <= 5`;
      pills.push({ text: txt, cls: oos > 0 ? "is-danger" : "is-warn", page: "shop" });
    }
    if (Number(alerts.expiring_in_7_days || 0) > 0) {
      pills.push({
        text: `${alerts.expiring_in_7_days} Membership${alerts.expiring_in_7_days === 1 ? "" : "s"} expiring in 7 days`,
        cls: "is-warn",
        page: "memberships",
      });
    }
    if (Number(alerts.new_inquiries || 0) > 0) {
      pills.push({
        text: `${alerts.new_inquiries} New Customer Inquir${alerts.new_inquiries === 1 ? "y" : "ies"}`,
        cls: "is-warn",
        page: "inquiries",
      });
    }
    if (Number(alerts.pending_orders || 0) > 0) {
      pills.push({
        text: `${alerts.pending_orders} Order${alerts.pending_orders === 1 ? "" : "s"} awaiting dispatch`,
        cls: "",
        page: "orders",
      });
    }
    pills.push({
      text: `Today's Check-Ins: ${Number(alerts.today_checkins || 0)}`,
      cls: "is-good",
      page: "checkin",
    });

    const isOwner = state.admin && state.admin.role === "owner";
    pills.forEach((p) => {
      if (p.ownerOnly && !isOwner) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `admin-alert-pill ${p.cls}`.trim();
      btn.textContent = p.text;
      btn.addEventListener("click", () => switchPage(p.page));
      strip.appendChild(btn);
    });
    strip.hidden = strip.children.length === 0;
  }

  function renderMaintenanceControls(isEnabled, stats) {
    const badge = el("set-maint-badge");
    const btn = el("set-maint-toggle-btn");
    const statsWrap = el("settings-system-stats");
    const enabled = Boolean(isEnabled);
    if (badge) {
      badge.className = `admin-pill-badge ${enabled ? "badge-red" : "badge-green"}`;
      badge.textContent = enabled ? "Maintenance ON (503)" : "Live (Online)";
    }
    if (btn) {
      btn.textContent = enabled ? "Turn Maintenance OFF (Go Live)" : "Enable Maintenance Mode";
      btn.className = enabled ? "btn btn-primary" : "btn btn-outline";
    }
    if (statsWrap) {
      statsWrap.replaceChildren();
      [
        ["Members", stats.members ?? 0],
        ["Products", stats.products ?? 0],
        ["Orders", stats.orders ?? 0],
        ["Classes", stats.classes ?? 0],
        ["Reviews", stats.reviews ?? 0],
        ["Promo Codes", stats.coupons ?? 0],
      ].forEach(([lbl, val]) => {
        const box = document.createElement("div");
        box.className = "admin-streak-box";
        const sp = document.createElement("span");
        sp.textContent = lbl;
        const st = document.createElement("strong");
        st.textContent = String(val);
        box.append(sp, st);
        statsWrap.appendChild(box);
      });
    }
  }

  /* ---------- Front-Desk Quick Check-In ---------- */
  async function loadCheckinDesk() {
    setStatusBanner("");
    await Promise.all([searchCheckinCandidates(), loadTodayCheckins()]);
  }

  async function searchCheckinCandidates() {
    const q = el("desk-checkin-input")?.value.trim() || "";
    try {
      const data = await apiRequest(`/api/admin/checkin/search?q=${encodeURIComponent(q)}`);
      state.checkinResults = data.members || [];
      renderCheckinSearch();
    } catch (err) {
      setStatusBanner(err.message || "Could not search members.", true);
    }
  }

  async function loadTodayCheckins() {
    try {
      const data = await apiRequest("/api/admin/checkin/today");
      if (el("desk-today-count")) el("desk-today-count").textContent = String(data.count || 0);
      if (el("desk-today-date")) el("desk-today-date").textContent = data.today_date || "Today";
      renderTodayCheckins(data.checkins || []);
    } catch (_) {}
  }

  async function performDeskCheckin(payload) {
    const banner = el("desk-checkin-result");
    if (banner) {
      banner.hidden = true;
      banner.className = "admin-banner";
    }
    try {
      const res = await apiRequest("/api/admin/checkin", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const m = res.member || {};
      const st = res.streak || {};
      const msg = res.already_checked_in
        ? `${m.full_name} (${m.member_code}) already checked in today. Current streak: ${st.current || 0} days.`
        : `Checked in ${m.full_name} (${m.member_code})! Streak is now ${st.current || 1} day${st.current === 1 ? "" : "s"}.`;
      if (banner) {
        banner.textContent = msg;
        banner.hidden = false;
      }
      showToast(res.already_checked_in ? "Already checked in today." : `Checked in ${m.full_name}!`, "success");
      await loadCheckinDesk();
    } catch (err) {
      if (banner) {
        banner.textContent = err.message || "Could not check in member.";
        banner.classList.add("is-error");
        banner.hidden = false;
      }
      showToast(err.message || "Check-in failed.", "error");
    }
  }

  function renderCheckinSearch() {
    const wrap = el("desk-search-wrap");
    if (!wrap) return;
    wrap.replaceChildren();
    if (!state.checkinResults.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = "No members match that search.";
      wrap.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Member", "Pass ID", "Plan Status", "Streak", "Check-In"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    state.checkinResults.forEach((m) => {
      const tr = document.createElement("tr");
      const tdName = document.createElement("td");
      const strong = document.createElement("strong");
      strong.textContent = m.full_name;
      const small = document.createElement("div");
      small.className = "admin-subtext";
      small.textContent = m.email;
      tdName.append(strong, small);

      const tdCode = document.createElement("td");
      tdCode.textContent = m.member_code;

      const tdMem = document.createElement("td");
      const badge = document.createElement("span");
      const st = m.is_blocked ? "blocked" : m.membership_status;
      badge.className = `admin-pill-badge ${st === "active" ? "badge-green" : st === "expiring" ? "badge-orange" : st === "blocked" || st === "expired" ? "badge-red" : "badge-grey"}`;
      badge.textContent = m.is_blocked
        ? "Blocked"
        : m.membership_status === "none"
        ? "No Membership"
        : `${m.membership_status.toUpperCase()}${m.days_remaining != null ? ` (${m.days_remaining}d)` : ""}`;
      tdMem.appendChild(badge);

      const tdStr = document.createElement("td");
      tdStr.textContent = `${m.current_streak}d`;

      const tdAct = document.createElement("td");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = m.checked_in_today ? "btn btn-outline btn-sm" : "btn btn-primary btn-sm";
      btn.disabled = m.checked_in_today || m.is_blocked;
      btn.textContent = m.checked_in_today ? "Checked In ✓" : "Check In";
      btn.addEventListener("click", () => performDeskCheckin({ user_id: m.id }));
      tdAct.appendChild(btn);

      tr.append(tdName, tdCode, tdMem, tdStr, tdAct);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function renderTodayCheckins(items) {
    const wrap = el("desk-today-wrap");
    if (!wrap) return;
    wrap.replaceChildren();
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = "No member check-ins logged yet today.";
      wrap.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Member", "Pass ID", "Streak", "Time (UTC)"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    items.forEach((c) => {
      const tr = document.createElement("tr");
      const tdN = document.createElement("td");
      const st = document.createElement("strong");
      st.textContent = c.full_name;
      tdN.appendChild(st);
      const tdC = document.createElement("td");
      tdC.textContent = c.member_code;
      const tdS = document.createElement("td");
      tdS.textContent = `${c.current_streak} days`;
      const tdT = document.createElement("td");
      tdT.textContent = (c.created_at || "").slice(11, 16) || "Today";
      tr.append(tdN, tdC, tdS, tdT);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  /* ---------- Classes & Bookings Manager ---------- */
  async function loadClassesAdmin() {
    setStatusBanner("");
    try {
      const data = await apiRequest("/api/admin/classes");
      state.classesList = data.classes || [];
      renderClassesTable();
    } catch (err) {
      setStatusBanner(err.message || "Could not load classes.", true);
    }
  }

  function renderClassesTable() {
    const wrap = el("classes-table-wrap");
    if (!wrap) return;
    wrap.replaceChildren();
    const q = (el("classes-search")?.value || "").trim().toLowerCase();
    const cat = el("classes-cat-filter")?.value || "All";
    const filtered = state.classesList.filter((c) => {
      if (cat !== "All" && c.category !== cat) return false;
      if (q) {
        const hay = `${c.title} ${c.coach} ${c.day_of_week} ${c.location} ${c.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = "No classes match your filter.";
      wrap.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Class", "Day & Time", "Coach", "Room", "Booked", "Actions"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    const isOwner = state.admin && state.admin.role === "owner";
    filtered.forEach((cls) => {
      const tr = document.createElement("tr");
      const tdT = document.createElement("td");
      const sTitle = document.createElement("strong");
      sTitle.textContent = cls.title;
      const sCat = document.createElement("div");
      sCat.className = "admin-subtext";
      sCat.textContent = `${cls.category} • ${cls.duration}`;
      tdT.append(sTitle, sCat);

      const tdWhen = document.createElement("td");
      tdWhen.textContent = `${cls.day_of_week} • ${cls.time_slot}`;

      const tdCoach = document.createElement("td");
      tdCoach.textContent = cls.coach;

      const tdRoom = document.createElement("td");
      tdRoom.textContent = cls.location;

      const tdCap = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `admin-pill-badge ${cls.spots_left <= 0 ? "badge-red" : "badge-green"}`;
      badge.textContent = `${cls.booked_count} / ${cls.capacity}`;
      tdCap.appendChild(badge);

      const tdAct = document.createElement("td");
      const ddItems = [
        { label: `View Roster (${cls.booked_count})`, onClick: () => openRosterModal(cls) },
        { label: "Edit Class", onClick: () => openClassModal(cls) },
      ];
      if (isOwner) {
        ddItems.push({ divider: true });
        ddItems.push({
          label: "Delete Class",
          danger: true,
          onClick: async () => {
            const ok = await confirmAction("Are you sure?", `Delete "${cls.title}" and all its bookings?`);
            if (!ok) return;
            try {
              await apiRequest(`/api/admin/classes/${encodeURIComponent(cls.id)}`, { method: "DELETE" });
              broadcastLiveSync("website_content");
              showToast("Class deleted.", "success");
              loadClassesAdmin();
            } catch (err) {
              showToast(err.message || "Could not delete class.", "error");
            }
          },
        });
      }
      tdAct.appendChild(createActionDropdown("Actions", ddItems));
      tr.append(tdT, tdWhen, tdCoach, tdRoom, tdCap, tdAct);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function openClassModal(cls = null) {
    const errEl = el("class-form-error");
    if (errEl) {
      errEl.textContent = "";
      errEl.classList.remove("show");
    }
    el("cls-id").value = cls ? cls.id : "";
    el("class-modal-title").textContent = cls ? "Edit Class" : "Add Class";
    el("cls-title").value = cls ? cls.title : "";
    el("cls-category").value = cls ? cls.category : "Strength";
    el("cls-day").value = cls ? cls.day_of_week : "Monday";
    el("cls-time").value = cls ? cls.time_slot : "07:00 AM";
    el("cls-duration").value = cls ? cls.duration : "50 min";
    el("cls-coach").value = cls ? cls.coach : "Marcus Vance";
    el("cls-capacity").value = cls ? String(cls.capacity) : "16";
    el("cls-location").value = cls ? cls.location : "Main Barbell Floor";
    const m = el("class-modal");
    m.classList.add("open");
    m.setAttribute("aria-hidden", "false");
  }

  function closeClassModal() {
    const m = el("class-modal");
    if (!m) return;
    m.classList.remove("open");
    m.setAttribute("aria-hidden", "true");
  }

  function openRosterModal(cls) {
    el("roster-modal-title").textContent = `${cls.title} — Booked Roster`;
    el("roster-modal-sub").textContent = `${cls.day_of_week} at ${cls.time_slot} • ${cls.booked_count} of ${cls.capacity} spots booked`;
    const wrap = el("roster-table-wrap");
    wrap.replaceChildren();
    const attendees = cls.attendees || [];
    if (!attendees.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = "No members have booked this session yet.";
      wrap.appendChild(empty);
    } else {
      const table = document.createElement("table");
      table.className = "admin-table";
      const thead = document.createElement("thead");
      const hr = document.createElement("tr");
      ["Member", "Pass ID", "Email", "Actions"].forEach((col) => {
        const th = document.createElement("th");
        th.textContent = col;
        hr.appendChild(th);
      });
      thead.appendChild(hr);
      table.appendChild(thead);
      const tbody = document.createElement("tbody");
      const isOwner = state.admin && state.admin.role === "owner";
      attendees.forEach((a) => {
        const tr = document.createElement("tr");
        const tdN = document.createElement("td");
        tdN.textContent = a.full_name;
        const tdC = document.createElement("td");
        tdC.textContent = a.member_code;
        const tdE = document.createElement("td");
        tdE.textContent = a.email;
        const tdAct = document.createElement("td");
        if (isOwner) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn btn-outline btn-sm";
          btn.textContent = "Remove Booking";
          btn.addEventListener("click", async () => {
            const ok = await confirmAction("Are you sure?", `Cancel ${a.full_name}'s booking for ${cls.title}?`);
            if (!ok) return;
            try {
              await apiRequest(`/api/admin/bookings/${encodeURIComponent(a.booking_id)}`, { method: "DELETE" });
              showToast("Booking removed.", "success");
              closeRosterModal();
              loadClassesAdmin();
            } catch (err) {
              showToast(err.message || "Could not remove booking.", "error");
            }
          });
          tdAct.appendChild(btn);
        } else {
          tdAct.textContent = "Booked";
        }
        tr.append(tdN, tdC, tdE, tdAct);
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      wrap.appendChild(table);
    }
    const m = el("class-roster-modal");
    m.classList.add("open");
    m.setAttribute("aria-hidden", "false");
  }

  function closeRosterModal() {
    const m = el("class-roster-modal");
    if (!m) return;
    m.classList.remove("open");
    m.setAttribute("aria-hidden", "true");
  }

  /* ---------- Promo Codes (Coupons) ---------- */
  async function loadCouponsAdmin() {
    setStatusBanner("");
    try {
      const data = await apiRequest("/api/admin/coupons");
      state.couponsList = data.coupons || [];
      renderCouponsTable();
    } catch (err) {
      setStatusBanner(err.message || "Could not load promo codes.", true);
    }
  }

  function renderCouponsTable() {
    const wrap = el("coupons-table-wrap");
    if (!wrap) return;
    wrap.replaceChildren();
    if (!state.couponsList.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = "No promo codes yet.";
      wrap.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Code", "Offer", "Discount", "Min Order", "Status", "Actions"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    const isOwner = state.admin && state.admin.role === "owner";
    state.couponsList.forEach((c) => {
      const tr = document.createElement("tr");
      const tdCode = document.createElement("td");
      const stCode = document.createElement("strong");
      stCode.textContent = c.code;
      tdCode.appendChild(stCode);

      const tdTitle = document.createElement("td");
      tdTitle.textContent = c.title + (c.category_filter ? ` (${c.category_filter})` : "");

      const tdVal = document.createElement("td");
      tdVal.textContent = c.discount_type === "flat" ? formatMoney(c.value) : `${c.value}% OFF`;

      const tdMin = document.createElement("td");
      tdMin.textContent = c.min_order > 0 ? formatMoney(c.min_order) : "No minimum";

      const tdSt = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `admin-pill-badge ${c.is_active ? "badge-green" : "badge-grey"}`;
      badge.textContent = c.is_active ? "Active" : "Paused";
      tdSt.appendChild(badge);

      const tdAct = document.createElement("td");
      const ddItems = [
        { label: "Edit Promo Code", onClick: () => openCouponModal(c) },
        {
          label: c.is_active ? "Pause Code" : "Activate Code",
          onClick: async () => {
            try {
              await apiRequest(`/api/admin/coupons/${encodeURIComponent(c.code)}`, {
                method: "PUT",
                body: JSON.stringify({ is_active: !c.is_active }),
              });
              showToast(`${c.code} ${c.is_active ? "paused" : "activated"}!`, "success");
              loadCouponsAdmin();
            } catch (err) {
              showToast(err.message || "Could not update coupon.", "error");
            }
          },
        },
      ];
      if (isOwner) {
        ddItems.push({ divider: true });
        ddItems.push({
          label: "Delete Code",
          danger: true,
          onClick: async () => {
            const ok = await confirmAction("Are you sure?", `Delete promo code "${c.code}"?`);
            if (!ok) return;
            try {
              await apiRequest(`/api/admin/coupons/${encodeURIComponent(c.code)}`, { method: "DELETE" });
              showToast("Promo code deleted.", "success");
              loadCouponsAdmin();
            } catch (err) {
              showToast(err.message || "Could not delete code.", "error");
            }
          },
        });
      }
      tdAct.appendChild(createActionDropdown("Actions", ddItems));
      tr.append(tdCode, tdTitle, tdVal, tdMin, tdSt, tdAct);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function openCouponModal(cpn = null) {
    const errEl = el("coupon-form-error");
    if (errEl) {
      errEl.textContent = "";
      errEl.classList.remove("show");
    }
    el("cpn-mode").value = cpn ? "edit" : "add";
    el("coupon-modal-title").textContent = cpn ? `Edit ${cpn.code}` : "Add Promo Code";
    const codeInp = el("cpn-code");
    codeInp.value = cpn ? cpn.code : "";
    codeInp.readOnly = Boolean(cpn);
    el("cpn-title").value = cpn ? cpn.title : "";
    el("cpn-type").value = cpn ? cpn.discount_type : "percent";
    el("cpn-value").value = cpn ? String(cpn.value) : "10";
    el("cpn-min").value = cpn ? String(cpn.min_order || 0) : "0";
    el("cpn-cat").value = cpn ? cpn.category_filter || "" : "";
    el("cpn-active").checked = cpn ? Boolean(cpn.is_active) : true;
    const m = el("coupon-modal");
    m.classList.add("open");
    m.setAttribute("aria-hidden", "false");
  }

  function closeCouponModal() {
    const m = el("coupon-modal");
    if (!m) return;
    m.classList.remove("open");
    m.setAttribute("aria-hidden", "true");
  }

  /* ---------- Customer Inquiries & Leads ---------- */
  async function loadInquiriesAdmin() {
    setStatusBanner("");
    const q = el("inq-search")?.value.trim() || "";
    const status = el("inq-status-filter")?.value || "all";
    const qs = new URLSearchParams({ q, status }).toString();
    try {
      const data = await apiRequest(`/api/admin/inquiries?${qs}`);
      state.inquiriesList = data.inquiries || [];
      renderInquiriesTable();
    } catch (err) {
      setStatusBanner(err.message || "Could not load inquiries.", true);
    }
  }

  function renderInquiriesTable() {
    const wrap = el("inquiries-table-wrap");
    if (!wrap) return;
    wrap.replaceChildren();
    if (!state.inquiriesList.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = "No inquiries found.";
      wrap.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Visitor", "Interest & Message", "Status", "Received", "Actions"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    const isOwner = state.admin && state.admin.role === "owner";
    state.inquiriesList.forEach((inq) => {
      const tr = document.createElement("tr");
      const tdVis = document.createElement("td");
      const st = document.createElement("strong");
      st.textContent = inq.name;
      const sub = document.createElement("div");
      sub.className = "admin-subtext";
      sub.textContent = [inq.email, inq.phone].filter(Boolean).join(" • ");
      tdVis.append(st, sub);

      const tdMsg = document.createElement("td");
      tdMsg.style.whiteSpace = "normal";
      tdMsg.style.minWidth = "210px";
      const sInt = document.createElement("strong");
      sInt.textContent = inq.interest || "General";
      const sTxt = document.createElement("div");
      sTxt.className = "admin-subtext";
      sTxt.textContent = inq.message || (inq.admin_note ? `Note: ${inq.admin_note}` : "—");
      tdMsg.append(sInt, sTxt);

      const tdSt = document.createElement("td");
      const badge = document.createElement("span");
      const s = (inq.status || "new").toLowerCase();
      badge.className = `admin-pill-badge ${s === "converted" ? "badge-green" : s === "new" ? "badge-orange" : s === "contacted" ? "badge-grey" : "badge-grey"}`;
      badge.textContent = s === "converted" ? "Demo Issued" : s.toUpperCase();
      tdSt.appendChild(badge);

      const tdDate = document.createElement("td");
      tdDate.textContent = (inq.created_at || "").slice(0, 10);

      const tdAct = document.createElement("td");
      const ddItems = [
        { label: "Edit Status & Note", onClick: () => openInquiryModal(inq) },
        {
          label: "Mark Contacted",
          onClick: async () => {
            try {
              await apiRequest(`/api/admin/inquiries/${encodeURIComponent(inq.id)}`, {
                method: "PUT",
                body: JSON.stringify({ status: "contacted", admin_note: inq.admin_note || "" }),
              });
              showToast("Marked as Contacted.", "success");
              loadInquiriesAdmin();
            } catch (err) {
              showToast(err.message || "Update failed.", "error");
            }
          },
        },
      ];
      if (!inq.has_demo) {
        ddItems.push({
          label: "Give 3-Day Demo Pass",
          onClick: async () => {
            try {
              await apiRequest(`/api/admin/inquiries/${encodeURIComponent(inq.id)}/convert-demo`, { method: "POST" });
              showToast(`3-day demo issued for ${inq.name}!`, "success");
              loadInquiriesAdmin();
            } catch (err) {
              showToast(err.message || "Could not create demo user.", "error");
            }
          },
        });
      }
      if (isOwner) {
        ddItems.push({ divider: true });
        ddItems.push({
          label: "Delete Inquiry",
          danger: true,
          onClick: async () => {
            const ok = await confirmAction("Are you sure?", `Delete inquiry from "${inq.name}"?`);
            if (!ok) return;
            try {
              await apiRequest(`/api/admin/inquiries/${encodeURIComponent(inq.id)}`, { method: "DELETE" });
              showToast("Inquiry deleted.", "success");
              loadInquiriesAdmin();
            } catch (err) {
              showToast(err.message || "Delete failed.", "error");
            }
          },
        });
      }
      tdAct.appendChild(createActionDropdown("Actions", ddItems));
      tr.append(tdVis, tdMsg, tdSt, tdDate, tdAct);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function openInquiryModal(inq) {
    el("inq-id").value = String(inq.id);
    el("inq-modal-meta").textContent = `${inq.name} (${inq.email}) — ${inq.interest || "General"}`;
    el("inq-status").value = inq.status || "new";
    el("inq-note").value = inq.admin_note || "";
    const m = el("inquiry-modal");
    m.classList.add("open");
    m.setAttribute("aria-hidden", "false");
  }

  function closeInquiryModal() {
    const m = el("inquiry-modal");
    if (!m) return;
    m.classList.remove("open");
    m.setAttribute("aria-hidden", "true");
  }

  /* ---------- Product Reviews Moderation ---------- */
  async function loadReviewsAdmin() {
    setStatusBanner("");
    const q = el("rev-search")?.value.trim() || "";
    const filter = el("rev-filter")?.value || "all";
    const qs = new URLSearchParams({ q, filter }).toString();
    try {
      const data = await apiRequest(`/api/admin/reviews?${qs}`);
      state.reviewsList = data.reviews || [];
      renderReviewsTable();
    } catch (err) {
      setStatusBanner(err.message || "Could not load reviews.", true);
    }
  }

  function renderReviewsTable() {
    const wrap = el("reviews-table-wrap");
    if (!wrap) return;
    wrap.replaceChildren();
    if (!state.reviewsList.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = "No reviews match your filter.";
      wrap.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Product", "Reviewer", "Rating", "Review & Reply", "Visibility", "Actions"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    const isOwner = state.admin && state.admin.role === "owner";
    state.reviewsList.forEach((r) => {
      const tr = document.createElement("tr");
      const tdP = document.createElement("td");
      const stP = document.createElement("strong");
      stP.textContent = r.product_name;
      tdP.appendChild(stP);

      const tdA = document.createElement("td");
      const stA = document.createElement("strong");
      stA.textContent = r.author_name;
      const subA = document.createElement("div");
      subA.className = "admin-subtext";
      subA.textContent = r.verified_buyer ? "Verified Buyer" : "Shopper";
      tdA.append(stA, subA);

      const tdR = document.createElement("td");
      tdR.textContent = `${"★".repeat(r.rating)}${"☆".repeat(Math.max(0, 5 - r.rating))}`;

      const tdC = document.createElement("td");
      tdC.style.whiteSpace = "normal";
      tdC.style.minWidth = "230px";
      const sTit = document.createElement("strong");
      sTit.textContent = r.title || "(No title)";
      const sCom = document.createElement("div");
      sCom.className = "admin-subtext";
      sCom.textContent = r.comment + (r.admin_reply ? ` — Store Reply: ${r.admin_reply}` : "");
      tdC.append(sTit, sCom);

      const tdV = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `admin-pill-badge ${r.is_hidden ? "badge-red" : "badge-green"}`;
      badge.textContent = r.is_hidden ? "Hidden" : "Visible";
      tdV.appendChild(badge);

      const tdAct = document.createElement("td");
      const ddItems = [
        { label: "Write / Edit Reply", onClick: () => openReviewReplyModal(r) },
        {
          label: r.is_hidden ? "Show on Storefront" : "Hide from Storefront",
          onClick: async () => {
            try {
              await apiRequest(`/api/admin/reviews/${encodeURIComponent(r.id)}`, {
                method: "PUT",
                body: JSON.stringify({ is_hidden: !r.is_hidden, admin_reply: r.admin_reply || "" }),
              });
              broadcastLiveSync("products_updated");
              showToast(r.is_hidden ? "Review is now visible." : "Review hidden from Shop.", "success");
              loadReviewsAdmin();
            } catch (err) {
              showToast(err.message || "Update failed.", "error");
            }
          },
        },
      ];
      if (isOwner) {
        ddItems.push({ divider: true });
        ddItems.push({
          label: "Delete Review",
          danger: true,
          onClick: async () => {
            const ok = await confirmAction("Are you sure?", `Delete review by ${r.author_name}?`);
            if (!ok) return;
            try {
              await apiRequest(`/api/admin/reviews/${encodeURIComponent(r.id)}`, { method: "DELETE" });
              broadcastLiveSync("products_updated");
              showToast("Review deleted.", "success");
              loadReviewsAdmin();
            } catch (err) {
              showToast(err.message || "Delete failed.", "error");
            }
          },
        });
      }
      tdAct.appendChild(createActionDropdown("Actions", ddItems));
      tr.append(tdP, tdA, tdR, tdC, tdV, tdAct);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function openReviewReplyModal(rev) {
    el("rev-id").value = String(rev.id);
    el("rev-hidden-flag").value = rev.is_hidden ? "1" : "0";
    el("rev-modal-meta").textContent = `${rev.product_name} — by ${rev.author_name} (${rev.rating}/5 stars)`;
    el("rev-reply-text").value = rev.admin_reply || "";
    const m = el("review-reply-modal");
    m.classList.add("open");
    m.setAttribute("aria-hidden", "false");
  }

  function closeReviewReplyModal() {
    const m = el("review-reply-modal");
    if (!m) return;
    m.classList.remove("open");
    m.setAttribute("aria-hidden", "true");
  }

  /* ---------- Customer Support Tickets ---------- */
  async function loadSupportAdmin() {
    setStatusBanner("");
    const q = el("sup-admin-search")?.value.trim() || "";
    const status = el("sup-admin-status")?.value || "all";
    const qs = new URLSearchParams({ q, status }).toString();
    try {
      const data = await apiRequest(`/api/admin/support?${qs}`);
      state.supportTickets = data.tickets || [];
      const counts = data.counts || {};
      const countsWrap = el("sup-admin-counts");
      if (countsWrap) {
        countsWrap.replaceChildren();
        [
          ["Open", counts.Open || 0, "badge-orange"],
          ["In Progress", counts["In Progress"] || 0, "badge-grey"],
          ["Resolved", counts.Resolved || 0, "badge-green"],
        ].forEach(([lbl, num, cls]) => {
          const pill = document.createElement("span");
          pill.className = `admin-pill-badge ${cls}`;
          pill.textContent = `${lbl}: ${num}`;
          countsWrap.appendChild(pill);
        });
      }
      renderSupportAdminTable();
    } catch (err) {
      setStatusBanner(err.message || "Could not load support tickets.", true);
    }
  }

  function renderSupportAdminTable() {
    const wrap = el("support-table-wrap");
    if (!wrap) return;
    wrap.replaceChildren();
    if (!state.supportTickets.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-box";
      empty.textContent = "No support tickets yet.";
      wrap.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Ticket", "Customer", "Category & Message", "Status", "Updated", "Actions"].forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    state.supportTickets.forEach((t) => {
      const tr = document.createElement("tr");

      const tdCode = document.createElement("td");
      const codeS = document.createElement("strong");
      codeS.textContent = t.ticket_code;
      const ordS = document.createElement("div");
      ordS.className = "admin-subtext";
      ordS.textContent = t.order_code ? `Order: ${t.order_code}` : "General";
      tdCode.append(codeS, ordS);

      const tdCust = document.createElement("td");
      const nameS = document.createElement("strong");
      nameS.textContent = t.name;
      const mailS = document.createElement("div");
      mailS.className = "admin-subtext";
      mailS.textContent = [t.email, t.phone].filter(Boolean).join(" • ");
      tdCust.append(nameS, mailS);

      const tdMsg = document.createElement("td");
      tdMsg.style.whiteSpace = "normal";
      tdMsg.style.minWidth = "220px";
      const subS = document.createElement("strong");
      subS.textContent = `${t.category}: ${t.subject}`;
      const msgS = document.createElement("div");
      msgS.className = "admin-subtext";
      msgS.textContent = t.message;
      tdMsg.append(subS, msgS);
      if (t.admin_reply) {
        const repS = document.createElement("div");
        repS.className = "admin-subtext";
        repS.style.color = "#15803d";
        repS.textContent = `Reply: ${t.admin_reply}`;
        tdMsg.appendChild(repS);
      }

      const tdSt = document.createElement("td");
      const badge = document.createElement("span");
      const stLow = (t.status || "Open").toLowerCase();
      badge.className = `admin-pill-badge ${stLow === "resolved" || stLow === "closed" ? "badge-green" : stLow === "open" ? "badge-orange" : "badge-grey"}`;
      badge.textContent = t.status || "Open";
      tdSt.appendChild(badge);

      const tdDate = document.createElement("td");
      tdDate.textContent = (t.updated_at || t.created_at || "").slice(0, 10);

      const tdAct = document.createElement("td");
      tdAct.appendChild(
        createActionDropdown("Actions", [
          { label: "Reply / Update Status", onClick: () => openSupportReplyModal(t) },
          {
            label: "Mark In Progress",
            onClick: async () => {
              await apiRequest(`/api/admin/support/${encodeURIComponent(t.ticket_code)}`, {
                method: "PUT",
                body: JSON.stringify({ status: "In Progress", admin_reply: t.admin_reply || "" }),
              });
              showToast(`${t.ticket_code} marked In Progress.`, "success");
              loadSupportAdmin();
            },
          },
          {
            label: "Mark Resolved",
            onClick: async () => {
              await apiRequest(`/api/admin/support/${encodeURIComponent(t.ticket_code)}`, {
                method: "PUT",
                body: JSON.stringify({ status: "Resolved", admin_reply: t.admin_reply || "Resolved by club support desk." }),
              });
              showToast(`${t.ticket_code} marked Resolved.`, "success");
              loadSupportAdmin();
            },
          },
        ])
      );

      tr.append(tdCode, tdCust, tdMsg, tdSt, tdDate, tdAct);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  function openSupportReplyModal(ticket) {
    el("sup-admin-code").value = ticket.ticket_code;
    el("sup-admin-modal-title").textContent = `Ticket ${ticket.ticket_code}`;
    el("sup-admin-modal-meta").textContent = `${ticket.name} (${ticket.email})${ticket.order_code ? ` • Order ${ticket.order_code}` : ""} • ${ticket.category}`;
    el("sup-admin-ticket-msg").textContent = `${ticket.subject}: ${ticket.message}`;
    el("sup-admin-reply-status").value = ticket.status || "In Progress";
    el("sup-admin-reply-text").value = ticket.admin_reply || "";
    const m = el("support-reply-modal");
    m.classList.add("open");
    m.setAttribute("aria-hidden", "false");
  }

  function closeSupportReplyModal() {
    const m = el("support-reply-modal");
    if (!m) return;
    m.classList.remove("open");
    m.setAttribute("aria-hidden", "true");
  }

  /* ---------- Navigation ---------- */
  function switchPage(pageId) {
    const meta = PAGE_META[pageId] || PAGE_META.dashboard;
    if (meta.ownerOnly && state.admin?.role !== "owner") {
      showToast("Only Owner admins can open Settings.", "error");
      return;
    }

    state.activePage = pageId;
    el("admin-page-title").textContent = meta.title;
    el("admin-mobile-title").textContent = meta.title;
    el("admin-page-helper").textContent = meta.helper;

    document.querySelectorAll(".admin-nav-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.page === pageId);
    });
    setMobileMenu(false);

    const dashSec = el("page-dashboard");
    const shopSec = el("page-shop");
    const ordersSec = el("page-orders");
    const memSec = el("page-memberships");
    const demoSec = el("page-demo-users");
    const membersSec = el("page-members");
    const favSec = el("page-favorites");
    const editorSec = el("page-editor");
    const settingsSec = el("page-settings");
    const activitySec = el("page-activity");
    const reportsSec = el("page-reports");
    const checkinSec = el("page-checkin");
    const classesSec = el("page-classes");
    const couponsSec = el("page-coupons");
    const inquiriesSec = el("page-inquiries");
    const supportSec = el("page-support");
    const reviewsSec = el("page-reviews");
    const placeholderSec = el("page-placeholder");

    dashSec.hidden = pageId !== "dashboard";
    shopSec.hidden = pageId !== "shop";
    ordersSec.hidden = pageId !== "orders";
    if (memSec) memSec.hidden = pageId !== "memberships";
    if (demoSec) demoSec.hidden = pageId !== "demo-users";
    if (membersSec) membersSec.hidden = pageId !== "members";
    if (favSec) favSec.hidden = pageId !== "favorites";
    if (editorSec) editorSec.hidden = pageId !== "editor";
    if (settingsSec) settingsSec.hidden = pageId !== "settings";
    if (activitySec) activitySec.hidden = pageId !== "activity";
    if (reportsSec) reportsSec.hidden = pageId !== "reports";
    if (checkinSec) checkinSec.hidden = pageId !== "checkin";
    if (classesSec) classesSec.hidden = pageId !== "classes";
    if (couponsSec) couponsSec.hidden = pageId !== "coupons";
    if (inquiriesSec) inquiriesSec.hidden = pageId !== "inquiries";
    if (supportSec) supportSec.hidden = pageId !== "support";
    if (reviewsSec) reviewsSec.hidden = pageId !== "reviews";
    const builtPages = [
      "dashboard", "checkin", "shop", "orders", "memberships", "classes", "coupons",
      "inquiries", "support", "reviews", "demo-users", "members", "favorites", "reports", "editor", "settings", "activity",
    ];
    placeholderSec.hidden = builtPages.includes(pageId);

    if (pageId === "dashboard") {
      loadDashboard();
    } else if (pageId === "checkin") {
      loadCheckinDesk();
    } else if (pageId === "shop") {
      loadProducts();
    } else if (pageId === "orders") {
      loadOrders();
    } else if (pageId === "memberships") {
      loadMemberships();
    } else if (pageId === "classes") {
      loadClassesAdmin();
    } else if (pageId === "coupons") {
      loadCouponsAdmin();
    } else if (pageId === "inquiries") {
      loadInquiriesAdmin();
    } else if (pageId === "support") {
      loadSupportAdmin();
    } else if (pageId === "reviews") {
      loadReviewsAdmin();
    } else if (pageId === "demo-users") {
      loadDemoUsers();
    } else if (pageId === "members") {
      loadMembers();
    } else if (pageId === "favorites") {
      loadUserOrdersFavorites();
    } else if (pageId === "reports") {
      setStatusBanner("");
    } else if (pageId === "editor") {
      loadWebsiteEditor();
    } else if (pageId === "settings") {
      loadSettings();
    } else if (pageId === "activity") {
      loadActivityLog();
    } else {
      el("placeholder-title").textContent = meta.title;
      el("placeholder-desc").textContent = meta.helper;
      setStatusBanner("");
    }
  }

  /* ---------- Event Wiring & Boot ---------- */
  async function handleLogout() {
    const ok = await confirmAction(
      "Are you sure?",
      "This will sign you out of the admin panel on this browser."
    );
    if (!ok) return;
    try {
      await apiRequest("/api/admin/logout", { method: "POST" });
    } catch (_) {}
    showLoginView();
    showToast("Signed out of Admin Panel.", "info");
  }

  function wireEvents() {
    // Password toggle on login form
    el("admin-pw-toggle")?.addEventListener("click", () => {
      const inp = el("admin-password");
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      el("admin-pw-toggle").textContent = show ? "Hide" : "Show";
    });

    // Admin login submit
    el("admin-login-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = el("admin-login-error");
      errEl.classList.remove("show");
      errEl.textContent = "";

      const email = el("admin-email").value.trim();
      const password = el("admin-password").value;
      const btn = el("admin-login-submit");
      btn.disabled = true;
      btn.textContent = "Signing in...";

      try {
        const res = await apiRequest("/api/admin/login", {
          method: "POST",
          body: JSON.stringify({ email, password }),
        });
        el("admin-password").value = "";
        showAdminApp(res.admin, res.csrf_token);
        showToast(`Welcome back, ${res.admin.full_name}`, "success");
      } catch (err) {
        errEl.textContent = err.message || "Login failed.";
        errEl.classList.add("show");
      } finally {
        btn.disabled = false;
        btn.textContent = "Sign In to Admin Panel";
      }
    });

    // Sidebar navigation + shortcuts
    document.addEventListener("click", (e) => {
      const navBtn = e.target.closest(".admin-nav-btn[data-page]");
      if (navBtn) {
        switchPage(navBtn.dataset.page);
        return;
      }
      const gotoBtn = e.target.closest("[data-goto]");
      if (gotoBtn) {
        switchPage(gotoBtn.dataset.goto);
      }
    });

    el("admin-menu-btn")?.addEventListener("click", () => setMobileMenu(true));
    el("admin-drawer-close")?.addEventListener("click", () => setMobileMenu(false));
    el("admin-sidebar-backdrop")?.addEventListener("click", () => setMobileMenu(false));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        setMobileMenu(false);
        const confirmModal = el("admin-confirm-modal");
        if (confirmModal && confirmModal.classList.contains("open")) {
          el("confirm-cancel-btn")?.click();
          return;
        }
        [
          ["product-modal", closeProductModal],
          ["bill-modal", closeBillModal],
          ["membership-modal", closeAddMembershipModal],
          ["extend-modal", closeExtendRenewModal],
          ["demo-modal", closeAddDemoModal],
          ["convert-demo-modal", closeConvertDemoModal],
          ["member-detail-modal", closeMemberDetailModal],
        ].forEach(([id, fn]) => {
          if (el(id)?.classList.contains("open")) fn();
        });
      }
    });

    // Click backdrop to close work modals safely
    [
      ["product-modal", closeProductModal],
      ["bill-modal", closeBillModal],
      ["membership-modal", closeAddMembershipModal],
      ["extend-modal", closeExtendRenewModal],
      ["demo-modal", closeAddDemoModal],
      ["convert-demo-modal", closeConvertDemoModal],
      ["member-detail-modal", closeMemberDetailModal],
    ].forEach(([id, fn]) => {
      el(id)?.addEventListener("click", (e) => {
        if (e.target === el(id)) fn();
      });
    });

    el("admin-refresh-btn")?.addEventListener("click", () => {
      state.apiCache.clear();
      if (state.activePage === "dashboard") loadDashboard();
      else if (state.activePage === "checkin") loadCheckinDesk();
      else if (state.activePage === "shop") loadProducts();
      else if (state.activePage === "orders") loadOrders();
      else if (state.activePage === "memberships") loadMemberships();
      else if (state.activePage === "classes") loadClassesAdmin();
      else if (state.activePage === "coupons") loadCouponsAdmin();
      else if (state.activePage === "inquiries") loadInquiriesAdmin();
      else if (state.activePage === "support") loadSupportAdmin();
      else if (state.activePage === "reviews") loadReviewsAdmin();
      else if (state.activePage === "demo-users") loadDemoUsers();
      else if (state.activePage === "members") loadMembers();
      else if (state.activePage === "favorites") loadUserOrdersFavorites(state.activeFavUserId);
      else if (state.activePage === "editor") loadWebsiteEditor();
      else if (state.activePage === "settings") loadSettings();
      else if (state.activePage === "activity") loadActivityLog();
    });

    // Shop Manager controls
    el("add-product-btn")?.addEventListener("click", () => openProductModal(null));
    el("product-modal-close")?.addEventListener("click", closeProductModal);
    el("product-cancel-btn")?.addEventListener("click", closeProductModal);
    el("shop-search")?.addEventListener("input", debounce(loadProducts, 140));
    el("shop-cat-filter")?.addEventListener("change", loadProducts);
    el("shop-vis-filter")?.addEventListener("change", loadProducts);

    el("product-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = el("product-form-error");
      errEl.classList.remove("show");
      errEl.textContent = "";

      const pid = el("prod-id").value.trim();
      const payload = {
        name: el("prod-name").value.trim(),
        category: el("prod-category").value.trim(),
        price: Number(el("prod-price").value),
        weight_grams: Number(el("prod-weight").value || 0),
        stock: Number(el("prod-stock").value || 0),
        popularity: Number(el("prod-popularity").value || 50),
        badge: el("prod-badge").value.trim(),
        image: el("prod-image").value.trim(),
        variants: el("prod-variants").value,
        description: el("prod-description").value.trim(),
        is_visible: el("prod-visible").checked,
      };
      const saveBtn = el("product-save-btn");
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving...";
      try {
        let res;
        if (pid) {
          res = await apiRequest(`/api/admin/products/${encodeURIComponent(pid)}`, {
            method: "PUT",
            body: JSON.stringify(payload),
          });
          showToast("Product updated!", "success");
        } else {
          res = await apiRequest("/api/admin/products", {
            method: "POST",
            body: JSON.stringify(payload),
          });
          showToast("Product added to shop!", "success");
        }
        broadcastLiveSync("products_updated", null, res?.live_version || null);
        closeProductModal();
        loadProducts();
      } catch (err) {
        errEl.textContent = err.message || "Could not save product.";
        errEl.classList.add("show");
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = "Save Product";
      }
    });

    // Orders and Bills controls
    el("orders-search")?.addEventListener("input", debounce(loadOrders, 140));
    el("orders-status-filter")?.addEventListener("change", loadOrders);
    el("orders-date-filter")?.addEventListener("change", loadOrders);
    el("orders-customer-filter")?.addEventListener("input", debounce(loadOrders, 140));
    el("orders-clear-btn")?.addEventListener("click", () => {
      el("orders-search").value = "";
      el("orders-status-filter").value = "All";
      el("orders-date-filter").value = "";
      el("orders-customer-filter").value = "";
      loadOrders();
    });

    el("bill-modal-close")?.addEventListener("click", closeBillModal);
    el("bill-save-status-btn")?.addEventListener("click", async () => {
      if (!state.activeBillCode) return;
      await updateOrderStatus(
        state.activeBillCode,
        el("bill-status-select").value,
        el("bill-pay-select").value
      );
      openBillModal(state.activeBillCode);
    });
    el("bill-print-btn")?.addEventListener("click", () => {
      document.body.classList.add("admin-printing");
      window.print();
      setTimeout(() => document.body.classList.remove("admin-printing"), 400);
    });

    // Membership Records controls (Phase 3)
    el("mem-search")?.addEventListener("input", debounce(loadMemberships, 140));
    el("mem-status-filter")?.addEventListener("change", loadMemberships);
    el("mem-clear-btn")?.addEventListener("click", () => {
      el("mem-search").value = "";
      el("mem-status-filter").value = "all";
      loadMemberships();
    });
    el("add-membership-btn")?.addEventListener("click", openAddMembershipModal);
    el("membership-modal-close")?.addEventListener("click", closeAddMembershipModal);
    el("membership-cancel-btn")?.addEventListener("click", closeAddMembershipModal);
    const syncMemAmount = () => {
      el("mem-amount").value = defaultPlanAmount(el("mem-plan").value, el("mem-cycle").value);
    };
    el("mem-plan")?.addEventListener("change", syncMemAmount);
    el("mem-cycle")?.addEventListener("change", syncMemAmount);

    el("membership-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = el("membership-form-error");
      errEl.classList.remove("show");
      errEl.textContent = "";
      const btn = el("membership-save-btn");
      btn.disabled = true;
      btn.textContent = "Saving...";
      const memId = (el("mem-id")?.value || "").trim();
      const payload = {
        customer_name: el("mem-name").value.trim(),
        email: el("mem-email").value.trim(),
        phone: el("mem-phone").value.trim(),
        plan_id: el("mem-plan").value,
        billing_cycle: el("mem-cycle").value,
        amount_paid: Number(el("mem-amount").value || 0),
        start_date: el("mem-start").value,
        end_date: el("mem-end").value,
      };
      try {
        if (memId) {
          await apiRequest(`/api/admin/memberships/${encodeURIComponent(memId)}`, {
            method: "PUT",
            body: JSON.stringify({
              action: "edit",
              ...payload,
              status: el("mem-status")?.value || "active",
            }),
          });
          showToast("Membership updated!", "success");
        } else {
          await apiRequest("/api/admin/memberships", {
            method: "POST",
            body: JSON.stringify(payload),
          });
          showToast("Membership added!", "success");
        }
        closeAddMembershipModal();
        loadMemberships();
      } catch (err) {
        errEl.textContent = err.message || "Could not save membership.";
        errEl.classList.add("show");
      } finally {
        btn.disabled = false;
        btn.textContent = "Save Membership";
      }
    });

    el("extend-modal-close")?.addEventListener("click", closeExtendRenewModal);
    el("extend-cancel-btn")?.addEventListener("click", closeExtendRenewModal);
    const syncRenewAmount = () => {
      el("renew-amount").value = defaultPlanAmount(el("renew-plan").value, el("renew-cycle").value);
    };
    el("renew-plan")?.addEventListener("change", syncRenewAmount);
    el("renew-cycle")?.addEventListener("change", syncRenewAmount);

    el("extend-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = el("extend-form-error");
      errEl.classList.remove("show");
      errEl.textContent = "";
      const memId = el("extend-mem-id").value;
      const mode = el("extend-mode").value;
      const payload =
        mode === "renew"
          ? {
              action: "renew",
              plan_id: el("renew-plan").value,
              billing_cycle: el("renew-cycle").value,
              amount_paid: Number(el("renew-amount").value || 0),
            }
          : {
              action: "extend",
              days: Number(el("extend-days").value || 30),
            };
      try {
        await apiRequest(`/api/admin/memberships/${encodeURIComponent(memId)}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        showToast(mode === "renew" ? "Membership renewed!" : "Membership extended!", "success");
        closeExtendRenewModal();
        loadMemberships();
      } catch (err) {
        errEl.textContent = err.message || "Could not update membership.";
        errEl.classList.add("show");
      }
    });

    // Demo / Trial Users controls (Phase 3)
    el("demo-search")?.addEventListener("input", debounce(loadDemoUsers, 140));
    el("demo-status-filter")?.addEventListener("change", loadDemoUsers);
    el("demo-clear-btn")?.addEventListener("click", () => {
      el("demo-search").value = "";
      el("demo-status-filter").value = "all";
      loadDemoUsers();
    });
    el("add-demo-btn")?.addEventListener("click", openAddDemoModal);
    el("demo-modal-close")?.addEventListener("click", closeAddDemoModal);
    el("demo-cancel-btn")?.addEventListener("click", closeAddDemoModal);

    el("demo-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = el("demo-form-error");
      errEl.classList.remove("show");
      errEl.textContent = "";
      const btn = el("demo-save-btn");
      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        await apiRequest("/api/admin/demo-users", {
          method: "POST",
          body: JSON.stringify({
            name: el("demo-name").value.trim(),
            email: el("demo-email").value.trim(),
            phone: el("demo-phone").value.trim(),
            start_date: el("demo-start").value,
            end_date: el("demo-end").value,
            notes: el("demo-notes").value.trim(),
          }),
        });
        showToast("Demo user saved!", "success");
        closeAddDemoModal();
        loadDemoUsers();
      } catch (err) {
        errEl.textContent = err.message || "Could not save demo user.";
        errEl.classList.add("show");
      } finally {
        btn.disabled = false;
        btn.textContent = "Save Demo User";
      }
    });

    el("convert-modal-close")?.addEventListener("click", closeConvertDemoModal);
    el("convert-cancel-btn")?.addEventListener("click", closeConvertDemoModal);
    const syncConvertAmount = () => {
      el("convert-amount").value = defaultPlanAmount(el("convert-plan").value, el("convert-cycle").value);
    };
    el("convert-plan")?.addEventListener("change", syncConvertAmount);
    el("convert-cycle")?.addEventListener("change", syncConvertAmount);

    el("convert-demo-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = el("convert-form-error");
      errEl.classList.remove("show");
      errEl.textContent = "";
      const did = el("convert-demo-id").value;
      const btn = el("convert-save-btn");
      btn.disabled = true;
      btn.textContent = "Converting...";
      try {
        await apiRequest(`/api/admin/demo-users/${encodeURIComponent(did)}/convert`, {
          method: "POST",
          body: JSON.stringify({
            email: el("convert-email").value.trim(),
            phone: el("convert-phone").value.trim(),
            plan_id: el("convert-plan").value,
            billing_cycle: el("convert-cycle").value,
            amount_paid: Number(el("convert-amount").value || 0),
          }),
        });
        showToast("Converted to active member!", "success");
        closeConvertDemoModal();
        loadDemoUsers();
      } catch (err) {
        errEl.textContent = err.message || "Could not convert demo user.";
        errEl.classList.add("show");
      } finally {
        btn.disabled = false;
        btn.textContent = "Convert to Member";
      }
    });

    // Members and Profiles controls (Phase 4)
    el("members-search")?.addEventListener("input", debounce(loadMembers, 140));
    el("members-status-filter")?.addEventListener("change", loadMembers);
    el("members-clear-btn")?.addEventListener("click", () => {
      el("members-search").value = "";
      el("members-status-filter").value = "all";
      loadMembers();
    });
    el("md-modal-close")?.addEventListener("click", closeMemberDetailModal);
    el("md-cancel-btn")?.addEventListener("click", closeMemberDetailModal);
    document.querySelectorAll("[data-md-tab]").forEach((btn) => {
      btn.addEventListener("click", () => setMemberModalTab(btn.dataset.mdTab));
    });

    el("md-profile-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = el("md-form-error");
      errEl.classList.remove("show");
      errEl.textContent = "";
      const uid = el("md-user-id").value;
      const btn = el("md-save-btn");
      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        const updated = await apiRequest(`/api/admin/members/${encodeURIComponent(uid)}`, {
          method: "PUT",
          body: JSON.stringify({
            action: "edit",
            full_name: el("md-name").value.trim(),
            email: el("md-email").value.trim(),
            phone: el("md-phone").value.trim(),
            avatar_url: el("md-avatar-url").value.trim(),
            plan_id: el("md-plan").value,
            billing_cycle: el("md-cycle").value,
            fitness_goal: el("md-goal").value.trim(),
            experience_level: el("md-level").value,
            age: Number(el("md-age").value || 26),
            height_cm: Number(el("md-height").value || 175),
            weight_kg: Number(el("md-weight").value || 75),
            target_weight_kg: Number(el("md-target-weight").value || 72),
            emergency_contact: el("md-emergency").value.trim(),
            bio: el("md-bio").value.trim(),
            admin_notes: el("md-notes").value.trim(),
          }),
        });
        state.activeMemberDetail = updated;
        populateMemberDetailModal(updated);
        showToast("Member profile saved!", "success");
        loadMembers();
      } catch (err) {
        errEl.textContent = err.message || "Could not save profile.";
        errEl.classList.add("show");
      } finally {
        btn.disabled = false;
        btn.textContent = "Save Changes";
      }
    });

    el("md-block-btn")?.addEventListener("click", async () => {
      const u = state.activeMemberDetail?.user;
      if (!u) return;
      const ok = await confirmAction(
        "Are you sure?",
        u.is_blocked
          ? `Unblock ${u.full_name}? They will be allowed to log in again.`
          : `Block ${u.full_name}? This ends their active sessions and stops logins.`
      );
      if (!ok) return;
      try {
        const updated = await apiRequest(`/api/admin/members/${encodeURIComponent(u.id)}`, {
          method: "PUT",
          body: JSON.stringify({ action: u.is_blocked ? "unblock" : "block" }),
        });
        state.activeMemberDetail = updated;
        populateMemberDetailModal(updated);
        showToast(u.is_blocked ? "Member unblocked." : "Member blocked.", "info");
        loadMembers();
      } catch (err) {
        showToast(err.message || "Could not update block status.", "error");
      }
    });

    el("md-reset-profile-btn")?.addEventListener("click", async () => {
      const u = state.activeMemberDetail?.user;
      if (!u) return;
      const ok = await confirmAction(
        "Are you sure?",
        `Reset ${u.full_name}'s bio, fitness metrics, phone, photo, and notes back to defaults?`
      );
      if (!ok) return;
      try {
        const updated = await apiRequest(`/api/admin/members/${encodeURIComponent(u.id)}`, {
          method: "PUT",
          body: JSON.stringify({ action: "reset_profile" }),
        });
        state.activeMemberDetail = updated;
        populateMemberDetailModal(updated);
        showToast("Member profile reset to defaults.", "info");
        loadMembers();
      } catch (err) {
        showToast(err.message || "Could not reset profile.", "error");
      }
    });

    el("md-fill-week-btn")?.addEventListener("click", async () => {
      const u = state.activeMemberDetail?.user;
      if (!u) return;
      await runMemberStreakAction(u.id, { action: "fill_missed_week" }, `Filled skipped days in the last 7 days for ${u.full_name}!`);
    });

    el("md-add-checkin-btn")?.addEventListener("click", async () => {
      const u = state.activeMemberDetail?.user;
      if (!u) return;
      const dStr = el("md-checkin-date").value || todayIsoLocal();
      await runMemberStreakAction(u.id, { action: "add_checkin", checkin_date: dStr }, `Check-in added for ${dStr}!`);
    });

    el("md-fix-streak-btn")?.addEventListener("click", async () => {
      const u = state.activeMemberDetail?.user;
      if (!u) return;
      const daysVal = Number(el("md-fix-streak-val").value || 0);
      const ok = await confirmAction(
        "Are you sure?",
        `Fix ${u.full_name}'s active streak to ${daysVal} consecutive days? This adjusts their recent check-in dates.`
      );
      if (!ok) return;
      await runMemberStreakAction(u.id, { action: "fix", streak_days: daysVal }, `Streak set to ${daysVal} days!`);
    });

    el("md-reset-streak-btn")?.addEventListener("click", async () => {
      const u = state.activeMemberDetail?.user;
      if (!u) return;
      const ok = await confirmAction(
        "Are you sure?",
        `Reset ${u.full_name}'s entire streak and clear all check-in history?`
      );
      if (!ok) return;
      await runMemberStreakAction(u.id, { action: "reset" }, "Streak reset to 0.");
    });

    // User Orders & Favorites controls (Phase 4)
    el("fav-user-select")?.addEventListener("change", (e) => {
      const uid = Number(e.target.value);
      state.activeFavUserId = uid;
      loadUserOrdersFavorites(uid);
    });
    el("fav-open-profile-btn")?.addEventListener("click", () => {
      if (state.activeFavUserId) openMemberDetailModal(state.activeFavUserId, "profile");
    });
    document.querySelectorAll("[data-fav-tab]").forEach((btn) => {
      btn.addEventListener("click", () => setFavTab(btn.dataset.favTab));
    });
    el("fav-add-btn")?.addEventListener("click", async () => {
      const uid = state.activeFavUserId;
      const pid = el("fav-add-product-select")?.value;
      if (!uid || !pid) return;
      try {
        await apiRequest(`/api/admin/members/${encodeURIComponent(uid)}/favorites`, {
          method: "POST",
          body: JSON.stringify({ action: "add", product_id: pid }),
        });
        showToast("Added item to user's favorites!", "success");
        setFavTab("favorites");
        loadUserOrdersFavorites(uid);
      } catch (err) {
        showToast(err.message || "Could not add favorite.", "error");
      }
    });

    // Website Editor controls (Phase 5 + Instant Live Sync)
    async function saveWebsiteEditorNow(isAutoLive = false) {
      const btn = el("ed-save-btn");
      if (!isAutoLive && btn) {
        btn.disabled = true;
        btn.textContent = "Saving...";
      }
      try {
        const payload = collectWebsiteEditorContent();
        const res = await apiRequest("/api/admin/website", {
          method: "PUT",
          body: JSON.stringify({ action: "save", content: payload, live_auto: Boolean(isAutoLive) }),
        });
        state.siteContent = res.content;
        try {
          localStorage.removeItem("ironforge_editor_preview");
        } catch (_) {}
        broadcastLiveSync("website_content", res.content, res.live_version || null);
        if (!isAutoLive) {
          showToast("Website changes saved and live!", "success");
        }
      } catch (err) {
        if (!isAutoLive) {
          showToast(err.message || "Could not save website changes.", "error");
        }
      } finally {
        if (!isAutoLive && btn) {
          btn.disabled = false;
          btn.textContent = "Save Website Changes";
        }
      }
    }

    const debouncedLiveEditorSave = debounce(() => {
      if (el("ed-live-sync")?.checked && state.activePage === "editor") {
        saveWebsiteEditorNow(true);
      }
    }, 320);

    el("website-editor-form")?.addEventListener("input", debouncedLiveEditorSave);
    el("website-editor-form")?.addEventListener("change", () => {
      if (el("ed-live-sync")?.checked && state.activePage === "editor") {
        saveWebsiteEditorNow(true);
      }
    });

    el("ed-save-btn")?.addEventListener("click", () => saveWebsiteEditorNow(false));

    el("ed-preview-btn")?.addEventListener("click", () => {
      try {
        const draft = collectWebsiteEditorContent();
        localStorage.setItem("ironforge_editor_preview", JSON.stringify(draft));
      } catch (_) {}
      window.open("index.html?preview=1", "_blank", "noopener");
    });

    el("ed-reset-btn")?.addEventListener("click", async () => {
      const ok = await confirmAction(
        "Are you sure?",
        "Reset all Website Editor headings, colors, plans, and footer back to original defaults?"
      );
      if (!ok) return;
      try {
        const res = await apiRequest("/api/admin/website", {
          method: "PUT",
          body: JSON.stringify({ action: "reset" }),
        });
        state.siteContent = res.content;
        populateWebsiteEditor(res.content);
        try {
          localStorage.removeItem("ironforge_editor_preview");
        } catch (_) {}
        broadcastLiveSync("website_content", res.content, res.live_version || null);
        showToast("Website reset to defaults!", "info");
      } catch (err) {
        showToast(err.message || "Could not reset website content.", "error");
      }
    });

    // Settings controls (Owner Only — Phase 5)
    el("settings-business-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = el("set-biz-save-btn");
      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        await apiRequest("/api/admin/settings/business", {
          method: "PUT",
          body: JSON.stringify({
            name: el("set-biz-name").value.trim(),
            gst_number: el("set-biz-gst").value.trim(),
            phone: el("set-biz-phone").value.trim(),
            email: el("set-biz-email").value.trim(),
            tax_percent: Number(el("set-biz-tax").value || 0),
            address: el("set-biz-address").value.trim(),
          }),
        });
        showToast("Business bill details saved!", "success");
      } catch (err) {
        showToast(err.message || "Could not save business settings.", "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "Save Business Details";
      }
    });

    el("settings-add-admin-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = el("new-admin-submit-btn");
      btn.disabled = true;
      btn.textContent = "Adding...";
      try {
        await apiRequest("/api/admin/settings/admins", {
          method: "POST",
          body: JSON.stringify({
            full_name: el("new-admin-name").value.trim(),
            email: el("new-admin-email").value.trim(),
            password: el("new-admin-password").value,
            role: el("new-admin-role").value,
          }),
        });
        e.target.reset();
        showToast("New admin account created!", "success");
        loadSettings();
      } catch (err) {
        showToast(err.message || "Could not create admin.", "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "+ Add Admin";
      }
    });

    // Activity Log controls (Phase 5)
    el("act-search")?.addEventListener("input", debounce(loadActivityLog, 140));
    el("act-role-filter")?.addEventListener("change", loadActivityLog);
    el("act-clear-btn")?.addEventListener("click", () => {
      el("act-search").value = "";
      el("act-role-filter").value = "all";
      loadActivityLog();
    });

    // Maintenance Mode Toggle (Settings)
    el("set-maint-toggle-btn")?.addEventListener("click", async () => {
      const nextState = !state.maintenanceMode;
      const ok = await confirmAction(
        "Are you sure?",
        nextState
          ? "Turn ON Maintenance Mode? Public visitors will see the 503 Maintenance page while you finish updates."
          : "Turn OFF Maintenance Mode and reopen the website to all visitors?"
      );
      if (!ok) return;
      try {
        const res = await apiRequest("/api/admin/settings/maintenance", {
          method: "PUT",
          body: JSON.stringify({ enabled: nextState }),
        });
        state.maintenanceMode = Boolean(res.maintenance_mode);
        showToast(state.maintenanceMode ? "Maintenance Mode enabled." : "Website is live again!", "success");
        loadSettings();
      } catch (err) {
        showToast(err.message || "Could not update maintenance mode.", "error");
      }
    });

    // Front-Desk Quick Check-In controls
    el("desk-checkin-input")?.addEventListener("input", debounce(searchCheckinCandidates, 160));
    el("desk-checkin-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const lookup = el("desk-checkin-input")?.value.trim();
      if (!lookup) return;
      performDeskCheckin({ lookup });
    });
    el("desk-refresh-btn")?.addEventListener("click", loadCheckinDesk);

    // Classes & Bookings controls
    el("classes-search")?.addEventListener("input", debounce(renderClassesTable, 120));
    el("classes-cat-filter")?.addEventListener("change", renderClassesTable);
    el("add-class-btn")?.addEventListener("click", () => openClassModal(null));
    el("class-modal-close")?.addEventListener("click", closeClassModal);
    el("class-cancel-btn")?.addEventListener("click", closeClassModal);
    el("roster-modal-close")?.addEventListener("click", closeRosterModal);
    el("class-modal")?.addEventListener("click", (e) => {
      if (e.target === el("class-modal")) closeClassModal();
    });
    el("class-roster-modal")?.addEventListener("click", (e) => {
      if (e.target === el("class-roster-modal")) closeRosterModal();
    });
    el("class-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const cid = el("cls-id").value.trim();
      const payload = {
        title: el("cls-title").value.trim(),
        category: el("cls-category").value,
        day_of_week: el("cls-day").value,
        time_slot: el("cls-time").value.trim(),
        duration: el("cls-duration").value.trim(),
        coach: el("cls-coach").value.trim(),
        capacity: Number(el("cls-capacity").value || 16),
        location: el("cls-location").value.trim(),
      };
      try {
        await apiRequest(cid ? `/api/admin/classes/${encodeURIComponent(cid)}` : "/api/admin/classes", {
          method: cid ? "PUT" : "POST",
          body: JSON.stringify(payload),
        });
        broadcastLiveSync("website_content");
        closeClassModal();
        showToast(cid ? "Class updated!" : "New class added!", "success");
        loadClassesAdmin();
      } catch (err) {
        const errBox = el("class-form-error");
        if (errBox) {
          errBox.textContent = err.message || "Could not save class.";
          errBox.classList.add("show");
        }
      }
    });

    // Promo Codes controls
    el("add-coupon-btn")?.addEventListener("click", () => openCouponModal(null));
    el("coupon-modal-close")?.addEventListener("click", closeCouponModal);
    el("coupon-cancel-btn")?.addEventListener("click", closeCouponModal);
    el("coupon-modal")?.addEventListener("click", (e) => {
      if (e.target === el("coupon-modal")) closeCouponModal();
    });
    el("coupon-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const mode = el("cpn-mode").value;
      const code = el("cpn-code").value.trim().toUpperCase();
      const payload = {
        code,
        title: el("cpn-title").value.trim(),
        discount_type: el("cpn-type").value,
        value: Number(el("cpn-value").value || 0),
        min_order: Number(el("cpn-min").value || 0),
        category_filter: el("cpn-cat").value,
        is_active: el("cpn-active").checked,
      };
      try {
        await apiRequest(mode === "edit" ? `/api/admin/coupons/${encodeURIComponent(code)}` : "/api/admin/coupons", {
          method: mode === "edit" ? "PUT" : "POST",
          body: JSON.stringify(payload),
        });
        closeCouponModal();
        showToast(mode === "edit" ? "Promo code updated!" : "Promo code created!", "success");
        loadCouponsAdmin();
      } catch (err) {
        const errBox = el("coupon-form-error");
        if (errBox) {
          errBox.textContent = err.message || "Could not save promo code.";
          errBox.classList.add("show");
        }
      }
    });

    // Inquiries controls
    el("inq-search")?.addEventListener("input", debounce(loadInquiriesAdmin, 150));
    el("inq-status-filter")?.addEventListener("change", loadInquiriesAdmin);
    el("inq-modal-close")?.addEventListener("click", closeInquiryModal);
    el("inq-cancel-btn")?.addEventListener("click", closeInquiryModal);
    el("inquiry-modal")?.addEventListener("click", (e) => {
      if (e.target === el("inquiry-modal")) closeInquiryModal();
    });
    el("inquiry-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const iid = el("inq-id").value;
      try {
        await apiRequest(`/api/admin/inquiries/${encodeURIComponent(iid)}`, {
          method: "PUT",
          body: JSON.stringify({
            status: el("inq-status").value,
            admin_note: el("inq-note").value.trim(),
          }),
        });
        closeInquiryModal();
        showToast("Inquiry note saved!", "success");
        loadInquiriesAdmin();
      } catch (err) {
        showToast(err.message || "Could not update inquiry.", "error");
      }
    });

    // Reviews Moderation controls
    el("rev-search")?.addEventListener("input", debounce(loadReviewsAdmin, 150));
    el("rev-filter")?.addEventListener("change", loadReviewsAdmin);
    el("rev-modal-close")?.addEventListener("click", closeReviewReplyModal);
    el("rev-cancel-btn")?.addEventListener("click", closeReviewReplyModal);
    el("review-reply-modal")?.addEventListener("click", (e) => {
      if (e.target === el("review-reply-modal")) closeReviewReplyModal();
    });
    el("review-reply-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const rid = el("rev-id").value;
      try {
        await apiRequest(`/api/admin/reviews/${encodeURIComponent(rid)}`, {
          method: "PUT",
          body: JSON.stringify({
            is_hidden: el("rev-hidden-flag").value === "1",
            admin_reply: el("rev-reply-text").value.trim(),
          }),
        });
        broadcastLiveSync("products_updated");
        closeReviewReplyModal();
        showToast("Store reply saved!", "success");
        loadReviewsAdmin();
      } catch (err) {
        showToast(err.message || "Could not save reply.", "error");
      }
    });

    // Customer Support Tickets controls
    el("sup-admin-search")?.addEventListener("input", debounce(loadSupportAdmin, 150));
    el("sup-admin-status")?.addEventListener("change", loadSupportAdmin);
    el("sup-admin-modal-close")?.addEventListener("click", closeSupportReplyModal);
    el("sup-admin-cancel-btn")?.addEventListener("click", closeSupportReplyModal);
    el("support-reply-modal")?.addEventListener("click", (e) => {
      if (e.target === el("support-reply-modal")) closeSupportReplyModal();
    });
    el("support-reply-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = el("sup-admin-code").value;
      try {
        await apiRequest(`/api/admin/support/${encodeURIComponent(code)}`, {
          method: "PUT",
          body: JSON.stringify({
            status: el("sup-admin-reply-status").value,
            admin_reply: el("sup-admin-reply-text").value.trim(),
          }),
        });
        closeSupportReplyModal();
        showToast(`Ticket ${code} updated!`, "success");
        loadSupportAdmin();
      } catch (err) {
        showToast(err.message || "Could not update support ticket.", "error");
      }
    });

    // Separate Excel Report Downloads & Backup (Phase 6)
    el("download-backup-btn")?.addEventListener("click", (e) => {
      downloadBlobWithAuth("/api/admin/backup", "ironforge_backup.db", e.currentTarget);
    });

    el("act-export-btn")?.addEventListener("click", (e) => {
      const q = encodeURIComponent(el("act-search")?.value.trim() || "");
      const role = encodeURIComponent(el("act-role-filter")?.value || "all");
      downloadBlobWithAuth(`/api/admin/export/activity.xlsx?q=${q}&role=${role}`, "akailift_activity.xlsx", e.currentTarget);
    });

    el("rep-orders-btn")?.addEventListener("click", (e) => {
      const st = encodeURIComponent(el("rep-orders-status")?.value || "All");
      downloadBlobWithAuth(`/api/admin/export/orders.xlsx?status=${st}`, "akailift_orders.xlsx", e.currentTarget);
    });

    el("rep-revenue-btn")?.addEventListener("click", (e) => {
      downloadBlobWithAuth("/api/admin/export/revenue.xlsx", "akailift_revenue.xlsx", e.currentTarget);
    });

    el("rep-mem-btn")?.addEventListener("click", (e) => {
      const st = encodeURIComponent(el("rep-mem-status")?.value || "all");
      downloadBlobWithAuth(`/api/admin/export/memberships.xlsx?status=${st}`, "akailift_memberships.xlsx", e.currentTarget);
    });

    el("rep-demo-btn")?.addEventListener("click", (e) => {
      const st = encodeURIComponent(el("rep-demo-status")?.value || "all");
      downloadBlobWithAuth(`/api/admin/export/demo-users.xlsx?status=${st}`, "akailift_demo_users.xlsx", e.currentTarget);
    });

    el("rep-members-btn")?.addEventListener("click", (e) => {
      const st = encodeURIComponent(el("rep-members-status")?.value || "all");
      downloadBlobWithAuth(`/api/admin/export/members.xlsx?status=${st}`, "akailift_members.xlsx", e.currentTarget);
    });

    el("rep-products-btn")?.addEventListener("click", (e) => {
      const cat = encodeURIComponent(el("rep-products-cat")?.value || "All");
      downloadBlobWithAuth(`/api/admin/export/products.xlsx?category=${cat}`, "akailift_products.xlsx", e.currentTarget);
    });

    el("rep-favorites-btn")?.addEventListener("click", (e) => {
      downloadBlobWithAuth("/api/admin/export/favorites.xlsx", "akailift_favorites.xlsx", e.currentTarget);
    });

    el("rep-activity-btn")?.addEventListener("click", (e) => {
      const role = encodeURIComponent(el("rep-activity-role")?.value || "all");
      downloadBlobWithAuth(`/api/admin/export/activity.xlsx?role=${role}`, "akailift_activity.xlsx", e.currentTarget);
    });

    el("shop-export-btn")?.addEventListener("click", (e) => {
      const q = encodeURIComponent(el("shop-search")?.value.trim() || "");
      const cat = encodeURIComponent(el("shop-cat-filter")?.value || "All");
      const vis = encodeURIComponent(el("shop-vis-filter")?.value || "all");
      downloadBlobWithAuth(`/api/admin/export/products.xlsx?q=${q}&category=${cat}&visible=${vis}`, "akailift_products.xlsx", e.currentTarget);
    });

    el("orders-export-btn")?.addEventListener("click", (e) => {
      const q = encodeURIComponent(el("orders-search")?.value.trim() || "");
      const st = encodeURIComponent(el("orders-status-filter")?.value || "All");
      const dt = encodeURIComponent(el("orders-date-filter")?.value || "");
      const cust = encodeURIComponent(el("orders-customer-filter")?.value.trim() || "");
      downloadBlobWithAuth(`/api/admin/export/orders.xlsx?q=${q}&status=${st}&date=${dt}&customer=${cust}`, "akailift_orders.xlsx", e.currentTarget);
    });

    el("mem-export-btn")?.addEventListener("click", (e) => {
      const q = encodeURIComponent(el("mem-search")?.value.trim() || "");
      const st = encodeURIComponent(el("mem-status-filter")?.value || "all");
      downloadBlobWithAuth(`/api/admin/export/memberships.xlsx?q=${q}&status=${st}`, "akailift_memberships.xlsx", e.currentTarget);
    });

    el("demo-export-btn")?.addEventListener("click", (e) => {
      const q = encodeURIComponent(el("demo-search")?.value.trim() || "");
      const st = encodeURIComponent(el("demo-status-filter")?.value || "all");
      downloadBlobWithAuth(`/api/admin/export/demo-users.xlsx?q=${q}&status=${st}`, "akailift_demo_users.xlsx", e.currentTarget);
    });

    el("members-export-btn")?.addEventListener("click", (e) => {
      const q = encodeURIComponent(el("members-search")?.value.trim() || "");
      const st = encodeURIComponent(el("members-status-filter")?.value || "all");
      downloadBlobWithAuth(`/api/admin/export/members.xlsx?q=${q}&status=${st}`, "akailift_members.xlsx", e.currentTarget);
    });

    el("fav-export-btn")?.addEventListener("click", (e) => {
      const uid = encodeURIComponent(state.activeFavUserId || "");
      const endpoint = state.activeFavTab === "favorites" ? "favorites.xlsx" : "orders.xlsx";
      downloadBlobWithAuth(`/api/admin/export/${endpoint}?user_id=${uid}`, `ironforge_${state.activeFavTab}.xlsx`, e.currentTarget);
    });

    el("admin-logout-btn")?.addEventListener("click", handleLogout);
    el("admin-mobile-logout")?.addEventListener("click", handleLogout);

    // Phone / Tablet Standalone App Modal + Desktop Install Prompt
    let deferredInstallPrompt = null;
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      const instBtn = el("install-admin-app-btn");
      if (instBtn) instBtn.hidden = false;
    });

    el("install-admin-app-btn")?.addEventListener("click", async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      try {
        await deferredInstallPrompt.userChoice;
      } catch (_) {}
      deferredInstallPrompt = null;
      const instBtn = el("install-admin-app-btn");
      if (instBtn) instBtn.hidden = true;
    });

    function closePhoneAppModal() {
      const m = el("phone-app-modal");
      if (!m) return;
      m.classList.remove("open");
      m.setAttribute("aria-hidden", "true");
    }

    el("open-phone-app-btn")?.addEventListener("click", async () => {
      const m = el("phone-app-modal");
      const urlInp = el("phone-app-url");
      if (!m) return;
      setMobileMenu(false);
      m.classList.add("open");
      m.setAttribute("aria-hidden", "false");
      if (urlInp) urlInp.value = "Detecting Wi-Fi URL...";
      try {
        const info = await apiRequest("/api/admin/network-info");
        if (urlInp) urlInp.value = info.phone_url || info.local_url || window.location.href;
      } catch (_) {
        if (urlInp) urlInp.value = window.location.href;
      }
    });

    el("phone-app-close")?.addEventListener("click", closePhoneAppModal);
    el("phone-app-done-btn")?.addEventListener("click", closePhoneAppModal);
    el("phone-app-modal")?.addEventListener("click", (e) => {
      if (e.target === el("phone-app-modal")) closePhoneAppModal();
    });
    el("phone-app-copy-btn")?.addEventListener("click", async () => {
      const urlInp = el("phone-app-url");
      if (!urlInp) return;
      try {
        await navigator.clipboard.writeText(urlInp.value);
        showToast("Admin phone link copied!", "success");
      } catch (_) {
        urlInp.select();
        document.execCommand("copy");
        showToast("Admin phone link copied!", "success");
      }
    });
  }

  function initAdminThemeToggle() {
    const sunSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
    const moonSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
    const apply = (mode) => {
      const dark = mode === "dark";
      if (dark) document.documentElement.setAttribute("data-theme", "dark");
      else document.documentElement.removeAttribute("data-theme");
      document.querySelectorAll(".theme-toggle-btn").forEach((btn) => {
        btn.innerHTML = dark ? sunSvg : moonSvg;
        btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
        btn.setAttribute("title", dark ? "Switch to Light Mode" : "Switch to Dark Mode");
      });
    };
    let saved = "light";
    try { saved = localStorage.getItem("ironforge_theme") === "dark" ? "dark" : "light"; } catch (_) {}
    apply(saved);
    document.querySelectorAll(".theme-toggle-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
        try { localStorage.setItem("ironforge_theme", next); } catch (_) {}
        apply(next);
      });
    });
  }

  async function boot() {
    initAdminThemeToggle();
    wireEvents();
    try {
      const session = await apiRequest("/api/admin/me");
      if (session?.admin) {
        showAdminApp(session.admin, session.csrf_token);
        return;
      }
    } catch (_) {}
    showLoginView();
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
