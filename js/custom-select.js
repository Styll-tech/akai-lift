/**
 * AKAI LIFT — Universal Themed Dropdown (<select>) Enhancer
 * Replaces the browser/OS default blue select popup with a sleek, theme-matched
 * rounded dropdown menu across Shop, Auth, Profile, Checkout, Modals, and Admin.
 */
(function (global) {
  if (global.__ironforgeCustomSelectInit) return;
  global.__ironforgeCustomSelectInit = true;

  let activeMenu = null;
  let activeTrigger = null;
  let activeSelect = null;
  let focusedOptIdx = -1;
  let protoPatched = false;
  let isEnhancing = false;

  function makeChevronSvg() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.4");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "ui-select-chevron");
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    poly.setAttribute("points", "6 9 12 15 18 9");
    svg.appendChild(poly);
    return svg;
  }

  function makeCheckSvg() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.6");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    poly.setAttribute("points", "20 6 9 17 4 12");
    svg.appendChild(poly);
    return svg;
  }

  function patchSelectPrototype() {
    if (protoPatched) return;
    protoPatched = true;
    const valDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
    if (valDesc && valDesc.configurable) {
      Object.defineProperty(HTMLSelectElement.prototype, "value", {
        configurable: true,
        get() {
          return valDesc.get.call(this);
        },
        set(next) {
          valDesc.set.call(this, next);
          if (typeof this._syncCustomSelect === "function") {
            this._syncCustomSelect();
          }
        },
      });
    }
    const idxDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex");
    if (idxDesc && idxDesc.configurable) {
      Object.defineProperty(HTMLSelectElement.prototype, "selectedIndex", {
        configurable: true,
        get() {
          return idxDesc.get.call(this);
        },
        set(next) {
          idxDesc.set.call(this, next);
          if (typeof this._syncCustomSelect === "function") {
            this._syncCustomSelect();
          }
        },
      });
    }
  }

  function closeMenu(returnFocus = false) {
    if (activeMenu) {
      activeMenu.remove();
      activeMenu = null;
    }
    if (activeTrigger) {
      activeTrigger.classList.remove("is-open");
      activeTrigger.setAttribute("aria-expanded", "false");
      if (returnFocus) activeTrigger.focus();
      activeTrigger = null;
    }
    activeSelect = null;
    focusedOptIdx = -1;
  }

  function getDisplayText(sel) {
    const opt = sel.options[sel.selectedIndex] || sel.options[0];
    return opt ? opt.textContent : "Select";
  }

  function getMenuOptionLabel(sel, opt) {
    if (sel.classList.contains("phone-country-select") && opt.title) {
      return opt.title;
    }
    return opt.textContent;
  }

  function openMenuForSelect(sel, trigger) {
    const wasSame = activeSelect === sel && activeMenu;
    closeMenu(false);
    if (wasSame || sel.disabled) return;

    const options = Array.from(sel.options || []);
    if (!options.length) return;

    const menu = document.createElement("div");
    menu.className = "ui-select-menu";
    menu.setAttribute("role", "listbox");

    const isPhone = sel.classList.contains("phone-country-select");
    const optionButtons = [];

    options.forEach((opt, idx) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "ui-select-option";
      item.setAttribute("role", "option");
      const isSelected = idx === sel.selectedIndex;
      item.setAttribute("aria-selected", isSelected ? "true" : "false");
      if (isSelected) {
        item.classList.add("is-selected");
        focusedOptIdx = idx;
      }
      if (opt.disabled) {
        item.disabled = true;
        item.classList.add("is-disabled");
      }

      const txtSpan = document.createElement("span");
      txtSpan.className = "ui-select-option-label";
      txtSpan.textContent = getMenuOptionLabel(sel, opt);
      item.appendChild(txtSpan);

      if (isSelected) {
        item.appendChild(makeCheckSvg());
      }

      item.addEventListener("click", (e) => {
        e.stopPropagation();
        if (opt.disabled) return;
        sel.selectedIndex = idx;
        sel.dispatchEvent(new Event("input", { bubbles: true }));
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        if (typeof sel._syncCustomSelect === "function") sel._syncCustomSelect();
        closeMenu(e.detail === 0);
      });

      optionButtons.push(item);
      menu.appendChild(item);
    });

    document.body.appendChild(menu);

    const rect = trigger.getBoundingClientRect();
    const minW = Math.max(rect.width, isPhone ? 236 : rect.width);
    const maxW = Math.min(window.innerWidth - 16, Math.max(minW, 340));
    menu.style.minWidth = `${minW}px`;
    menu.style.maxWidth = `${maxW}px`;

    const menuRect = menu.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const openUp = spaceBelow < Math.min(menuRect.height, 210) && spaceAbove > spaceBelow;
    const top = openUp
      ? Math.max(8, rect.top - menuRect.height - 6)
      : Math.min(window.innerHeight - menuRect.height - 8, rect.bottom + 6);
    const left = Math.min(window.innerWidth - menuRect.width - 8, Math.max(8, rect.left));

    menu.style.top = `${top}px`;
    menu.style.left = `${left}px`;
    menu.classList.add(openUp ? "is-open-up" : "is-open-down");

    const selectedBtn = optionButtons[sel.selectedIndex];
    if (selectedBtn && typeof selectedBtn.scrollIntoView === "function") {
      selectedBtn.scrollIntoView({ block: "nearest" });
    }

    activeMenu = menu;
    activeTrigger = trigger;
    activeSelect = sel;
    trigger.classList.add("is-open");
    trigger.setAttribute("aria-expanded", "true");
  }

  function enhanceSelect(sel) {
    if (!sel || sel.nodeType !== 1 || sel.tagName !== "SELECT") return;
    if (sel.multiple || sel.dataset.native === "1" || sel.dataset.customSelectReady === "1") return;
    if (!sel.parentNode) return;

    sel.dataset.customSelectReady = "1";
    const isPhone = sel.classList.contains("phone-country-select");
    const isAdminCompact = sel.classList.contains("admin-status-select");

    const wrap = document.createElement("div");
    wrap.className = "ui-select-wrap";
    if (isPhone) wrap.classList.add("ui-select-wrap-phone");
    if (isAdminCompact) wrap.classList.add("ui-select-wrap-compact");
    if (sel.style.maxWidth) wrap.style.maxWidth = sel.style.maxWidth;
    if (sel.style.width) wrap.style.width = sel.style.width;
    if (sel.style.minWidth) wrap.style.minWidth = sel.style.minWidth;

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "ui-select-trigger";
    if (sel.classList.contains("input") && !isPhone) trigger.classList.add("input");
    if (isPhone) trigger.classList.add("ui-select-trigger-phone");
    if (isAdminCompact) trigger.classList.add("ui-select-trigger-compact");
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    const ariaLbl = sel.getAttribute("aria-label");
    if (ariaLbl) trigger.setAttribute("aria-label", ariaLbl);

    const valSpan = document.createElement("span");
    valSpan.className = "ui-select-value";
    trigger.append(valSpan, makeChevronSvg());

    const syncTrigger = () => {
      valSpan.textContent = getDisplayText(sel);
      trigger.disabled = Boolean(sel.disabled);
      trigger.classList.toggle("is-disabled", Boolean(sel.disabled));
    };

    sel._syncCustomSelect = syncTrigger;
    sel.classList.add("ui-native-select-hidden");
    sel.setAttribute("tabindex", "-1");
    sel.setAttribute("aria-hidden", "true");

    sel.parentNode.insertBefore(wrap, sel);
    isEnhancing = true;
    try {
      wrap.append(sel, trigger);
    } finally {
      isEnhancing = false;
    }
    syncTrigger();

    sel.addEventListener("change", syncTrigger);

    // Sync if JS updates <option> children or disabled attribute dynamically
    const optObserver = new MutationObserver(() => syncTrigger());
    optObserver.observe(sel, { childList: true, attributes: true, attributeFilter: ["disabled"] });

    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      openMenuForSelect(sel, trigger);
    });

    trigger.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (!activeMenu || activeSelect !== sel) {
          openMenuForSelect(sel, trigger);
          return;
        }
        const items = Array.from(activeMenu.querySelectorAll(".ui-select-option:not(.is-disabled)"));
        if (!items.length) return;
        if (e.key === "ArrowDown") {
          focusedOptIdx = Math.min(items.length - 1, Math.max(0, focusedOptIdx + 1));
          items[focusedOptIdx]?.focus();
        } else if (e.key === "ArrowUp") {
          focusedOptIdx = Math.max(0, focusedOptIdx - 1);
          items[focusedOptIdx]?.focus();
        }
      }
    });
  }

  function enhanceAllInRoot(root = document) {
    if (!root || !root.querySelectorAll) return;
    if (root.tagName === "SELECT") enhanceSelect(root);
    root.querySelectorAll("select").forEach(enhanceSelect);
  }

  function bootCustomSelects() {
    patchSelectPrototype();
    enhanceAllInRoot(document);

    const pendingRoots = new Set();
    let scanScheduled = false;
    const flushPendingSelects = () => {
      scanScheduled = false;
      pendingRoots.forEach((rootNode) => {
        if (rootNode.isConnected) enhanceAllInRoot(rootNode);
      });
      pendingRoots.clear();
    };

    const domObserver = new MutationObserver((mutations) => {
      if (isEnhancing) return;
      for (const mut of mutations) {
        for (const node of mut.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.classList?.contains("ui-select-wrap") || node.classList?.contains("ui-select-menu")) continue;
          if (node.tagName === "SELECT" || (node.getElementsByTagName && node.getElementsByTagName("select").length > 0)) {
            pendingRoots.add(node);
          }
        }
      }
      if (pendingRoots.size && !scanScheduled) {
        scanScheduled = true;
        if (typeof queueMicrotask === "function") queueMicrotask(flushPendingSelects);
        else Promise.resolve().then(flushPendingSelects);
      }
    });
    if (document.body) {
      domObserver.observe(document.body, { childList: true, subtree: true });
    }

    document.addEventListener("click", (e) => {
      const btn = e.target.closest("button, a.btn");
      if (btn && e.detail > 0) {
        btn.classList.add("is-click-flash");
        setTimeout(() => {
          btn.classList.remove("is-click-flash");
        }, 200);
        setTimeout(() => {
          if (document.activeElement === btn) btn.blur();
        }, 0);
      }
      if (!activeMenu) return;
      if (e.target.closest(".ui-select-menu") || e.target.closest(".ui-select-wrap")) return;
      closeMenu(false);
    });

    document.addEventListener("keydown", (e) => {
      if (!activeMenu) return;
      if (e.key === "Escape" || e.key === "Tab") {
        closeMenu(e.key === "Escape");
        return;
      }
      const items = Array.from(activeMenu.querySelectorAll(".ui-select-option:not(.is-disabled)"));
      if (!items.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        focusedOptIdx = Math.min(items.length - 1, focusedOptIdx + 1);
        items[focusedOptIdx]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        focusedOptIdx = Math.max(0, focusedOptIdx - 1);
        items[focusedOptIdx]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        focusedOptIdx = 0;
        items[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        focusedOptIdx = items.length - 1;
        items[focusedOptIdx]?.focus();
      }
    });

    window.addEventListener("resize", () => closeMenu(false));
    window.addEventListener(
      "scroll",
      (e) => {
        if (!activeMenu) return;
        if (e.target && e.target.closest && e.target.closest(".ui-select-menu")) return;
        closeMenu(false);
      },
      { capture: true, passive: true }
    );
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootCustomSelects);
  } else {
    bootCustomSelects();
  }

  global.AkaiLiftCustomSelect = { enhanceAllInRoot, closeMenu };
})(window);
