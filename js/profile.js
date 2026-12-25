/**
 * AKAI LIFT — Member Profile & Dashboard Logic
 */

document.addEventListener("DOMContentLoaded", async () => {
  const API = window.GymAPI;
  const {
    escapeHtml,
    showToast,
    calcBMI,
    getContrastText,
    getBillPdfUrl,
    createActionDropdown,
    syncNavbarAuth,
    initCartDrawer,
    initMobileNav,
    consumeStreakCelebration,
    openSupportModal,
  } = window.GymUI;
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  initMobileNav();

  let bundle = await syncNavbarAuth();
  if (!bundle || !bundle.user) {
    const targetNext = `profile.html${window.location.hash || ""}`;
    window.location.href = `auth.html?mode=login&next=${encodeURIComponent(targetNext)}`;
    return;
  }
  initCartDrawer(bundle);

  let selectedAvatarColor = bundle.user.avatar_color || "#212529";
  let allClasses = [];
  let selectedDay = "All";
  let selectedCat = "All";
  let hasAnimatedInitialCount = false;

  function animateStreakCount(targetValue) {
    const el = document.getElementById("streak-count");
    if (!el) return;
    const target = Math.max(0, Number(targetValue) || 0);
    if (prefersReducedMotion || target === 0) {
      el.textContent = String(target);
      return;
    }
    const duration = Math.min(750, 260 + target * 28);
    const start = performance.now();
    function step(now) {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = String(Math.round(target * eased));
      if (t < 1) requestAnimationFrame(step);
      else el.textContent = String(target);
    }
    requestAnimationFrame(step);
  }

  function launchStreakConfetti(isMilestone = false) {
    if (prefersReducedMotion) return;
    const layer = document.getElementById("streak-confetti");
    if (!layer) return;
    layer.textContent = "";
    const colors = isMilestone
      ? ["#f97316", "#facc15", "#ef4444", "#212529", "#495057", "#22c55e"]
      : ["#f97316", "#facc15", "#212529", "#6c757d"];
    const total = isMilestone ? 34 : 18;
    for (let i = 0; i < total; i += 1) {
      const piece = document.createElement("span");
      piece.className = "confetti-piece";
      piece.style.left = `${Math.round(8 + Math.random() * 84)}%`;
      piece.style.background = colors[i % colors.length];
      piece.style.animationDelay = `${(Math.random() * 0.25).toFixed(2)}s`;
      piece.style.setProperty("--tx", `${Math.round((Math.random() - 0.5) * 140)}px`);
      piece.style.setProperty("--rot", `${Math.round(180 + Math.random() * 360)}deg`);
      layer.appendChild(piece);
    }
    setTimeout(() => {
      layer.textContent = "";
    }, 1800);
  }

  function playStreakCelebration(streak) {
    if (!streak) return;
    const flameWrap = document.getElementById("streak-flame-wrap");
    if (flameWrap && !prefersReducedMotion) {
      flameWrap.classList.remove("is-bursting");
      void flameWrap.offsetWidth;
      flameWrap.classList.add("is-bursting");
    }
    animateStreakCount(streak.current);
    const isMilestone = Boolean(streak.milestone);
    launchStreakConfetti(isMilestone);
    if (isMilestone) {
      showToast(`${streak.milestone} day streak! Keep it going`, "success");
    } else if (streak.just_checked_in) {
      showToast(`Checked in! You are on a ${streak.current} day streak.`, "success");
    }
  }

  function renderStreakCard(streak, celebrateNewCheckin = false) {
    if (!streak) return;
    const current = Number(streak.current) || 0;
    const longest = Number(streak.longest) || 0;
    const total = Number(streak.total_days) || 0;
    const checkedToday = Boolean(streak.checked_in_today);

    const flameWrap = document.getElementById("streak-flame-wrap");
    if (flameWrap) {
      flameWrap.classList.remove("tier-0", "tier-1", "tier-2", "tier-3");
      const tier = current === 0 ? "tier-0" : current < 7 ? "tier-1" : current < 30 ? "tier-2" : "tier-3";
      flameWrap.classList.add(tier);
    }

    const unitEl = document.getElementById("streak-unit");
    if (unitEl) unitEl.textContent = current === 1 ? "day streak" : "day streak";

    const msgEl = document.getElementById("streak-message");
    if (msgEl) {
      if (current === 0) {
        msgEl.textContent = "Check in today to start your streak";
      } else if (!checkedToday) {
        msgEl.textContent = `You are on a ${current} day streak — check in today to keep your streak alive`;
      } else {
        msgEl.textContent = `You are on a ${current} day streak`;
      }
    }

    const longestEl = document.getElementById("streak-longest");
    const totalEl = document.getElementById("streak-total");
    if (longestEl) longestEl.textContent = String(longest);
    if (totalEl) totalEl.textContent = String(total);

    const btn = document.getElementById("streak-checkin-btn");
    if (btn) {
      btn.disabled = checkedToday;
      btn.textContent = checkedToday ? "Checked in ✓" : "Check in today";
    }

    const weekEl = document.getElementById("streak-week");
    if (weekEl) {
      weekEl.textContent = "";
      const days = Array.isArray(streak.last_7_days) ? streak.last_7_days : [];
      days.forEach((d, idx) => {
        const isToday = idx === days.length - 1;
        const dayWrap = document.createElement("div");
        dayWrap.className = "streak-day";

        const dot = document.createElement("div");
        dot.className = "streak-day-dot";
        if (d.done) dot.classList.add("done");
        if (isToday) dot.classList.add("is-today");
        if (d.done && isToday && celebrateNewCheckin && !prefersReducedMotion) {
          dot.classList.add("pop-in");
        }
        dot.title = `${d.label} (${d.date})`;
        dot.textContent = d.done ? "✓" : "";

        const lbl = document.createElement("span");
        lbl.className = "streak-day-label";
        lbl.textContent = d.label;

        dayWrap.appendChild(dot);
        dayWrap.appendChild(lbl);
        weekEl.appendChild(dayWrap);
      });
    }

    if (!hasAnimatedInitialCount) {
      hasAnimatedInitialCount = true;
      animateStreakCount(current);
    } else if (!celebrateNewCheckin) {
      const countEl = document.getElementById("streak-count");
      if (countEl) countEl.textContent = String(current);
    }
  }

  // Set default date in workout form to today
  const woDate = document.getElementById("wo-date");
  if (woDate) woDate.value = new Date().toISOString().slice(0, 10);

  // Tab switching
  const tabBtns = document.querySelectorAll("#profile-tabs .pill-btn");
  const tabPanels = document.querySelectorAll(".tab-panel");
  const VALID_TABS = new Set(["overview", "schedule", "trainers", "calculator", "facilities", "workouts", "edit", "membership", "support"]);

  function formatOrderTimestamp(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
    return d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  }

  function canonicalOrderStatus(st) {
    const s = String(st || "").trim().toLowerCase();
    if (s === "pending" || s === "confirmed" || s === "order placed" || s === "placed") return "Order Placed";
    if (s === "packed") return "Packed";
    if (s === "shipped" || s === "dispatched") return "Dispatched";
    if (s === "delivered") return "Delivered";
    if (s === "cancelled") return "Cancelled";
    return "Order Placed";
  }

  function activateTab(tabName) {
    const normalized = tabName === "classes" ? "schedule" : tabName;
    if (!VALID_TABS.has(normalized)) return;
    tabBtns.forEach((b) => b.classList.toggle("active", b.dataset.tab === normalized));
    tabPanels.forEach((p) => p.classList.toggle("active", p.id === `tab-${normalized}`));
  }

  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activateTab(btn.dataset.tab);
      history.replaceState(null, "", `#${btn.dataset.tab}`);
    });
  });

  const hashTab = window.location.hash.replace("#", "");
  if (hashTab) activateTab(hashTab);

  document.getElementById("jump-edit-btn")?.addEventListener("click", () => activateTab("edit"));
  document.getElementById("jump-workout-btn")?.addEventListener("click", () => activateTab("workouts"));
  document.getElementById("jump-schedule-btn")?.addEventListener("click", () => activateTab("schedule"));

  // Deterministic SVG QR Matrix generator for Digital Gym Pass
  function renderQR(code) {
    const size = 11;
    let seed = 0;
    for (let i = 0; i < code.length; i++) seed = (seed * 31 + code.charCodeAt(i)) >>> 0;
    const cells = [];
    const cellSize = 8;
    const isFinder = (r, c) =>
      (r < 3 && c < 3) || (r < 3 && c >= size - 3) || (r >= size - 3 && c < 3);

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        let on = false;
        if (isFinder(r, c)) {
          on = true;
        } else {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          on = (seed & 3) !== 0;
        }
        if (on) {
          cells.push(`<rect x="${c * cellSize}" y="${r * cellSize}" width="${cellSize - 1}" height="${cellSize - 1}" fill="#212529" rx="1"/>`);
        }
      }
    }
    const px = size * cellSize;
    return `<svg width="${px}" height="${px}" viewBox="0 0 ${px} ${px}" xmlns="http://www.w3.org/2000/svg">${cells.join("")}</svg>`;
  }

  // Schedule rendering inside Profile
  async function loadSchedule() {
    const scheduleGrid = document.getElementById("profile-schedule-grid");
    if (!scheduleGrid) return;
    try {
      const data = await API.getClasses();
      allClasses = data.classes || [];
      renderSchedule();
    } catch (_) {
      scheduleGrid.innerHTML = `<p style="color:var(--text-secondary);">Could not load class schedule.</p>`;
    }
  }

  function renderSchedule() {
    const scheduleGrid = document.getElementById("profile-schedule-grid");
    if (!scheduleGrid) return;
    const filtered = allClasses.filter((cls) => {
      const dayMatch = selectedDay === "All" || cls.day_of_week === selectedDay;
      const catMatch = selectedCat === "All" || cls.category === selectedCat;
      return dayMatch && catMatch;
    });

    if (!filtered.length) {
      scheduleGrid.innerHTML = `<div class="card" style="grid-column:1/-1; text-align:center;"><h3>No classes match this filter</h3><p>Try choosing "All Days" or another training style.</p></div>`;
      return;
    }

    scheduleGrid.innerHTML = filtered
      .map((cls) => {
        const spots = cls.spots_left ?? Math.max(0, cls.capacity - (cls.booked_count || 0));
        const actionBtn = cls.is_booked
          ? `<button type="button" class="btn btn-danger btn-sm schedule-action-btn" data-action="cancel" data-id="${escapeHtml(cls.id)}">Booked ✓ (Cancel)</button>`
          : spots > 0
          ? `<button type="button" class="btn btn-primary btn-sm schedule-action-btn" data-action="book" data-id="${escapeHtml(cls.id)}">Book Spot</button>`
          : `<button type="button" class="btn btn-ghost btn-sm" disabled>Full</button>`;

        return `
          <article class="card class-card">
            <div>
              <div class="class-top">
                <span class="tag tag-accent">${escapeHtml(cls.category)}</span>
                <span style="font-size:0.82rem; font-weight:700; color:var(--text-secondary);">${escapeHtml(cls.day_of_week)}</span>
              </div>
              <h3 style="margin:0.85rem 0 0.65rem;">${escapeHtml(cls.title)}</h3>
              <div class="class-meta">
                <span>🕒 ${escapeHtml(cls.time_slot)} (${escapeHtml(cls.duration)})</span>
                <span>👤 ${escapeHtml(cls.coach)}</span>
                <span style="grid-column:1/-1;">📍 ${escapeHtml(cls.location)}</span>
              </div>
            </div>
            <div class="class-footer">
              <span class="spots-label"><strong>${spots}</strong> / ${cls.capacity} spots left</span>
              ${actionBtn}
            </div>
          </article>
        `;
      })
      .join("");

    scheduleGrid.querySelectorAll(".schedule-action-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const classId = btn.dataset.id;
        const action = btn.dataset.action;
        try {
          if (action === "book") {
            bundle = await API.bookClass(classId);
            showToast("Class reserved!", "success");
          } else {
            bundle = await API.cancelBooking(classId);
            showToast("Class reservation cancelled.", "info");
          }
          renderProfile();
          await loadSchedule();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
  }

  document.querySelectorAll("#day-filters .pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#day-filters .pill-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      selectedDay = btn.dataset.day;
      renderSchedule();
    });
  });

  document.querySelectorAll("#category-filters .pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#category-filters .pill-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      selectedCat = btn.dataset.cat;
      renderSchedule();
    });
  });

  // Trainers 1-on-1 Consultation & Coach Bio Modal
  const COACH_BIOS = {
    "Marcus Vance": {
      cert: "CSCS • USAW-L2",
      role: "Head of Strength & Barbell",
      bio: "Former national powerlifter with 11+ years coaching raw squat, bench, and deadlift technique plus structured 12-week hypertrophy blocks.",
      focus: ["Barbell bracing & competition technique", "Strength peaking & progressive overload", "Long-term lean muscle periodization"],
    },
    "Elena Rostova": {
      cert: "NASM-CPT • CF-L3",
      role: "Metcon & Conditioning Lead",
      bio: "Hybrid endurance specialist designing aerobic capacity, lactate-threshold intervals, and race-ready conditioning protocols.",
      focus: ["VO2 max & sled conditioning", "Kettlebell complexes & core stamina", "Fat-loss metabolic programming"],
    },
    "Darius Cole": {
      cert: "Pro Boxing Coach",
      role: "Combat & Striking Director",
      bio: "12-year striking veteran focused on footwork angles, defensive slips, heavy-bag power, and championship pad work.",
      focus: ["Boxing footwork & counter-punching", "Muay Thai combinations & clinching", "Rotational power & conditioning rounds"],
    },
    "Sora Takahashi": {
      cert: "FRCms • RYT-500",
      role: "Mobility & Recovery Specialist",
      bio: "Functional Range Conditioning coach helping strength athletes unlock thoracic extension, hip capsule depth, and joint longevity.",
      focus: ["End-range joint strength (PAILs/RAILs)", "Overhead & squat depth mobility", "Breathwork & nervous system down-regulation"],
    },
  };

  function openCoachModal(coachName) {
    const modal = document.getElementById("coach-modal");
    const info = COACH_BIOS[coachName];
    if (!modal || !info) return;
    document.getElementById("coach-modal-cert").textContent = info.cert;
    document.getElementById("coach-modal-name").textContent = coachName;
    document.getElementById("coach-modal-role").textContent = info.role;
    document.getElementById("coach-modal-bio").textContent = info.bio;
    const ul = document.getElementById("coach-modal-focus");
    if (ul) {
      ul.replaceChildren();
      info.focus.forEach((line) => {
        const li = document.createElement("li");
        li.textContent = line;
        ul.appendChild(li);
      });
    }
    const bookBtn = document.getElementById("coach-modal-book-btn");
    if (bookBtn) bookBtn.dataset.coach = coachName;
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeCoachModal() {
    const modal = document.getElementById("coach-modal");
    if (!modal) return;
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
  }

  document.getElementById("coach-modal-close")?.addEventListener("click", closeCoachModal);
  document.getElementById("coach-modal")?.addEventListener("click", (e) => {
    if (e.target === document.getElementById("coach-modal")) closeCoachModal();
  });
  document.getElementById("coach-modal-book-btn")?.addEventListener("click", (e) => {
    const coach = e.currentTarget.dataset.coach;
    closeCoachModal();
    const select = document.getElementById("pt-coach-select");
    if (select && coach) select.value = coach;
    document.getElementById("pt-consult-form")?.scrollIntoView({ behavior: "smooth" });
    showToast(`Selected Coach ${coach} — confirm details below.`, "info");
  });

  document.querySelectorAll("#tab-trainers .trainer-card").forEach((card) => {
    const btn = card.querySelector(".book-pt-btn");
    const coach = btn?.dataset.coach;
    if (!coach) return;
    card.style.cursor = "pointer";
    card.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      openCoachModal(coach);
    });
  });

  document.querySelectorAll(".book-pt-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const coach = btn.dataset.coach;
      const select = document.getElementById("pt-coach-select");
      if (select) select.value = coach;
      document.getElementById("pt-consult-form")?.scrollIntoView({ behavior: "smooth" });
      showToast(`Selected Coach ${coach} — confirm details below.`, "info");
    });
  });

  document.getElementById("pt-consult-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const u = bundle.user;
    const coach = document.getElementById("pt-coach-select").value;
    const timeWin = document.getElementById("pt-time-select").value;
    const notes = document.getElementById("pt-notes").value.trim();
    try {
      const res = await API.submitContact({
        name: u.full_name,
        email: u.email,
        phone: u.phone || "",
        interest: `1-on-1 PT with ${coach}`,
        message: `Preferred window: ${timeWin}. ${notes}`,
      });
      e.target.reset();
      showToast(res.message || `Consultation requested with ${coach}!`, "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // BMI & Calorie Calculator inside Profile
  function runFitnessCalc() {
    const gender = document.getElementById("calc-gender")?.value || "male";
    const age = Number(document.getElementById("calc-age")?.value) || 26;
    const height = Number(document.getElementById("calc-height")?.value) || 175;
    const weight = Number(document.getElementById("calc-weight")?.value) || 75;
    const activity = Number(document.getElementById("calc-activity")?.value) || 1.55;

    const { bmi, label } = calcBMI(weight, height);
    const bmrBase = 10 * weight + 6.25 * height - 5 * age;
    const bmr = Math.round(gender === "female" ? bmrBase - 161 : bmrBase + 5);
    const tdee = Math.round(bmr * activity);

    document.getElementById("res-bmi").textContent = bmi.toFixed(1);
    document.getElementById("res-bmi-cat").textContent = label;
    document.getElementById("res-bmr").textContent = bmr.toLocaleString();
    document.getElementById("res-maint").textContent = tdee.toLocaleString();
    document.getElementById("res-cut").textContent = Math.max(1200, tdee - 450).toLocaleString();
    document.getElementById("res-bulk").textContent = (tdee + 300).toLocaleString();
    document.getElementById("res-protein").textContent = `${Math.round(weight * 2)}g / day`;
  }

  document.getElementById("fitness-calc-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    runFitnessCalc();
    showToast("Metrics calculated!", "success");
  });

  document.getElementById("save-calc-profile")?.addEventListener("click", async () => {
    runFitnessCalc();
    try {
      bundle = await API.updateProfile({
        gender: document.getElementById("calc-gender").value,
        age: Number(document.getElementById("calc-age").value),
        height_cm: Number(document.getElementById("calc-height").value),
        weight_kg: Number(document.getElementById("calc-weight").value),
      });
      renderProfile();
      showToast("Body metrics saved to your profile!", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  function renderProfile() {
    const u = bundle.user;
    const bookings = bundle.bookings || [];
    const workouts = bundle.workouts || [];
    const initials = u.full_name
      .split(" ")
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join("");

    const avatarEl = document.getElementById("profile-avatar");
    avatarEl.textContent = "";
    const avatarBg = u.avatar_color || "#212529";
    avatarEl.style.background = avatarBg;
    avatarEl.style.color = getContrastText(avatarBg);
    avatarEl.style.overflow = "hidden";
    if (u.avatar_url) {
      const img = document.createElement("img");
      img.src = u.avatar_url;
      img.alt = u.full_name || "Member photo";
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.objectFit = "cover";
      avatarEl.appendChild(img);
    } else {
      avatarEl.textContent = initials || "AL";
    }

    const memStatus = (u.membership_status || "active").toLowerCase();
    const statusLabel = memStatus === "paused" ? "Payment Pending" : memStatus === "cancelled" ? "Cancelled" : "Active";
    document.getElementById("profile-plan-badge").textContent = `${u.plan_name} (${u.billing_cycle}) • ${statusLabel}`;
    document.getElementById("profile-code-badge").textContent = u.member_code;
    document.getElementById("profile-name").textContent = u.full_name;
    document.getElementById("profile-subline").textContent = `${u.email} • Goal: ${u.fitness_goal} • Level: ${u.experience_level}`;

    const totalMin = workouts.reduce((sum, w) => sum + (Number(w.duration_min) || 0), 0);
    const { bmi, label: bmiCat } = calcBMI(u.weight_kg, u.height_cm);

    document.getElementById("kpi-workouts").textContent = workouts.length;
    document.getElementById("kpi-classes").textContent = bookings.length;
    document.getElementById("kpi-bmi").textContent = bmi ? bmi.toFixed(1) : "—";
    document.getElementById("kpi-minutes").textContent = `${totalMin}m`;

    // Sync calculator inputs with profile metrics
    if (u.age) document.getElementById("calc-age").value = u.age;
    if (u.height_cm) document.getElementById("calc-height").value = u.height_cm;
    if (u.weight_kg) document.getElementById("calc-weight").value = u.weight_kg;
    if (u.gender === "female" || u.gender === "male") {
      document.getElementById("calc-gender").value = u.gender;
    }
    runFitnessCalc();

    // QR Pass & Overview
    document.getElementById("qr-container").innerHTML = renderQR(u.member_code || "IF-2026");
    document.getElementById("qr-member-name").textContent = u.full_name;
    document.getElementById("qr-member-code").textContent = u.member_code;
    document.getElementById("qr-plan-name").textContent = `${u.plan_name} • 24/7 Access`;
    document.getElementById("qr-member-since").textContent = `Member since ${u.member_since || "2026"}`;
    document.getElementById("overview-bio").textContent = u.bio || "No bio set yet — click 'Update Metrics & Bio' to personalize your athlete card.";

    document.getElementById("ov-weight").textContent = `${u.weight_kg || 75} kg`;
    document.getElementById("ov-target").textContent = `${u.target_weight_kg || 72} kg`;
    document.getElementById("ov-height").textContent = `${u.height_cm || 175} cm`;
    document.getElementById("ov-goal").textContent = u.fitness_goal;
    document.getElementById("ov-level").textContent = u.experience_level;
    document.getElementById("ov-bmi-cat").textContent = `${bmi} (${bmiCat})`;
    document.getElementById("ov-emergency").textContent = u.emergency_contact || "Not set";

    // Overview classes preview
    const ovClasses = document.getElementById("overview-classes-list");
    ovClasses.innerHTML = bookings.length
      ? bookings.slice(0, 3).map((b) => `
          <div class="workout-item">
            <div>
              <strong>${escapeHtml(b.title)}</strong>
              <div style="font-size:0.84rem; color:var(--text-secondary);">${escapeHtml(b.day_of_week)} • ${escapeHtml(b.time_slot)} • ${escapeHtml(b.coach)}</div>
            </div>
            <span class="tag tag-accent">${escapeHtml(b.category)}</span>
          </div>
        `).join("")
      : `<p style="color:var(--text-secondary); margin:0;">No classes reserved yet. Open Classes &amp; Schedule to book your first session.</p>`;

    // Overview workouts preview
    const ovWorkouts = document.getElementById("overview-workouts-list");
    ovWorkouts.innerHTML = workouts.length
      ? workouts.slice(0, 3).map((w) => `
          <div class="workout-item">
            <div>
              <strong>${escapeHtml(w.title)}</strong>
              <div style="font-size:0.84rem; color:var(--text-secondary);">${escapeHtml(w.workout_date)} • ${w.duration_min} min • ${w.calories} kcal</div>
            </div>
            <span class="tag">${escapeHtml(w.category)}</span>
          </div>
        `).join("")
      : `<p style="color:var(--text-secondary); margin:0;">No workouts logged yet. Log your first session in the Workout Log tab!</p>`;

    const isDemoUser = String(u.email || "").trim().toLowerCase() === "demo@akailift.fit";
    const demoProfNotice = document.getElementById("demo-profile-lock-notice");
    const demoPwNotice = document.getElementById("demo-password-lock-notice");
    if (demoProfNotice) demoProfNotice.style.display = isDemoUser ? "block" : "none";
    if (demoPwNotice) demoPwNotice.style.display = isDemoUser ? "block" : "none";
    const editSubmitBtn = document.querySelector('#edit-profile-form button[type="submit"]');
    const pwSubmitBtn = document.querySelector('#change-password-form button[type="submit"]');
    if (editSubmitBtn) editSubmitBtn.disabled = isDemoUser;
    if (pwSubmitBtn) pwSubmitBtn.disabled = isDemoUser;

    // Edit form values
    document.getElementById("edit-name").value = u.full_name || "";
    document.getElementById("edit-phone").value = u.phone || "";
    document.getElementById("edit-goal").value = u.fitness_goal || "Muscle Gain";
    document.getElementById("edit-level").value = u.experience_level || "Intermediate";
    document.getElementById("edit-age").value = u.age || 26;
    document.getElementById("edit-gender").value = u.gender || "prefer_not";
    document.getElementById("edit-height").value = u.height_cm || 175;
    document.getElementById("edit-weight").value = u.weight_kg || 75;
    document.getElementById("edit-target-weight").value = u.target_weight_kg || 72;
    document.getElementById("edit-emergency").value = u.emergency_contact || "";
    document.getElementById("edit-bio").value = u.bio || "";
    selectedAvatarColor = u.avatar_color || "#212529";
    document.querySelectorAll("#avatar-swatches .swatch-btn").forEach((s) => {
      s.classList.toggle("active", s.dataset.color.toUpperCase() === selectedAvatarColor.toUpperCase());
    });

    // Full booked classes list inside Classes & Schedule tab
    const classesGrid = document.getElementById("profile-classes-grid");
    classesGrid.innerHTML = bookings.length
      ? bookings.map((b) => `
          <article class="card class-card">
            <div>
              <div class="class-top">
                <span class="tag tag-accent">${escapeHtml(b.category)}</span>
                <span style="font-size:0.82rem; font-weight:700; color:var(--text-secondary);">${escapeHtml(b.day_of_week)}</span>
              </div>
              <h3 style="margin:0.85rem 0 0.65rem;">${escapeHtml(b.title)}</h3>
              <div class="class-meta">
                <span>🕒 ${escapeHtml(b.time_slot)} (${escapeHtml(b.duration)})</span>
                <span>👤 ${escapeHtml(b.coach)}</span>
                <span style="grid-column:1/-1;">📍 ${escapeHtml(b.location)}</span>
              </div>
            </div>
            <div class="class-footer">
              <span class="spots-label">Status: <strong>Confirmed</strong></span>
              <button type="button" class="btn btn-danger btn-sm cancel-class-btn" data-id="${escapeHtml(b.id)}">Cancel Spot</button>
            </div>
          </article>
        `).join("")
      : `<div style="grid-column:1/-1; color:var(--text-secondary);">You haven't booked any classes yet. Reserve a spot from the Weekly Class Schedule below.</div>`;

    classesGrid.querySelectorAll(".cancel-class-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          bundle = await API.cancelBooking(btn.dataset.id);
          renderProfile();
          await loadSchedule();
          showToast("Reservation cancelled.", "info");
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    // Workout chart (SVG) & history list
    renderWorkoutChart(workouts);
    const woHistory = document.getElementById("workout-history-list");
    woHistory.innerHTML = workouts.length
      ? workouts.map((w) => `
          <div class="workout-item">
            <div>
              <div style="display:flex; align-items:center; gap:0.5rem;">
                <strong>${escapeHtml(w.title)}</strong>
                <span class="tag tag-accent">${escapeHtml(w.category)}</span>
              </div>
              <div style="font-size:0.84rem; color:var(--text-secondary); margin-top:0.2rem;">
                ${escapeHtml(w.workout_date)} • ${w.duration_min} min • ${w.calories} kcal
              </div>
              ${w.notes ? `<div style="font-size:0.84rem; color:var(--text-muted); margin-top:0.35rem;">${escapeHtml(w.notes)}</div>` : ""}
            </div>
            <button type="button" class="btn btn-ghost btn-sm delete-wo-btn" data-id="${escapeHtml(w.id)}" title="Delete workout">Delete</button>
          </div>
        `).join("")
      : `<p style="color:var(--text-secondary); margin:0;">No workouts recorded yet.</p>`;

    woHistory.querySelectorAll(".delete-wo-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          bundle = await API.deleteWorkout(btn.dataset.id);
          renderProfile();
          showToast("Workout entry deleted.", "info");
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    // Membership tab
    const curMemStatus = (u.membership_status || "active").toLowerCase();
    const memStatusNote = curMemStatus === "paused" ? " — Payment Pending" : curMemStatus === "cancelled" ? " — Cancelled" : " — Active";
    document.getElementById("mem-current-label").textContent = `${u.plan_name} (${u.billing_cycle})${memStatusNote}`;
    const billingSelect = document.getElementById("mem-billing-select");
    billingSelect.value = u.billing_cycle || "monthly";
    renderMembershipCards(u.plan_id, billingSelect.value, curMemStatus);

    function formatInr(val) {
      return `₹${Number(val || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }

    function renderOrderTrackerHtml(order) {
      const steps = ["Order Placed", "Packed", "Dispatched", "Delivered"];
      const current = canonicalOrderStatus(order.status_display || order.status);
      const histMap = {};
      (order.status_history || []).forEach((h) => {
        if (h && h.status) histMap[canonicalOrderStatus(h.status)] = h.at || "";
      });
      if (!histMap["Order Placed"] && order.created_at) {
        histMap["Order Placed"] = order.created_at;
      }

      if (current === "Cancelled") {
        const cancelAt = histMap["Cancelled"] ? ` (${formatOrderTimestamp(histMap["Cancelled"])})` : "";
        const fromStage = order.cancelled_from_stage ? ` after ${order.cancelled_from_stage}` : "";
        const reasonTxt = order.cancel_reason ? ` — Reason: ${order.cancel_reason}` : "";
        const payNote = order.payment_status ? ` • Payment: ${order.payment_status}` : "";
        return `<div class="order-tracker-cancelled">Order Cancelled${escapeHtml(fromStage)}${escapeHtml(cancelAt)}${escapeHtml(payNote)}${escapeHtml(reasonTxt)}</div>`;
      }

      const activeIdx = Math.max(0, steps.indexOf(current));
      return `
        <div class="order-tracker" role="list" aria-label="Order progress">
          ${steps
            .map((label, idx) => {
              const isDone = idx < activeIdx || (idx === steps.length - 1 && current === "Delivered");
              const isActive = idx === activeIdx && !isDone;
              const cls = isDone ? "is-done" : isActive ? "is-active" : "is-pending";
              const ts = histMap[label] ? formatOrderTimestamp(histMap[label]) : idx <= activeIdx ? "Completed" : "Pending";
              return `
                <div class="order-step ${cls}" role="listitem">
                  <div class="order-step-dot">${isDone ? "✓" : idx + 1}</div>
                  <div class="order-step-meta">
                    <strong>${escapeHtml(label)}</strong>
                    <small>${escapeHtml(ts)}</small>
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      `;
    }

    const gstModal = document.getElementById("gst-invoice-modal");
    const gstCloseBtn = document.getElementById("gst-inv-close-btn");
    const gstPrintBtn = document.getElementById("gst-inv-print-btn");

    function closeGstInvoiceModal() {
      if (!gstModal) return;
      gstModal.classList.remove("open");
      gstModal.setAttribute("aria-hidden", "true");
      document.body.classList.remove("printing-gst-invoice");
    }

    function triggerGstPrint() {
      document.body.classList.add("printing-gst-invoice");
      setTimeout(() => {
        window.print();
      }, 60);
    }

    window.addEventListener("afterprint", () => {
      document.body.classList.remove("printing-gst-invoice");
    });

    if (gstModal && !gstModal.dataset.bound) {
      gstModal.dataset.bound = "1";
      gstCloseBtn?.addEventListener("click", closeGstInvoiceModal);
      gstModal.addEventListener("click", (e) => {
        if (e.target === gstModal) closeGstInvoiceModal();
      });
      gstPrintBtn?.addEventListener("click", triggerGstPrint);
    }

    function openGstInvoiceModal(order, autoPrint = false) {
      if (!gstModal || !order) return;
      const biz = bundle.business || {};
      const gstin = biz.gst_number || "27AABCI1234F1Z5";
      document.getElementById("gst-inv-biz-name").textContent = biz.name || "AKAI LIFT";
      document.getElementById("gst-inv-biz-meta").textContent =
        `${biz.address || "420 Forge District Blvd, Suite 100"} • GSTIN: ${gstin} • ${biz.phone || "(555) 890-4410"}`;
      document.getElementById("gst-inv-gstin-foot").textContent = `GSTIN: ${gstin}`;
      document.getElementById("gst-inv-no").textContent = order.invoice_number || "INV-2026-0001";
      document.getElementById("gst-inv-ord-code").textContent = order.order_code || "";
      document.getElementById("gst-inv-date").textContent = (order.created_at || "").slice(0, 10) || "—";

      document.getElementById("gst-inv-cust-name").textContent = order.customer_name || u.full_name || "—";
      document.getElementById("gst-inv-cust-contact").textContent =
        `${order.customer_email || ""}${order.customer_phone ? ` • ${order.customer_phone}` : ""}`;
      document.getElementById("gst-inv-cust-addr").textContent = order.shipping_address || "Club Desk Pickup";
      document.getElementById("gst-inv-pay-mode").textContent = order.payment_summary || order.payment_method || "Card";
      document.getElementById("gst-inv-pay-status").textContent = `Payment Status: ${order.payment_status || "Paid"}`;
      document.getElementById("gst-inv-order-status").textContent = `Order Stage: ${canonicalOrderStatus(order.status_display || order.status)}`;

      const itemsBody = document.getElementById("gst-inv-items-body");
      itemsBody.textContent = "";
      (order.items || []).forEach((it) => {
        const tr = document.createElement("tr");
        const cells = [
          it.name || "Product",
          it.hsn_code || "2106",
          it.variant || "Standard",
          formatInr(it.price || 0),
          String(it.qty || 1),
          formatInr(it.line_total || 0),
        ];
        cells.forEach((txt, idx) => {
          const td = document.createElement("td");
          td.textContent = txt;
          if (idx >= 3) td.className = "num";
          tr.appendChild(td);
        });
        itemsBody.appendChild(tr);
      });

      const totalsBox = document.getElementById("gst-inv-totals");
      totalsBox.textContent = "";
      const taxRate = Number(order.tax_rate || 18);
      const halfRate = (taxRate / 2).toFixed(1).replace(/\.0$/, "");
      const taxAmt = Number(order.tax_amount || 0);
      const cgst = Number(order.cgst_amount || taxAmt / 2);
      const sgst = Number(order.sgst_amount || taxAmt - cgst);
      const rows = [["Taxable Subtotal", formatInr(order.subtotal || 0)]];
      if (Number(order.bundle_discount || 0) > 0) {
        rows.push(["Combo Bundle Discount (-10%)", `−${formatInr(order.bundle_discount)}`]);
      }
      if (Number(order.coupon_discount || 0) > 0) {
        rows.push([`Coupon (${order.coupon_code || "PROMO"})`, `−${formatInr(order.coupon_discount)}`]);
      }
      if (Number(order.discount || 0) > 0 && !Number(order.bundle_discount || 0) && !Number(order.coupon_discount || 0)) {
        rows.push(["Discount", `−${formatInr(order.discount)}`]);
      }
      rows.push([`CGST (${halfRate}%)`, formatInr(cgst)]);
      rows.push([`SGST (${halfRate}%)`, formatInr(sgst)]);
      rows.push(["Delivery Fee", Number(order.shipping || 0) === 0 ? "FREE" : formatInr(order.shipping)]);

      rows.forEach(([k, v]) => {
        const div = document.createElement("div");
        const sp = document.createElement("span");
        sp.textContent = k;
        const st = document.createElement("strong");
        st.textContent = v;
        div.append(sp, st);
        totalsBox.appendChild(div);
      });
      const grand = document.createElement("div");
      grand.className = "gst-inv-grand";
      const gs = document.createElement("span");
      gs.textContent = "Grand Total (Incl. GST)";
      const gb = document.createElement("strong");
      gb.textContent = formatInr(order.total || 0);
      grand.append(gs, gb);
      totalsBox.appendChild(grand);

      const pdfLink = document.getElementById("gst-inv-pdf-link");
      if (pdfLink) pdfLink.href = getBillPdfUrl(order.order_code);

      gstModal.classList.add("open");
      gstModal.setAttribute("aria-hidden", "false");
      if (autoPrint) {
        setTimeout(triggerGstPrint, 180);
      }
    }

    // Shop order history
    const ordersList = document.getElementById("profile-orders-list");
    if (ordersList) {
      const orders = bundle.orders || [];
      ordersList.innerHTML = orders.length
        ? orders
            .map(
              (o) => `
            <article class="card order-card-tracked">
              <div class="order-card-head">
                <div style="flex:1 1 240px; min-width:0;">
                  <div style="display:flex; flex-wrap:wrap; align-items:center; gap:0.5rem;">
                    <strong>${escapeHtml(o.order_code)}</strong>
                    <span class="tag">${escapeHtml(o.invoice_number || "Bill Ready")}</span>
                    <span class="tag tag-accent">${escapeHtml(canonicalOrderStatus(o.status_display || o.status))}</span>
                  </div>
                  <div style="font-size:0.86rem; color:var(--text-secondary); margin-top:0.35rem;">
                    ${(o.items || []).map((i) => `${escapeHtml(i.name)} × ${i.qty}`).join(", ")}
                  </div>
                  <div style="font-size:0.8rem; color:var(--text-muted); margin-top:0.2rem;">
                    Payment: ${escapeHtml(o.payment_summary)} (${escapeHtml(o.payment_status || "Paid")}) • GST ${Number(o.tax_rate || 18).toFixed(0)}% (${formatInr(o.tax_amount || 0)}) • ${escapeHtml(o.shipping_address)}
                  </div>
                </div>
                <div class="order-card-actions-col">
                  <strong class="order-card-total">${formatInr(o.total || 0)}</strong>
                  <div class="order-invoice-dd-slot" data-order-code="${escapeHtml(o.order_code)}"></div>
                </div>
              </div>
              ${renderOrderTrackerHtml(o)}
            </article>
          `
            )
            .join("")
        : `<p style="color:var(--text-secondary); margin:0;">No shop orders placed yet. Visit the Shop to pick up protein or lifting gear.</p>`;

      ordersList.querySelectorAll(".order-invoice-dd-slot").forEach((slot) => {
        const found = orders.find((x) => x.order_code === slot.dataset.orderCode);
        if (!found) return;
        const curStage = canonicalOrderStatus(found.status_display || found.status);
        const canCancel = curStage === "Order Placed" || curStage === "Packed" || curStage === "Dispatched";
        const items = [
          { label: "Download GST Invoice (Print / PDF)", onClick: () => openGstInvoiceModal(found, true) },
          { label: "Download Server PDF", href: getBillPdfUrl(found.order_code), download: true },
          {
            label: "Get Help with Order",
            onClick: () =>
              openSupportModal?.({
                category: "Order & Delivery",
                order_code: found.order_code,
                subject: `Help with order ${found.order_code}`,
              }),
          },
        ];
        if (canCancel) {
          items.push({ divider: true });
          items.push({ label: "Cancel Order", danger: true, onClick: () => openCancelOrderModal(found) });
        }
        slot.appendChild(createActionDropdown("Order Options", items, "btn btn-primary btn-sm"));
      });
    }

    // Customer Support Tickets list
    const supList = document.getElementById("profile-support-list");
    if (supList) {
      const tickets = bundle.support_tickets || [];
      supList.textContent = "";
      if (!tickets.length) {
        const emptyP = document.createElement("p");
        emptyP.style.cssText = "color:var(--text-secondary); margin:0;";
        emptyP.textContent = "No support tickets submitted yet. Need help with an order or membership? Tap '+ Raise Support Ticket'.";
        supList.appendChild(emptyP);
      } else {
        tickets.forEach((t) => {
          const item = document.createElement("article");
          item.className = "support-ticket-card";

          const top = document.createElement("div");
          top.className = "support-ticket-head";
          const left = document.createElement("div");
          const codeStrong = document.createElement("strong");
          codeStrong.textContent = `${t.ticket_code} — ${t.subject}`;
          const meta = document.createElement("div");
          meta.className = "support-ticket-meta";
          meta.textContent = `${t.category}${t.order_code ? ` • Order ${t.order_code}` : ""} • ${formatOrderTimestamp(t.created_at)}`;
          left.append(codeStrong, meta);

          const stPill = document.createElement("span");
          const stLow = String(t.status || "Open").toLowerCase();
          stPill.className = `tag ${stLow === "resolved" || stLow === "closed" ? "tag-success" : "tag-accent"}`;
          stPill.textContent = t.status || "Open";

          top.append(left, stPill);
          const msgP = document.createElement("p");
          msgP.className = "support-ticket-msg";
          msgP.textContent = t.message;

          item.append(top, msgP);
          if (t.admin_reply) {
            const rep = document.createElement("div");
            rep.className = "pd-admin-reply";
            const repLbl = document.createElement("strong");
            repLbl.textContent = "AKAI LIFT Support Reply: ";
            const repTxt = document.createElement("span");
            repTxt.textContent = t.admin_reply;
            rep.append(repLbl, repTxt);
            item.appendChild(rep);
          }
          supList.appendChild(item);
        });
      }
    }

    // Saved Favorites / Wishlist
    const favList = document.getElementById("profile-favorites-list");
    if (favList) {
      const favs = bundle.favorites || [];
      favList.innerHTML = favs.length
        ? favs
            .map(
              (f) => `
            <div class="workout-item" style="flex-wrap:wrap; gap:0.75rem;">
              <div>
                <strong>${escapeHtml(f.name || f.product_id)}</strong>
                <div style="font-size:0.84rem; color:var(--text-secondary); margin-top:0.2rem;">
                  ${escapeHtml(f.category || "Shop")} • ${formatInr(f.price || 0)}
                </div>
              </div>
              <button type="button" class="btn btn-ghost btn-sm remove-fav-btn" data-pid="${escapeHtml(f.product_id)}">Remove</button>
            </div>
          `
            )
            .join("")
        : `<p style="color:var(--text-secondary); margin:0;">No saved favorites yet. Tap the heart icon on any product in the Shop.</p>`;

      favList.querySelectorAll(".remove-fav-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            bundle = await API.toggleFavorite(btn.dataset.pid, "remove");
            renderProfile();
            showToast("Removed from Favorites.", "info");
          } catch (err) {
            showToast(err.message || "Could not remove favorite.", "error");
          }
        });
      });
    }

    renderStreakCard(bundle.streak, Boolean(bundle.streak?.just_checked_in));
  }

  function renderWorkoutChart(workouts) {
    const chartEl = document.getElementById("workout-chart");
    const recent = [...workouts].slice(0, 6).reverse();
    if (!recent.length) {
      chartEl.innerHTML = `<div style="padding:1.5rem; text-align:center; background:var(--bright-snow); border:1px solid var(--border-subtle); border-radius:10px; color:var(--text-muted); font-size:0.88rem;">Log workouts to visualize your calorie &amp; duration output.</div>`;
      return;
    }
    const maxCal = Math.max(400, ...recent.map((w) => Number(w.calories) || 0));
    const width = 460;
    const height = 155;
    const colW = width / recent.length;
    const bars = recent.map((w, i) => {
      const cal = Number(w.calories) || 0;
      const barH = Math.max(12, Math.round((cal / maxCal) * 95));
      const x = Math.round(i * colW + colW * 0.2);
      const bw = Math.round(colW * 0.6);
      const y = 115 - barH;
      const label = (w.workout_date || "").slice(5);
      return `
        <rect x="${x}" y="${y}" width="${bw}" height="${barH}" rx="5" fill="#212529" />
        <text x="${x + bw / 2}" y="${y - 6}" text-anchor="middle" fill="#000000" font-size="10" font-weight="700">${cal}</text>
        <text x="${x + bw / 2}" y="138" text-anchor="middle" fill="#495057" font-size="10">${escapeHtml(label)}</text>
      `;
    });
    chartEl.innerHTML = `<svg viewBox="0 0 ${width} ${height}" style="width:100%; height:auto; background:#f8f9fa; border-radius:10px; border:1px solid var(--border-subtle);">${bars.join("")}</svg>`;
  }

  function renderMembershipCards(activePlanId, cycle, membershipStatus = "active") {
    const container = document.getElementById("mem-plan-cards");
    const isPendingPayment = membershipStatus === "paused" || membershipStatus === "cancelled";
    container.innerHTML = Object.values(API.PLANS)
      .map((plan) => {
        const isCurrent = plan.id === activePlanId;
        const unitPrice = cycle === "annual" ? plan.annual_price : plan.monthly_price;
        const payLabel = isCurrent
          ? isPendingPayment
            ? "Complete Payment →"
            : "Renew Plan →"
          : "Pay & Switch →";
        const checkoutHref = API.getMembershipCheckoutUrl(plan.id, cycle, true);
        return `
          <div class="workout-item ${isCurrent ? "active-plan" : ""}" style="align-items:center; gap:0.75rem;">
            <div>
              <strong>${escapeHtml(plan.name)} — ₹${Number(unitPrice || 0).toLocaleString("en-IN")}/mo</strong>
              <div style="font-size:0.82rem; color:var(--text-secondary); margin-top:0.2rem;">${plan.perks.slice(0, 2).join(" • ")}</div>
            </div>
            <div style="display:flex; align-items:center; gap:0.5rem; flex-shrink:0;">
              ${isCurrent ? `<span class="tag ${isPendingPayment ? "" : "tag-accent"}">${isPendingPayment ? "Pending" : "Current"}</span>` : ""}
              <a href="${escapeHtml(checkoutHref)}" class="btn ${isCurrent ? "btn-primary" : "btn-outline"} btn-sm">${payLabel}</a>
            </div>
          </div>
        `;
      })
      .join("");
  }

  document.getElementById("mem-billing-select")?.addEventListener("change", (e) => {
    const nextCycle = e.target.value === "annual" ? "annual" : "monthly";
    renderMembershipCards(bundle?.user?.plan_id, nextCycle, (bundle?.user?.membership_status || "active").toLowerCase());
  });

  // Avatar swatches
  document.querySelectorAll("#avatar-swatches .swatch-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedAvatarColor = btn.dataset.color;
      document.querySelectorAll("#avatar-swatches .swatch-btn").forEach((s) => s.classList.remove("active"));
      btn.classList.add("active");
    });
  });

  // Save profile edit form
  document.getElementById("edit-profile-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (String(bundle?.user?.email || "").trim().toLowerCase() === "demo@akailift.fit") {
      showToast("Profile changes are locked on the shared demo account.", "info");
      return;
    }
    try {
      bundle = await API.updateProfile({
        full_name: document.getElementById("edit-name").value.trim(),
        phone: window.GymUI.getFullPhoneNumber ? window.GymUI.getFullPhoneNumber("edit-phone") : document.getElementById("edit-phone").value.trim(),
        avatar_color: selectedAvatarColor,
        fitness_goal: document.getElementById("edit-goal").value,
        experience_level: document.getElementById("edit-level").value,
        age: Number(document.getElementById("edit-age").value),
        gender: document.getElementById("edit-gender").value,
        height_cm: Number(document.getElementById("edit-height").value),
        weight_kg: Number(document.getElementById("edit-weight").value),
        target_weight_kg: Number(document.getElementById("edit-target-weight").value),
        emergency_contact: document.getElementById("edit-emergency").value.trim(),
        bio: document.getElementById("edit-bio").value.trim(),
      });
      await syncNavbarAuth();
      renderProfile();
      showToast("Profile updated successfully!", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Log workout form
  document.getElementById("log-workout-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      bundle = await API.logWorkout({
        title: document.getElementById("wo-title").value.trim(),
        category: document.getElementById("wo-category").value,
        workout_date: document.getElementById("wo-date").value,
        duration_min: Number(document.getElementById("wo-duration").value),
        calories: Number(document.getElementById("wo-calories").value),
        notes: document.getElementById("wo-notes").value.trim(),
      });
      e.target.reset();
      if (woDate) woDate.value = new Date().toISOString().slice(0, 10);
      renderProfile();
      showToast("Workout logged!", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Change password
  document.getElementById("change-password-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (String(bundle?.user?.email || "").trim().toLowerCase() === "demo@akailift.fit") {
      showToast("Password changes are disabled for the shared demo account.", "info");
      return;
    }
    try {
      const res = await API.changePassword(
        document.getElementById("pw-current").value,
        document.getElementById("pw-new").value
      );
      e.target.reset();
      showToast(res.message || "Password updated!", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Sign Out
  document.getElementById("profile-logout-btn")?.addEventListener("click", async () => {
    await API.logout();
    window.location.href = "auth.html";
  });

  const cancelModal = document.getElementById("cancel-order-modal");
  const cancelForm = document.getElementById("cancel-order-form");

  function closeCancelOrderModal() {
    if (!cancelModal) return;
    cancelModal.classList.remove("open");
    cancelModal.setAttribute("aria-hidden", "true");
  }

  function openCancelOrderModal(order) {
    if (!cancelModal || !order) return;
    const stage = canonicalOrderStatus(order.status_display || order.status);
    document.getElementById("cancel-order-code").value = order.order_code;
    document.getElementById("cancel-order-stage-pill").textContent = `Current Stage: ${stage}`;
    document.getElementById("cancel-order-title").textContent = `Cancel ${order.order_code}`;
    const noteEl = document.getElementById("cancel-order-stage-note");
    if (stage === "Order Placed") {
      noteEl.textContent = "Your order has not been packed yet. Cancelling now takes effect immediately and initiates a full refund if prepaid.";
    } else if (stage === "Packed") {
      noteEl.textContent = "Your order is already packed at our club dispatch desk. Cancelling now halts handoff and moves prepaid payments to Refund Initiated.";
    } else {
      noteEl.textContent = "Your order has been dispatched. Cancelling now alerts our courier/dispatch team to intercept or process your full refund upon return.";
    }
    const errEl = document.getElementById("cancel-order-error");
    if (errEl) {
      errEl.textContent = "";
      errEl.classList.remove("show");
    }
    const customNote = document.getElementById("cancel-reason-note");
    if (customNote) customNote.value = "";
    cancelModal.classList.add("open");
    cancelModal.setAttribute("aria-hidden", "false");
  }

  document.getElementById("cancel-order-close")?.addEventListener("click", closeCancelOrderModal);
  document.getElementById("cancel-order-keep-btn")?.addEventListener("click", closeCancelOrderModal);
  cancelModal?.addEventListener("click", (e) => {
    if (e.target === cancelModal) closeCancelOrderModal();
  });

  cancelForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const orderCode = document.getElementById("cancel-order-code").value;
    const baseReason = document.getElementById("cancel-reason-select").value;
    const note = document.getElementById("cancel-reason-note").value.trim();
    const fullReason = note ? `${baseReason} — ${note}` : baseReason;
    const confirmBtn = document.getElementById("cancel-order-confirm-btn");
    const errEl = document.getElementById("cancel-order-error");
    if (errEl) {
      errEl.textContent = "";
      errEl.classList.remove("show");
    }
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = "Cancelling...";
    }
    try {
      const res = await API.cancelOrder(orderCode, fullReason);
      if (res.bundle) bundle = res.bundle;
      closeCancelOrderModal();
      renderProfile();
      showToast(res.message || "Order cancelled.", "success");
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || "Could not cancel order.";
        errEl.classList.add("show");
      }
    } finally {
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = "Confirm Cancellation";
      }
    }
  });

  window.addEventListener("ironforge:support_created", (e) => {
    if (e.detail?.tickets) {
      bundle.support_tickets = e.detail.tickets;
      renderProfile();
    }
  });

  // Check in today button
  document.getElementById("streak-checkin-btn")?.addEventListener("click", async () => {
    const btn = document.getElementById("streak-checkin-btn");
    if (btn) btn.disabled = true;
    try {
      bundle = await API.checkin();
      renderProfile();
      if (bundle.streak?.just_checked_in) {
        playStreakCelebration(bundle.streak);
      }
    } catch (err) {
      if (btn) btn.disabled = false;
      showToast(err.message, "error");
    }
  });

  renderProfile();
  const pendingCelebration = consumeStreakCelebration();
  if (pendingCelebration && pendingCelebration.just_checked_in && bundle.streak) {
    renderStreakCard({ ...bundle.streak, just_checked_in: true }, true);
    playStreakCelebration({
      ...bundle.streak,
      just_checked_in: true,
      milestone: pendingCelebration.milestone || bundle.streak.milestone,
    });
  }
  await loadSchedule();
});
