/**
 * AKAI LIFT — Unified Client API & Offline Fallback Layer
 * Uses the Python SQLite REST API when served via server.py, and seamlessly
 * falls back to localStorage when opened directly as static files.
 */

(function (global) {
  const TOKEN_KEY = "ironforge_token";
  const STORAGE_KEY = "ironforge_local_db_v1";
  const CART_KEY = "ironforge_cart_v1";
  const COUPON_KEY = "ironforge_coupon_v1";
  const FREE_SHIPPING_THRESHOLD = 1999;
  const FLAT_SHIPPING_FEE = 99;
  const STREAK_CELEBRATE_KEY = "ironforge_streak_celebrate";
  const STREAK_MILESTONES = [3, 7, 14, 30, 60, 100];

  function formatInr(val) {
    return `₹${Number(val || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function getISTDateString(offsetDays = 0) {
    const istMs = Date.now() + 5.5 * 3600 * 1000 + offsetDays * 86400 * 1000;
    return new Date(istMs).toISOString().slice(0, 10);
  }

  function getWeekdayLabel(isoDate) {
    const [y, m, d] = isoDate.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dt.getUTCDay()];
  }

  const DEFAULT_PRODUCTS = [
    {
      id: "prod-whey",
      name: "Akai Lift Whey Isolate (2 kg)",
      category: "Protein & Supplements",
      price: 2499.0,
      hsn_code: "2106",
      badge: "Best Seller",
      description: "27g grass-fed whey protein isolate per scoop, cold-filtered with zero added sugar.",
      variants: ["Double Chocolate", "Vanilla Bean", "Unflavored"],
      icon: "🥤",
      image: "assets/products/whey-isolate.jpg",
    },
    {
      id: "prod-creatine",
      name: "Micronized Creatine (500 g)",
      category: "Protein & Supplements",
      price: 1199.0,
      hsn_code: "2106",
      badge: "100 Servings",
      description: "100% pure micronized creatine monohydrate (5g/scoop) for strength and ATP power.",
      variants: ["Unflavored", "Citrus"],
      icon: "⚡",
      image: "assets/products/creatine-tub.jpg",
    },
    {
      id: "prod-pre",
      name: "Ignition Pre-Workout Complex",
      category: "Protein & Supplements",
      price: 1599.0,
      hsn_code: "2106",
      badge: "High Focus",
      description: "Clean nitric-oxide pump, 3.2g beta-alanine, and 200mg natural caffeine.",
      variants: ["Watermelon", "Blueberry Ice"],
      icon: "🔥",
      image: "assets/products/preworkout-jar.jpg",
    },
    {
      id: "prod-eaa",
      name: "Electrolyte + EAA Hydration",
      category: "Protein & Supplements",
      price: 1299.0,
      hsn_code: "2106",
      badge: "Intra-Workout",
      description: "Complete essential amino acid spectrum plus sodium, potassium, and magnesium.",
      variants: ["Lemon Lime", "Mixed Berry"],
      icon: "💧",
      image: "assets/products/hydration-eaa.jpg",
    },
    {
      id: "prod-belt",
      name: "Pro Leather Lifting Belt (10mm)",
      category: "Gym Gear & Essentials",
      price: 2899.0,
      hsn_code: "4203",
      badge: "Competition Spec",
      description: "Heavy-duty suede-lined 10mm lifting belt engineered for maximal squat and deadlift bracing.",
      variants: ["Small", "Medium", "Large"],
      icon: "🏋️",
      image: "assets/products/lifting-belt.jpg",
    },
    {
      id: "prod-wraps",
      name: "Wrist Wraps & Lifting Straps",
      category: "Gym Gear & Essentials",
      price: 899.0,
      hsn_code: "6217",
      badge: "Bundle",
      description: "Competition-grade elastic wrist wraps paired with padded heavy-duty lifting straps.",
      variants: ["Standard Pair"],
      icon: "🥊",
      image: "assets/products/wrist-wraps.jpg",
    },
    {
      id: "prod-shaker",
      name: "Matte Steel Shaker (750 ml)",
      category: "Gym Gear & Essentials",
      price: 799.0,
      hsn_code: "7323",
      badge: "Insulated",
      description: "Double-wall stainless steel shaker bottle with silent internal vortex mixer.",
      variants: ["Carbon Black", "Platinum"],
      icon: "🧊",
      image: "assets/products/steel-shaker.jpg",
    },
    {
      id: "prod-rope",
      name: "Speed Jump Rope & Chalk Kit",
      category: "Gym Gear & Essentials",
      price: 699.0,
      hsn_code: "9506",
      badge: "Conditioning",
      description: "Ball-bearing coated steel speed cable paired with 2 pure magnesium chalk blocks.",
      variants: ["Standard Kit"],
      icon: "🪢",
      image: "assets/products/jump-rope-chalk.jpg",
    },
  ];

  const LOCAL_COUPONS = {
    EVE10: { code: "EVE10", title: "10% Off Entire Cart", type: "percent", value: 10, minOrder: 0, categoryFilter: "" },
    FIRST200: { code: "FIRST200", title: "₹200 Flat Off Above ₹1,499", type: "flat", value: 200, minOrder: 1499, categoryFilter: "" },
    PRO15: { code: "PRO15", title: "15% Off Protein & Supplements", type: "percent", value: 15, minOrder: 0, categoryFilter: "Protein & Supplements" },
    FORGE10: { code: "FORGE10", title: "10% Off Member Promo", type: "percent", value: 10, minOrder: 0, categoryFilter: "" },
  };

  const DEFAULT_PLANS = {
    essential: {
      id: "essential",
      name: "Essential",
      monthly_price: 1499,
      annual_price: 1199,
      perks: [
        "24/7 Main Gym Floor Access",
        "Locker Rooms & Showers",
        "2 Group Classes / Month",
        "Digital Check-In Pass",
      ],
    },
    performance: {
      id: "performance",
      name: "Performance",
      monthly_price: 2999,
      annual_price: 2399,
      perks: [
        "Unlimited Group & HIIT Classes",
        "24/7 All-Zone Floor Access",
        "Monthly InBody & Goal Check-In",
        "Sauna & Recovery Lounge",
      ],
    },
    elite: {
      id: "elite",
      name: "Elite All-Access",
      monthly_price: 4999,
      annual_price: 3999,
      perks: [
        "Everything in Performance",
        "4x 1-on-1 Personal Training / Mo",
        "Cold Plunge & Contrast Therapy",
        "Custom Nutrition & Guest Passes",
      ],
    },
  };

  const DEFAULT_CLASSES = [
    { id: "cls-mon-1", title: "Barbell Foundations", category: "Strength", day_of_week: "Monday", time_slot: "06:30 AM", duration: "50 min", coach: "Marcus Vance", capacity: 16, location: "Main Lifting Platform", booked_count: 4 },
    { id: "cls-mon-2", title: "Metcon Engine 45", category: "HIIT", day_of_week: "Monday", time_slot: "05:30 PM", duration: "45 min", coach: "Elena Rostova", capacity: 20, location: "Turf Conditioning Zone", booked_count: 7 },
    { id: "cls-mon-3", title: "Evening Mobility Flow", category: "Mobility", day_of_week: "Monday", time_slot: "07:15 PM", duration: "45 min", coach: "Sora Takahashi", capacity: 18, location: "Studio B", booked_count: 5 },
    { id: "cls-tue-1", title: "Olympic Snatch & C&J", category: "Strength", day_of_week: "Tuesday", time_slot: "07:00 AM", duration: "60 min", coach: "Marcus Vance", capacity: 12, location: "Olympic Bay", booked_count: 3 },
    { id: "cls-tue-2", title: "Heavy Bag Boxing", category: "Combat", day_of_week: "Tuesday", time_slot: "06:00 PM", duration: "50 min", coach: "Darius Cole", capacity: 16, location: "Combat Ring", booked_count: 6 },
    { id: "cls-wed-1", title: "Hypertrophy Upper/Lower", category: "Strength", day_of_week: "Wednesday", time_slot: "06:30 AM", duration: "55 min", coach: "Marcus Vance", capacity: 16, location: "Main Lifting Platform", booked_count: 5 },
    { id: "cls-wed-2", title: "Sled & Kettlebell Burn", category: "HIIT", day_of_week: "Wednesday", time_slot: "05:30 PM", duration: "45 min", coach: "Elena Rostova", capacity: 18, location: "Turf Conditioning Zone", booked_count: 8 },
    { id: "cls-thu-1", title: "Athletic Core & Spine", category: "Mobility", day_of_week: "Thursday", time_slot: "07:30 AM", duration: "45 min", coach: "Sora Takahashi", capacity: 18, location: "Studio B", booked_count: 4 },
    { id: "cls-thu-2", title: "Muay Thai Conditioning", category: "Combat", day_of_week: "Thursday", time_slot: "06:30 PM", duration: "60 min", coach: "Darius Cole", capacity: 16, location: "Combat Ring", booked_count: 6 },
    { id: "cls-fri-1", title: "Deadlift & Posterior Lab", category: "Strength", day_of_week: "Friday", time_slot: "06:30 AM", duration: "55 min", coach: "Marcus Vance", capacity: 14, location: "Main Lifting Platform", booked_count: 4 },
    { id: "cls-fri-2", title: "Friday Night Sweat", category: "HIIT", day_of_week: "Friday", time_slot: "05:30 PM", duration: "50 min", coach: "Elena Rostova", capacity: 22, location: "Turf Conditioning Zone", booked_count: 9 },
    { id: "cls-sat-1", title: "Weekend Warrior Team WOD", category: "HIIT", day_of_week: "Saturday", time_slot: "09:00 AM", duration: "60 min", coach: "Elena Rostova", capacity: 24, location: "Turf Conditioning Zone", booked_count: 10 },
    { id: "cls-sat-2", title: "Sparring & Footwork", category: "Combat", day_of_week: "Saturday", time_slot: "11:00 AM", duration: "60 min", coach: "Darius Cole", capacity: 14, location: "Combat Ring", booked_count: 5 },
    { id: "cls-sun-1", title: "Deep Stretch & Breathwork", category: "Mobility", day_of_week: "Sunday", time_slot: "10:00 AM", duration: "60 min", coach: "Sora Takahashi", capacity: 20, location: "Recovery Studio", booked_count: 6 },
  ];

  let backendMode = null; // null | "api" | "local"

  async function detectBackend() {
    if (backendMode) return backendMode;
    if (window.location.protocol === "file:") {
      backendMode = "local";
      return backendMode;
    }
    try {
      const res = await fetch("/api/health", { method: "GET" });
      if (res.ok) {
        backendMode = "api";
        return backendMode;
      }
    } catch (_) {
      // Fallback to localStorage
    }
    backendMode = "local";
    return backendMode;
  }

  function getLocalDB() {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      try {
        return JSON.parse(raw);
      } catch (_) {}
    }
    const seeded = {
      users: [],
      sessions: {},
      bookings: [],
      workouts: [],
      inquiries: [],
      orders: [],
      favorites: [],
      checkins: [],
      nextUserId: 1,
      nextBookingId: 1,
      nextWorkoutId: 1,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded));
    return seeded;
  }

  function saveLocalDB(db) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  }

  function sanitizeLocalUser(u) {
    const plan = DEFAULT_PLANS[u.plan_id] || DEFAULT_PLANS.essential;
    const copy = { ...u };
    delete copy.password;
    copy.plan_name = plan.name;
    copy.membership_status = u.membership_status || "active";
    return copy;
  }

  function recordLocalCheckin(db, userId) {
    db.checkins = db.checkins || [];
    const todayStr = getISTDateString(0);
    if (db.checkins.some((c) => c.user_id === userId && c.checkin_date === todayStr)) {
      return false;
    }
    db.checkins.push({ user_id: userId, checkin_date: todayStr });
    return true;
  }

  function computeLocalStreak(db, userId, justCheckedIn = false) {
    const dates = Array.from(
      new Set((db.checkins || []).filter((c) => c.user_id === userId).map((c) => c.checkin_date))
    ).sort();
    const dateSet = new Set(dates);
    const todayStr = getISTDateString(0);
    const yesterdayStr = getISTDateString(-1);
    const checkedInToday = dateSet.has(todayStr);

    let current = 0;
    let offset = checkedInToday ? 0 : dateSet.has(yesterdayStr) ? -1 : null;
    while (offset !== null && dateSet.has(getISTDateString(offset))) {
      current += 1;
      offset -= 1;
    }

    let longest = 0;
    let run = 0;
    let prevMs = null;
    for (const ds of dates) {
      const [y, m, d] = ds.split("-").map(Number);
      const ms = Date.UTC(y, m - 1, d);
      if (prevMs !== null && Math.round((ms - prevMs) / 86400000) === 1) run += 1;
      else run = 1;
      if (run > longest) longest = run;
      prevMs = ms;
    }

    const last_7_days = [];
    for (let off = -6; off <= 0; off += 1) {
      const ds = getISTDateString(off);
      last_7_days.push({ date: ds, label: getWeekdayLabel(ds), done: dateSet.has(ds) });
    }
    const milestone = justCheckedIn && STREAK_MILESTONES.includes(current) ? current : null;
    return {
      current,
      longest,
      checked_in_today: checkedInToday,
      total_days: dates.length,
      last_7_days,
      just_checked_in: Boolean(justCheckedIn),
      milestone,
    };
  }

  function buildLocalBundle(db, userId, justCheckedIn = false) {
    const u = db.users.find((x) => x.id === userId);
    if (!u) return null;
    const userBookings = db.bookings
      .filter((b) => b.user_id === userId)
      .map((b) => {
        const cls = DEFAULT_CLASSES.find((c) => c.id === b.class_id);
        return cls ? { ...cls, booking_id: b.booking_id, booked_at: b.booked_at } : null;
      })
      .filter(Boolean);
    const userWorkouts = db.workouts
      .filter((w) => w.user_id === userId)
      .sort((a, b) => (b.workout_date + b.id).localeCompare(a.workout_date + a.id));
    const userFavs = (db.favorites || [])
      .filter((f) => f.user_id === userId)
      .map((f) => {
        const prod = DEFAULT_PRODUCTS.find((p) => p.id === f.product_id) || {};
        return {
          product_id: f.product_id,
          name: prod.name || f.product_id,
          category: prod.category || "Shop Item",
          price: Number(prod.price || 0),
          image: prod.image || "",
          icon: prod.icon || "🏋️",
          saved_at: f.saved_at || "",
        };
      });
    return {
      user: sanitizeLocalUser(u),
      bookings: userBookings,
      workouts: userWorkouts,
      orders: (db.orders || []).filter((o) => o.user_id === userId),
      favorites: userFavs,
      support_tickets: (db.support_tickets || []).filter((t) => t.user_id === userId),
      streak: computeLocalStreak(db, userId, justCheckedIn),
    };
  }

  function getLocalAuthUserId(db) {
    const token = getToken();
    if (!token) return null;
    return db.sessions[token] || null;
  }

  function getToken() {
    return localStorage.getItem(TOKEN_KEY) || "";
  }

  function setToken(token) {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  }

  async function apiFetch(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(path, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && token && path !== "/api/auth/login") {
      setToken("");
      window.location.href = "/error.html?code=401";
      throw new Error(data.error || "Session expired.");
    }
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  const GymAPI = {
    PLANS: DEFAULT_PLANS,

    isLoggedIn() {
      return Boolean(getToken());
    },

    async getClasses() {
      const mode = await detectBackend();
      if (mode === "api") {
        const headers = {};
        if (getToken()) headers.Authorization = `Bearer ${getToken()}`;
        const res = await fetch("/api/classes", { headers });
        return res.json();
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      const userBooked = new Set(db.bookings.filter((b) => b.user_id === uid).map((b) => b.class_id));
      const classes = DEFAULT_CLASSES.map((c) => {
        const extra = db.bookings.filter((b) => b.class_id === c.id && b.user_id !== 1).length;
        const booked = c.booked_count + extra;
        return {
          ...c,
          booked_count: booked,
          spots_left: Math.max(0, c.capacity - booked),
          is_booked: userBooked.has(c.id),
        };
      });
      return { classes, plans: DEFAULT_PLANS };
    },

    async signup(payload) {
      const mode = await detectBackend();
      if (mode === "api") {
        const res = await apiFetch("/api/auth/signup", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setToken(res.token);
        return res;
      }
      const db = getLocalDB();
      const email = String(payload.email || "").trim().toLowerCase();
      if (db.users.some((u) => u.email === email)) {
        throw new Error("An account with this email already exists.");
      }
      if (!payload.full_name || payload.full_name.trim().length < 2) {
        throw new Error("Please enter your full name.");
      }
      if (!payload.password || payload.password.length < 6) {
        throw new Error("Password must be at least 6 characters.");
      }
      const id = db.nextUserId++;
      const newUser = {
        id,
        member_code: `AL-2026-${1000 + Math.floor(Math.random() * 8999)}`,
        full_name: payload.full_name.trim(),
        email,
        phone: (payload.phone || "").trim(),
        password: payload.password,
        avatar_color: "#212529",
        bio: "",
        fitness_goal: payload.fitness_goal || "Muscle Gain",
        experience_level: payload.experience_level || "Beginner",
        age: 26,
        gender: "prefer_not",
        height_cm: 175,
        weight_kg: 75,
        target_weight_kg: 72,
        emergency_contact: "",
        plan_id: DEFAULT_PLANS[payload.plan_id] ? payload.plan_id : "performance",
        billing_cycle: payload.billing_cycle === "annual" ? "annual" : "monthly",
        membership_status: "paused",
        member_since: new Date().toISOString().slice(0, 10),
      };
      db.users.push(newUser);
      const token = "local_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
      db.sessions[token] = id;
      const justChecked = recordLocalCheckin(db, id);
      saveLocalDB(db);
      setToken(token);
      return { ...buildLocalBundle(db, id, justChecked), token };
    },

    async login(email, password) {
      const mode = await detectBackend();
      if (mode === "api") {
        const res = await apiFetch("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ email, password }),
        });
        setToken(res.token);
        return res;
      }
      const db = getLocalDB();
      const normalized = String(email || "").trim().toLowerCase();
      const user = db.users.find((u) => u.email === normalized && u.password === password);
      if (!user) {
        throw new Error("Invalid email or password.");
      }
      const token = "local_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
      db.sessions[token] = user.id;
      const justChecked = recordLocalCheckin(db, user.id);
      saveLocalDB(db);
      setToken(token);
      return { ...buildLocalBundle(db, user.id, justChecked), token };
    },

    async getConfig() {
      const mode = await detectBackend();
      if (mode === "api") {
        try {
          return await apiFetch("/api/config");
        } catch (_) {
          return { google_enabled: false, google_client_id: "", gmail_alerts_enabled: false };
        }
      }
      return { google_enabled: false, google_client_id: "", gmail_alerts_enabled: false, offline_mode: true };
    },

    async googleAuth(credential, extras = {}) {
      const mode = await detectBackend();
      if (mode !== "api") {
        throw new Error("Google Sign-In requires running the Python server (python server.py).");
      }
      const res = await apiFetch("/api/auth/google", {
        method: "POST",
        body: JSON.stringify({ credential, ...extras }),
      });
      setToken(res.token);
      return res;
    },

    async checkin() {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch("/api/checkin", { method: "POST", body: "{}" });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Authentication required.");
      const justChecked = recordLocalCheckin(db, uid);
      saveLocalDB(db);
      return buildLocalBundle(db, uid, justChecked);
    },

    async logout() {
      const mode = await detectBackend();
      if (mode === "api") {
        try {
          await apiFetch("/api/auth/logout", { method: "POST", body: "{}" });
        } catch (_) {}
      } else {
        const db = getLocalDB();
        const t = getToken();
        if (t && db.sessions[t]) {
          delete db.sessions[t];
          saveLocalDB(db);
        }
      }
      setToken("");
    },

    async getProfile() {
      if (!getToken()) return null;
      const mode = await detectBackend();
      if (mode === "api") {
        try {
          return await apiFetch("/api/profile");
        } catch (err) {
          setToken("");
          return null;
        }
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) {
        setToken("");
        return null;
      }
      return buildLocalBundle(db, uid);
    },

    async updateProfile(fields) {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch("/api/profile", {
          method: "PUT",
          body: JSON.stringify(fields),
        });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Authentication required.");
      const user = db.users.find((u) => u.id === uid);
      Object.assign(user, fields);
      saveLocalDB(db);
      return buildLocalBundle(db, uid);
    },

    async updateMembership(_plan_id, _billing_cycle) {
      throw new Error("Payment is required to purchase or switch membership plans. Complete checkout first.");
    },

    getMembershipCheckoutUrl(planId, billingCycle = "monthly", isSignedIn = false) {
      const cleanPlan = DEFAULT_PLANS[planId] ? planId : "performance";
      const cleanCycle = billingCycle === "annual" ? "annual" : "monthly";
      const checkoutPath = `checkout.html?type=membership&plan=${encodeURIComponent(cleanPlan)}&billing=${encodeURIComponent(cleanCycle)}`;
      if (isSignedIn) return checkoutPath;
      return `auth.html?mode=signup&plan=${encodeURIComponent(cleanPlan)}&billing=${encodeURIComponent(cleanCycle)}&next=${encodeURIComponent(checkoutPath)}`;
    },

    async changePassword(current_password, new_password) {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch("/api/auth/change-password", {
          method: "POST",
          body: JSON.stringify({ current_password, new_password }),
        });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Authentication required.");
      const user = db.users.find((u) => u.id === uid);
      if (user.password !== current_password) throw new Error("Current password is incorrect.");
      if (!new_password || new_password.length < 6) throw new Error("New password must be at least 6 characters.");
      user.password = new_password;
      saveLocalDB(db);
      return { ok: true, message: "Password updated successfully." };
    },

    async bookClass(class_id) {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch("/api/bookings", {
          method: "POST",
          body: JSON.stringify({ class_id }),
        });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Please log in to book classes.");
      if (!db.bookings.some((b) => b.user_id === uid && b.class_id === class_id)) {
        db.bookings.push({
          booking_id: db.nextBookingId++,
          user_id: uid,
          class_id,
          booked_at: new Date().toISOString(),
        });
        saveLocalDB(db);
      }
      return buildLocalBundle(db, uid);
    },

    async cancelBooking(idOrClassId) {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch(`/api/bookings/${encodeURIComponent(idOrClassId)}`, {
          method: "DELETE",
        });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Authentication required.");
      db.bookings = db.bookings.filter(
        (b) => !(b.user_id === uid && (b.class_id === idOrClassId || String(b.booking_id) === String(idOrClassId)))
      );
      saveLocalDB(db);
      return buildLocalBundle(db, uid);
    },

    async toggleFavorite(product_id, action = "toggle") {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch("/api/favorites", {
          method: "POST",
          body: JSON.stringify({ product_id, action }),
        });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Please log in to save favorites.");
      db.favorites = db.favorites || [];
      const idx = db.favorites.findIndex((f) => f.user_id === uid && f.product_id === product_id);
      if (action === "remove" || (action === "toggle" && idx >= 0)) {
        if (idx >= 0) db.favorites.splice(idx, 1);
      } else if (idx < 0) {
        db.favorites.unshift({ user_id: uid, product_id, saved_at: new Date().toISOString() });
      }
      saveLocalDB(db);
      return buildLocalBundle(db, uid);
    },

    async logWorkout(payload) {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch("/api/workouts", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Authentication required.");
      db.workouts.unshift({
        id: db.nextWorkoutId++,
        user_id: uid,
        title: payload.title,
        category: payload.category || "Strength",
        duration_min: Number(payload.duration_min) || 45,
        calories: Number(payload.calories) || 300,
        workout_date: payload.workout_date || new Date().toISOString().slice(0, 10),
        notes: payload.notes || "",
      });
      saveLocalDB(db);
      return buildLocalBundle(db, uid);
    },

    async deleteWorkout(id) {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch(`/api/workouts/${encodeURIComponent(id)}`, { method: "DELETE" });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Authentication required.");
      db.workouts = db.workouts.filter((w) => !(w.user_id === uid && String(w.id) === String(id)));
      saveLocalDB(db);
      return buildLocalBundle(db, uid);
    },

    async submitContact(payload) {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch("/api/contact", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      const db = getLocalDB();
      db.inquiries.push({ ...payload, created_at: new Date().toISOString() });
      saveLocalDB(db);
      return { ok: true, message: "Request received! Our coaching desk will reach out shortly." };
    },

    PRODUCTS: DEFAULT_PRODUCTS,

    async getProducts() {
      const mode = await detectBackend();
      if (mode === "api") {
        try {
          const res = await fetch("/api/products");
          if (res.ok) return res.json();
        } catch (_) {}
      }
      return { products: DEFAULT_PRODUCTS };
    },

    getCart() {
      try {
        const raw = localStorage.getItem(CART_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(parsed)) return [];
        const byId = Object.fromEntries(DEFAULT_PRODUCTS.map((p) => [p.id, p]));
        return parsed.map((it) => {
          const def = byId[it.id];
          if (def && (!it.category || Number(it.price) < 200)) {
            return { ...it, price: Number(def.price), category: def.category, hsn_code: def.hsn_code || "2106" };
          }
          return it;
        });
      } catch (_) {
        return [];
      }
    },

    getAppliedCoupon() {
      try {
        return String(localStorage.getItem(COUPON_KEY) || "").trim().toUpperCase();
      } catch (_) {
        return "";
      }
    },

    setAppliedCoupon(code) {
      const clean = String(code || "").trim().toUpperCase();
      try {
        if (clean) localStorage.setItem(COUPON_KEY, clean);
        else localStorage.removeItem(COUPON_KEY);
      } catch (_) {}
      return clean;
    },

    saveCart(items) {
      localStorage.setItem(CART_KEY, JSON.stringify(items));
      syncCartBadge();
    },

    addToCart(product, variant, qty = 1) {
      const items = this.getCart();
      const v = variant || (product.variants && product.variants[0]) || "Standard";
      const key = `${product.id}::${v}`;
      const existing = items.find((i) => i.key === key);
      if (existing) {
        existing.qty = Math.min(25, existing.qty + qty);
      } else {
        items.push({
          key,
          id: product.id,
          name: product.name,
          category: product.category || "Protein & Supplements",
          hsn_code: product.hsn_code || "2106",
          price: Number(product.price),
          variant: v,
          icon: product.icon || "🏋️",
          image: product.image || "",
          qty: Math.max(1, qty),
        });
      }
      this.saveCart(items);
      return items;
    },

    updateCartQty(key, delta) {
      let items = this.getCart();
      items = items
        .map((i) => (i.key === key ? { ...i, qty: i.qty + delta } : i))
        .filter((i) => i.qty > 0);
      this.saveCart(items);
      return items;
    },

    removeFromCart(key) {
      const items = this.getCart().filter((i) => i.key !== key);
      this.saveCart(items);
      return items;
    },

    clearCart() {
      localStorage.removeItem(CART_KEY);
      localStorage.removeItem(COUPON_KEY);
      syncCartBadge();
    },

    computeTotals(items, userBundle = null, promoCode = "", paymentMethod = "card", isPickup = false, taxRate = 18) {
      const byId = Object.fromEntries(DEFAULT_PRODUCTS.map((p) => [p.id, p]));
      const normItems = (items || []).map((i) => {
        const def = byId[i.id];
        const qty = Math.max(1, Number(i.qty) || 1);
        const price = Number(i.price) || (def ? Number(def.price) : 0);
        return {
          ...i,
          category: i.category || (def ? def.category : "Protein & Supplements"),
          qty,
          price,
          lineTotal: +(price * qty).toFixed(2),
        };
      });

      const subtotal = +normItems.reduce((s, i) => s + i.lineTotal, 0).toFixed(2);
      const totalsByPid = {};
      normItems.forEach((i) => {
        totalsByPid[i.id] = +(Number(totalsByPid[i.id] || 0) + i.lineTotal).toFixed(2);
      });

      const comboPids = new Set();
      const bundleNames = [];
      if (totalsByPid["prod-whey"] && totalsByPid["prod-shaker"]) {
        comboPids.add("prod-whey");
        comboPids.add("prod-shaker");
        bundleNames.push("Whey Isolate + Steel Shaker");
      }
      if (totalsByPid["prod-pre"] && totalsByPid["prod-eaa"]) {
        comboPids.add("prod-pre");
        comboPids.add("prod-eaa");
        bundleNames.push("Pre-Workout + Hydration EAA");
      }
      let bundleEligible = 0;
      comboPids.forEach((pid) => {
        bundleEligible += totalsByPid[pid] || 0;
      });
      const bundleDiscount = bundleEligible > 0 ? +(bundleEligible * 0.1).toFixed(2) : 0;
      const bundleBadge = bundleNames.length ? `Combo Deal Applied: -10% (${bundleNames.join(" & ")})` : "";

      const cleanCode = String(promoCode || "").trim().toUpperCase();
      let couponDiscount = 0;
      let couponValid = false;
      let couponTitle = "";
      let couponMessage = "";
      if (cleanCode) {
        const c = LOCAL_COUPONS[cleanCode];
        if (!c) {
          couponMessage = `Coupon "${cleanCode}" is invalid. Try EVE10, FIRST200, or PRO15.`;
        } else if (subtotal < c.minOrder) {
          const need = +(c.minOrder - subtotal).toFixed(2);
          couponMessage = `${cleanCode} requires ₹${c.minOrder.toLocaleString("en-IN")} minimum (add ₹${need.toLocaleString("en-IN")} more).`;
        } else if (c.categoryFilter) {
          let eligibleCat = 0;
          normItems.forEach((it) => {
            if (it.category === c.categoryFilter) {
              const itemBundle = comboPids.has(it.id) ? +(it.lineTotal * 0.1).toFixed(2) : 0;
              eligibleCat += Math.max(0, it.lineTotal - itemBundle);
            }
          });
          if (eligibleCat <= 0) {
            couponMessage = `${cleanCode} applies only to ${c.categoryFilter} products.`;
          } else {
            couponValid = true;
            couponTitle = c.title;
            couponDiscount = c.type === "flat"
              ? Math.min(+eligibleCat.toFixed(2), c.value)
              : +(eligibleCat * (c.value / 100)).toFixed(2);
            couponMessage = `${cleanCode} applied: ${couponTitle}!`;
          }
        } else {
          const afterBundle = Math.max(0, +(subtotal - bundleDiscount).toFixed(2));
          couponValid = true;
          couponTitle = c.title;
          couponDiscount = c.type === "flat"
            ? Math.min(afterBundle, c.value)
            : +(afterBundle * (c.value / 100)).toFixed(2);
          couponMessage = `${cleanCode} applied: ${couponTitle}!`;
        }
      }

      const discount = +Math.min(subtotal, bundleDiscount + couponDiscount).toFixed(2);
      const taxableAmount = +Math.max(0, subtotal - discount).toFixed(2);
      const cleanTax = Math.max(0, Number(taxRate) || 0);
      const taxAmount = +(taxableAmount * (cleanTax / 100)).toFixed(2);
      const cgstAmount = +(taxAmount / 2).toFixed(2);
      const sgstAmount = +(taxAmount - cgstAmount).toFixed(2);
      const freeShippingUnlocked = taxableAmount >= FREE_SHIPPING_THRESHOLD;
      const amountToFreeShipping = +Math.max(0, FREE_SHIPPING_THRESHOLD - taxableAmount).toFixed(2);
      const shipping = !normItems.length || isPickup || freeShippingUnlocked ? 0 : FLAT_SHIPPING_FEE;
      const total = +(taxableAmount + taxAmount + shipping).toFixed(2);

      return {
        subtotal,
        bundleDiscount,
        bundleApplied: bundleNames.length > 0,
        bundleBadge,
        couponCode: couponValid ? cleanCode : "",
        couponTitle,
        couponDiscount,
        couponValid,
        couponMessage,
        discount,
        taxableAmount,
        taxRate: cleanTax,
        taxAmount,
        cgstAmount,
        sgstAmount,
        freeShippingThreshold: FREE_SHIPPING_THRESHOLD,
        amountToFreeShipping,
        freeShippingUnlocked,
        shipping,
        total,
        discountReason: [
          bundleDiscount > 0 ? "Combo Deal (-10%)" : "",
          couponDiscount > 0 ? `Coupon ${cleanCode}` : "",
        ]
          .filter(Boolean)
          .join(" + "),
      };
    },

    async validateCoupon(promoCode, items, paymentMethod = "card", isPickup = false) {
      const mode = await detectBackend();
      if (mode === "api") {
        const res = await fetch("/api/coupons/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            promo_code: promoCode,
            items: (items || []).map((i) => ({ id: i.id, variant: i.variant, qty: i.qty })),
            payment_method: paymentMethod,
            is_pickup: isPickup,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not validate coupon.");
        return data;
      }
      const pricing = this.computeTotals(items, null, promoCode, paymentMethod, isPickup, 18);
      return {
        valid: pricing.couponValid,
        message: pricing.couponMessage || "Pricing checked.",
        pricing: {
          subtotal: pricing.subtotal,
          bundle_discount: pricing.bundleDiscount,
          bundle_applied: pricing.bundleApplied,
          bundle_badge: pricing.bundleBadge,
          coupon_code: pricing.couponCode,
          coupon_title: pricing.couponTitle,
          coupon_discount: pricing.couponDiscount,
          coupon_valid: pricing.couponValid,
          coupon_message: pricing.couponMessage,
          discount: pricing.discount,
          taxable_amount: pricing.taxableAmount,
          tax_rate: pricing.taxRate,
          tax_amount: pricing.taxAmount,
          cgst_amount: pricing.cgstAmount,
          sgst_amount: pricing.sgstAmount,
          free_shipping_threshold: pricing.freeShippingThreshold,
          amount_to_free_shipping: pricing.amountToFreeShipping,
          free_shipping_unlocked: pricing.freeShippingUnlocked,
          shipping: pricing.shipping,
          total: pricing.total,
        },
      };
    },

    async getProductReviews(productId, verifiedOnly = false) {
      const mode = await detectBackend();
      if (mode === "api") {
        const qs = verifiedOnly ? "?verified_only=1" : "";
        const res = await fetch(`/api/products/${encodeURIComponent(productId)}/reviews${qs}`, { cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not load reviews.");
        return data;
      }
      return { product_id: productId, avg_rating: 0, review_count: 0, verified_count: 0, reviews: [] };
    },

    async submitProductReview(productId, payload) {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch(`/api/products/${encodeURIComponent(productId)}/reviews`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      throw new Error("Start server.py to submit verified product reviews.");
    },

    async placeOrder(payload) {
      const mode = await detectBackend();
      if (mode === "api") {
        const res = await apiFetch("/api/orders", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        this.clearCart();
        return res;
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Please log in to place your order.");
      const userObj = db.users.find((u) => u.id === uid) || null;
      const normalized = (payload.items || []).map((entry) => {
        const prod = DEFAULT_PRODUCTS.find((p) => p.id === entry.id) || entry;
        const qty = Math.max(1, Number(entry.qty) || 1);
        return {
          id: prod.id,
          name: prod.name,
          variant: entry.variant || "Standard",
          price: Number(prod.price),
          qty,
          line_total: +(Number(prod.price) * qty).toFixed(2),
        };
      });
      const totals = this.computeTotals(
        normalized,
        userObj ? { user: userObj } : null,
        payload.promo_code,
        payload.payment_method,
        String(payload.shipping_address || "").toLowerCase().includes("pickup")
      );
      const order = {
        order_code: `ORD-2026-${1000 + Math.floor(Math.random() * 8999)}`,
        invoice_number: `INV-2026-${10000 + Math.floor(Math.random() * 89999)}`,
        user_id: uid || null,
        customer_name: payload.customer_name,
        customer_email: payload.customer_email,
        shipping_address: payload.shipping_address,
        payment_method: payload.payment_method,
        payment_summary: payload.payment_summary || String(payload.payment_method).toUpperCase(),
        payment_status: payload.payment_method === "cod" ? "Pending" : "Paid",
        promo_code: String(payload.promo_code || "").toUpperCase(),
        tax_rate: totals.taxRate,
        tax_amount: totals.taxAmount,
        ...totals,
        items: normalized,
        status: "Pending",
        created_at: new Date().toISOString(),
      };
      db.orders = db.orders || [];
      db.orders.unshift(order);
      saveLocalDB(db);
      this.clearCart();
      return { order };
    },

    computeMembershipTotals(planId, billingCycle = "monthly", promoCode = "", taxRate = 18) {
      const cleanPlan = DEFAULT_PLANS[planId] ? planId : "performance";
      const plan = (this.PLANS && this.PLANS[cleanPlan]) || DEFAULT_PLANS[cleanPlan];
      const cycle = billingCycle === "annual" ? "annual" : "monthly";
      const monthlyRate = Number(plan.monthly_price || 1499);
      const annualRate = Number(plan.annual_price || monthlyRate);
      const subtotal = +(cycle === "annual" ? annualRate * 12 : monthlyRate).toFixed(2);
      const durationDays = cycle === "annual" ? 365 : 30;
      const cleanCode = String(promoCode || "").trim().toUpperCase();

      let couponDiscount = 0;
      let couponValid = false;
      let couponTitle = "";
      let couponMessage = "";
      if (cleanCode) {
        const c = LOCAL_COUPONS[cleanCode];
        if (!c) {
          couponMessage = `Coupon "${cleanCode}" is invalid. Try EVE10 or FIRST200.`;
        } else if (c.categoryFilter) {
          couponMessage = `${cleanCode} applies only to ${c.categoryFilter} products, not memberships.`;
        } else if (subtotal < c.minOrder) {
          const need = +(c.minOrder - subtotal).toFixed(2);
          couponMessage = `${cleanCode} requires ₹${c.minOrder.toLocaleString("en-IN")} minimum (add ₹${need.toLocaleString("en-IN")} more).`;
        } else {
          couponValid = true;
          couponTitle = c.title;
          couponDiscount = c.type === "flat"
            ? Math.min(subtotal, c.value)
            : +(subtotal * (c.value / 100)).toFixed(2);
          couponMessage = `${cleanCode} applied: ${couponTitle}!`;
        }
      }

      const taxableAmount = +Math.max(0, subtotal - couponDiscount).toFixed(2);
      const cleanTax = Math.max(0, Number(taxRate) || 0);
      const taxAmount = +(taxableAmount * (cleanTax / 100)).toFixed(2);
      const cgstAmount = +(taxAmount / 2).toFixed(2);
      const sgstAmount = +(taxAmount - cgstAmount).toFixed(2);
      const total = +(taxableAmount + taxAmount).toFixed(2);
      const variantLabel = cycle === "annual" ? "Annual Plan (12 Months · 20% Off)" : "Monthly Plan (30 Days)";
      const item = {
        id: `plan-${cleanPlan}`,
        name: `AKAI LIFT ${plan.name} Membership`,
        category: "Membership Plan",
        hsn_code: "999729",
        variant: variantLabel,
        price: subtotal,
        qty: 1,
        line_total: subtotal,
      };

      return {
        plan: {
          id: cleanPlan,
          name: plan.name,
          monthly_price: monthlyRate,
          annual_price: annualRate,
          perks: plan.perks || [],
          billing_cycle: cycle,
          duration_days: durationDays,
        },
        items: [item],
        subtotal,
        bundle_discount: 0,
        bundle_applied: false,
        bundle_badge: "",
        coupon_code: couponValid ? cleanCode : "",
        coupon_title: couponTitle,
        coupon_discount: couponDiscount,
        coupon_valid: couponValid,
        coupon_message: couponMessage,
        discount: couponDiscount,
        taxable_amount: taxableAmount,
        tax_rate: cleanTax,
        tax_amount: taxAmount,
        cgst_amount: cgstAmount,
        sgst_amount: sgstAmount,
        shipping: 0,
        total,
      };
    },

    async validateMembershipCoupon(planId, billingCycle = "monthly", promoCode = "") {
      const mode = await detectBackend();
      if (mode === "api") {
        const res = await fetch("/api/membership/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            plan_id: planId,
            billing_cycle: billingCycle,
            promo_code: promoCode,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not compute membership pricing.");
        return data;
      }
      const pricing = this.computeMembershipTotals(planId, billingCycle, promoCode, 18);
      return {
        valid: pricing.coupon_valid,
        message: pricing.coupon_message || "Membership pricing ready.",
        pricing,
      };
    },

    async checkoutMembership(payload) {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch("/api/membership/checkout", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Please log in to complete membership payment.");
      const userObj = db.users.find((u) => u.id === uid);
      if (!userObj) throw new Error("Member account not found.");
      const cleanPlan = DEFAULT_PLANS[payload.plan_id] ? payload.plan_id : "performance";
      const cleanCycle = payload.billing_cycle === "annual" ? "annual" : "monthly";
      const pricing = this.computeMembershipTotals(cleanPlan, cleanCycle, payload.promo_code, 18);

      userObj.plan_id = cleanPlan;
      userObj.billing_cycle = cleanCycle;
      userObj.membership_status = "active";

      const order = {
        order_code: `MEM-2026-${1000 + Math.floor(Math.random() * 8999)}`,
        invoice_number: `INV-2026-${10000 + Math.floor(Math.random() * 89999)}`,
        user_id: uid,
        customer_name: payload.customer_name || userObj.full_name,
        customer_email: payload.customer_email || userObj.email,
        shipping_address: "Club Membership Desk — 420 Forge District Blvd",
        payment_method: payload.payment_method,
        payment_summary: payload.payment_summary || String(payload.payment_method || "card").toUpperCase(),
        payment_status: payload.payment_method === "cod" ? "Pending" : "Paid",
        promo_code: pricing.coupon_code || "",
        tax_rate: pricing.tax_rate,
        tax_amount: pricing.tax_amount,
        cgst_amount: pricing.cgst_amount,
        sgst_amount: pricing.sgst_amount,
        subtotal: pricing.subtotal,
        discount: pricing.discount,
        coupon_discount: pricing.coupon_discount,
        bundle_discount: 0,
        shipping: 0,
        total: pricing.total,
        discount_reason: pricing.coupon_code ? `Coupon ${pricing.coupon_code}` : "",
        items: pricing.items,
        status: "Delivered",
        status_display: "Delivered",
        created_at: new Date().toISOString(),
      };
      db.orders = db.orders || [];
      db.orders.unshift(order);
      saveLocalDB(db);
      return { order, bundle: buildLocalBundle(db, uid), message: `${pricing.plan.name} membership activated!` };
    },

    async cancelOrder(orderCode, reason = "Cancelled by customer") {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch(`/api/orders/${encodeURIComponent(orderCode)}/cancel`, {
          method: "POST",
          body: JSON.stringify({ reason }),
        });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Please log in to cancel an order.");
      const idx = (db.orders || []).findIndex((o) => o.order_code === orderCode && o.user_id === uid);
      if (idx === -1) throw new Error("Order not found.");
      const ord = db.orders[idx];
      const curStage = ord.status_display || ord.status || "Order Placed";
      if (curStage === "Delivered") throw new Error("Delivered orders cannot be cancelled online.");
      if (curStage === "Cancelled") throw new Error("This order is already cancelled.");
      const now = new Date().toISOString();
      const hist = Array.isArray(ord.status_history) ? [...ord.status_history] : [];
      hist.push({ status: "Cancelled", at: now, from_stage: curStage, reason });
      ord.status = "Cancelled";
      ord.status_display = "Cancelled";
      ord.cancel_reason = reason;
      ord.cancelled_from_stage = curStage;
      ord.cancelled_at = now;
      ord.payment_status = ord.payment_status === "Paid" ? "Refund Initiated" : "Cancelled";
      ord.status_history = hist;
      saveLocalDB(db);
      return { order: ord, bundle: buildLocalBundle(db, uid), message: `Order cancelled from ${curStage}.` };
    },

    async submitSupportTicket(payload) {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch("/api/support", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      const now = new Date().toISOString();
      const ticket = {
        id: Date.now(),
        ticket_code: `SUP-2026-${1000 + Math.floor(Math.random() * 8999)}`,
        user_id: uid || null,
        order_code: String(payload.order_code || "").trim().toUpperCase(),
        name: payload.name,
        email: payload.email,
        phone: payload.phone || "",
        category: payload.category || "Other",
        subject: payload.subject,
        message: payload.message,
        status: "Open",
        admin_reply: "",
        created_at: now,
        updated_at: now,
      };
      db.support_tickets = db.support_tickets || [];
      db.support_tickets.unshift(ticket);
      saveLocalDB(db);
      return { ticket, tickets: db.support_tickets.filter((t) => !uid || t.user_id === uid) };
    },

    async getMySupportTickets() {
      const mode = await detectBackend();
      if (mode === "api") {
        return apiFetch("/api/support", { method: "GET" });
      }
      const db = getLocalDB();
      const uid = getLocalAuthUserId(db);
      if (!uid) throw new Error("Authentication required.");
      return { tickets: (db.support_tickets || []).filter((t) => t.user_id === uid) };
    },
  };

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(message, type = "success") {
    let container = document.getElementById("toast-container");
    if (!container) {
      container = document.createElement("div");
      container.id = "toast-container";
      container.className = "toast-container";
      document.body.appendChild(container);
    }
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("show"));
    setTimeout(() => {
      toast.classList.remove("show");
      setTimeout(() => toast.remove(), 300);
    }, 3400);
  }

  function calcBMI(weightKg, heightCm) {
    const h = Number(heightCm) / 100;
    const w = Number(weightKg);
    if (!h || !w || h <= 0 || w <= 0) return { bmi: 0, label: "—" };
    const bmi = +(w / (h * h)).toFixed(1);
    let label = "Healthy";
    if (bmi < 18.5) label = "Underweight";
    else if (bmi >= 25 && bmi < 30) label = "Overweight";
    else if (bmi >= 30) label = "Obese";
    return { bmi, label };
  }

  function getContrastText(hex) {
    const clean = String(hex || "#212529").replace("#", "");
    if (clean.length !== 6) return "#ffffff";
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.62 ? "#000000" : "#ffffff";
  }

  async function syncNavbarAuth(containerSelector = "#nav-auth-slot") {
    const slot = document.querySelector(containerSelector);
    if (!slot) return null;
    const bundle = await GymAPI.getProfile();
    if (bundle && bundle.user) {
      const u = bundle.user;
      const initials = u.full_name
        .split(" ")
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0].toUpperCase())
        .join("");
      const bg = u.avatar_color || "#212529";
      const fg = getContrastText(bg);
      slot.innerHTML = `
        <a href="profile.html" class="nav-user-pill" title="Open Member Profile">
          <span class="nav-avatar" style="background:${escapeHtml(bg)}; color:${fg};">${escapeHtml(initials || "AL")}</span>
          <span class="nav-user-meta">
            <strong>${escapeHtml(u.full_name.split(" ")[0])}</strong>
            <small>${escapeHtml(u.plan_name)}</small>
          </span>
        </a>
        <button type="button" class="btn btn-ghost btn-sm" id="nav-logout-btn">Log Out</button>
      `;
      const logoutBtn = document.getElementById("nav-logout-btn");
      if (logoutBtn) {
        logoutBtn.addEventListener("click", async () => {
          await GymAPI.logout();
          showToast("Signed out safely.", "info");
          setTimeout(() => {
            if (window.location.pathname.endsWith("profile.html")) {
              window.location.href = "auth.html";
            } else {
              window.location.reload();
            }
          }, 400);
        });
      }
      return bundle;
    } else {
      if (!slot.querySelector('a[href*="auth.html"]')) {
        slot.innerHTML = `
          <a href="auth.html?mode=login" class="btn btn-ghost btn-sm">Log In</a>
          <a href="auth.html?mode=signup" class="btn btn-primary btn-sm">Join Now</a>
        `;
      }
      return null;
    }
  }

  function syncCartBadge() {
    const count = GymAPI.getCart().reduce((s, i) => s + (Number(i.qty) || 0), 0);
    document.querySelectorAll(".cart-count-badge").forEach((el) => {
      el.textContent = String(count);
      el.style.display = count > 0 ? "inline-grid" : "none";
    });
  }

  const SVG_MINUS =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>';
  const SVG_PLUS =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
  const SVG_CLOSE =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>';

  function initCartDrawer(userBundle = null) {
    syncCartBadge();
    const openBtns = document.querySelectorAll("[data-open-cart]");
    if (!openBtns.length) return;

    let backdrop = document.getElementById("cart-backdrop");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.id = "cart-backdrop";
      backdrop.className = "drawer-backdrop";
      backdrop.innerHTML = `
        <aside class="cart-drawer" role="dialog" aria-label="Shopping Cart">
          <div class="cart-drawer-header">
            <div>
              <span class="eyebrow" style="margin-bottom:0.2rem;">Akai Lift Shop</span>
              <h3 style="margin:0; font-family:var(--font-display); text-transform:uppercase; font-size:1.55rem;">Your Gear &amp; Fuel Cart</h3>
            </div>
            <button type="button" class="modal-close" id="cart-close-btn" aria-label="Close Cart" style="position:static;">${SVG_CLOSE}</button>
          </div>
          <div class="cart-drawer-body" id="cart-drawer-items"></div>
          <div class="cart-drawer-footer" id="cart-drawer-footer"></div>
        </aside>
      `;
      document.body.appendChild(backdrop);
    }

    let couponFeedback = { text: "", kind: "" };

    function renderDrawer() {
      const items = GymAPI.getCart();
      const bodyEl = document.getElementById("cart-drawer-items");
      const footerEl = document.getElementById("cart-drawer-footer");
      if (!items.length) {
        couponFeedback = { text: "", kind: "" };
        bodyEl.innerHTML = `
          <div style="text-align:center; padding:3rem 1rem; color:var(--text-secondary);">
            <div style="font-size:2.4rem; margin-bottom:0.75rem;">🛒</div>
            <h4 style="margin:0 0 0.4rem; color:#000;">Your cart is empty</h4>
            <p style="margin:0 0 1.25rem; font-size:0.9rem;">Add protein, creatine, or lifting gear from the Shop section.</p>
            <a href="index.html#shop" class="btn btn-outline btn-sm" id="cart-browse-shop">Browse Gym Shop</a>
          </div>
        `;
        document.getElementById("cart-browse-shop")?.addEventListener("click", closeDrawer);
        footerEl.innerHTML = "";
        return;
      }

      bodyEl.innerHTML = items
        .map(
          (item) => {
            const thumb = item.image
              ? `<img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.name)}" style="width:100%; height:100%; object-fit:cover; border-radius:10px;" />`
              : escapeHtml(item.icon || "🏋️");
            return `
          <div class="cart-item">
            <div class="cart-item-icon">${thumb}</div>
            <div class="cart-item-body">
              <strong class="cart-item-name">${escapeHtml(item.name)}</strong>
              <small class="cart-item-meta">${escapeHtml(item.variant)} • ${formatInr(item.price)}</small>
              <div class="qty-controls">
                <button type="button" class="qty-btn" data-qty-key="${escapeHtml(item.key)}" data-delta="-1" aria-label="Decrease quantity">${SVG_MINUS}</button>
                <span class="qty-value">${item.qty}</span>
                <button type="button" class="qty-btn" data-qty-key="${escapeHtml(item.key)}" data-delta="1" aria-label="Increase quantity">${SVG_PLUS}</button>
                <button type="button" class="btn btn-ghost btn-sm qty-remove-btn" data-remove-key="${escapeHtml(item.key)}">Remove</button>
              </div>
            </div>
          </div>
        `;
          }
        )
        .join("");

      bodyEl.querySelectorAll("[data-qty-key]").forEach((btn) => {
        btn.addEventListener("click", () => {
          GymAPI.updateCartQty(btn.dataset.qtyKey, Number(btn.dataset.delta));
          renderDrawer();
        });
      });

      bodyEl.querySelectorAll("[data-remove-key]").forEach((btn) => {
        btn.addEventListener("click", () => {
          GymAPI.removeFromCart(btn.dataset.removeKey);
          renderDrawer();
        });
      });

      const activeCoupon = GymAPI.getAppliedCoupon();
      const totals = GymAPI.computeTotals(items, userBundle, activeCoupon, "card", false, 18);
      if (activeCoupon && !totals.couponValid && !couponFeedback.text) {
        couponFeedback = { text: totals.couponMessage, kind: "error" };
      }

      const pct = Math.min(100, Math.round((totals.taxableAmount / totals.freeShippingThreshold) * 100));
      const shipHint = totals.freeShippingUnlocked
        ? "You've unlocked FREE delivery!"
        : `Add ${formatInr(totals.amountToFreeShipping)} more for FREE delivery`;

      footerEl.innerHTML = `
        <div class="shipping-progress-box ${totals.freeShippingUnlocked ? "is-unlocked" : ""}">
          <div class="shipping-progress-head">
            <span>${escapeHtml(shipHint)}</span>
            <strong>${pct}%</strong>
          </div>
          <div class="shipping-progress-track">
            <div class="shipping-progress-fill" style="width:${pct}%"></div>
          </div>
        </div>
        ${
          totals.bundleApplied
            ? `<div class="combo-deal-badge">${escapeHtml(totals.bundleBadge)}</div>`
            : ""
        }
        <div class="cart-coupon-box">
          <div class="cart-coupon-row">
            <input type="text" id="cart-coupon-input" class="input" placeholder="Coupon (EVE10, FIRST200, PRO15)" value="${escapeHtml(activeCoupon)}" aria-label="Coupon code" />
            ${
              totals.couponValid
                ? `<button type="button" id="cart-coupon-remove" class="btn btn-ghost btn-sm">Remove</button>`
                : `<button type="button" id="cart-coupon-apply" class="btn btn-outline btn-sm">Apply</button>`
            }
          </div>
          ${
            couponFeedback.text
              ? `<div class="coupon-feedback ${couponFeedback.kind === "error" ? "is-error" : "is-success"}">${escapeHtml(couponFeedback.text)}</div>`
              : `<div class="coupon-hint-list">Codes: <span>EVE10</span> • <span>FIRST200</span> • <span>PRO15</span></div>`
          }
        </div>
        <div class="cart-totals">
          <div><span>Subtotal</span><strong>${formatInr(totals.subtotal)}</strong></div>
          ${totals.bundleDiscount > 0 ? `<div class="cart-discount-line"><span>Combo Deal (-10%)</span><strong>−${formatInr(totals.bundleDiscount)}</strong></div>` : ""}
          ${totals.couponDiscount > 0 ? `<div class="cart-discount-line"><span>Coupon (${escapeHtml(totals.couponCode)})</span><strong>−${formatInr(totals.couponDiscount)}</strong></div>` : ""}
          <div><span>GST (${totals.taxRate}% • CGST 9% + SGST 9%)</span><strong>${formatInr(totals.taxAmount)}</strong></div>
          <div><span>Delivery Fee</span><strong>${totals.shipping === 0 ? "FREE" : formatInr(totals.shipping)}</strong></div>
          <div class="cart-total-row"><span>Estimated Total</span><strong>${formatInr(totals.total)}</strong></div>
        </div>
        <button type="button" id="cart-proceed-btn" class="btn btn-primary" style="width:100%;">
          ${getToken() ? `Proceed to Payout (${formatInr(totals.total)}) →` : `Log In to Checkout (${formatInr(totals.total)}) →`}
        </button>
      `;

      document.getElementById("cart-proceed-btn")?.addEventListener("click", async () => {
        const btn = document.getElementById("cart-proceed-btn");
        if (btn) {
          btn.disabled = true;
          btn.textContent = "Checking account...";
        }
        try {
          const prof = await GymAPI.getProfile();
          if (prof && prof.user) {
            window.location.href = "checkout.html";
            return;
          }
        } catch (_) {}
        closeDrawer();
        showToast("Please log in to proceed with your order. Your cart items are saved.", "info");
        setTimeout(() => {
          window.location.href = "auth.html?mode=login&next=checkout.html";
        }, 280);
      });

      document.getElementById("cart-coupon-apply")?.addEventListener("click", async () => {
        const input = document.getElementById("cart-coupon-input");
        const code = String(input?.value || "").trim().toUpperCase();
        if (!code) {
          couponFeedback = { text: "Enter EVE10, FIRST200, or PRO15.", kind: "error" };
          renderDrawer();
          return;
        }
        try {
          const res = await GymAPI.validateCoupon(code, GymAPI.getCart(), "card", false);
          if (res.valid) {
            GymAPI.setAppliedCoupon(code);
            couponFeedback = { text: res.message || `${code} applied!`, kind: "success" };
            showToast(res.message || `${code} applied!`, "success");
          } else {
            GymAPI.setAppliedCoupon("");
            couponFeedback = { text: res.message || "Coupon not eligible.", kind: "error" };
            showToast(res.message || "Coupon not eligible.", "error");
          }
        } catch (err) {
          couponFeedback = { text: err.message || "Could not validate coupon.", kind: "error" };
        }
        renderDrawer();
      });

      document.getElementById("cart-coupon-remove")?.addEventListener("click", () => {
        GymAPI.setAppliedCoupon("");
        couponFeedback = { text: "Coupon removed.", kind: "success" };
        renderDrawer();
      });
    }

    function openDrawer() {
      renderDrawer();
      backdrop.classList.add("open");
    }

    function closeDrawer() {
      backdrop.classList.remove("open");
    }

    openBtns.forEach((btn) => btn.addEventListener("click", openDrawer));
    document.getElementById("cart-close-btn")?.addEventListener("click", closeDrawer);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeDrawer();
    });

    return { openDrawer, renderDrawer };
  }

  function initScrollReveal() {
    const targets = document.querySelectorAll(".reveal");
    if (!targets.length) return;
    if (!("IntersectionObserver" in window) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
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
      { threshold: 0.08, rootMargin: "0px 0px -30px 0px" }
    );
    targets.forEach((el) => io.observe(el));
  }

  function saveStreakCelebration(streak) {
    if (streak && streak.just_checked_in) {
      sessionStorage.setItem(
        STREAK_CELEBRATE_KEY,
        JSON.stringify({
          just_checked_in: true,
          milestone: streak.milestone || null,
          current: streak.current || 0,
        })
      );
    }
  }

  function consumeStreakCelebration() {
    const raw = sessionStorage.getItem(STREAK_CELEBRATE_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(STREAK_CELEBRATE_KEY);
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function initMobileNav() {
    const navToggle = document.getElementById("nav-toggle");
    const navLinks = document.getElementById("nav-links");
    if (!navToggle || !navLinks) return;

    function setOpen(open) {
      navLinks.classList.toggle("open", open);
      navToggle.setAttribute("aria-expanded", open ? "true" : "false");
    }

    setOpen(navLinks.classList.contains("open"));

    navToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      setOpen(!navLinks.classList.contains("open"));
    });

    navLinks.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => setOpen(false));
    });

    document.addEventListener("click", (e) => {
      if (
        navLinks.classList.contains("open") &&
        !navLinks.contains(e.target) &&
        !navToggle.contains(e.target)
      ) {
        setOpen(false);
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && navLinks.classList.contains("open")) {
        setOpen(false);
      }
    });

    window.addEventListener("resize", () => {
      if (window.innerWidth >= 980 && navLinks.classList.contains("open")) {
        setOpen(false);
      }
    });
  }

  const NAV_TRANSITION_KEY = "ironforge_navigating";
  const NAV_DIR_KEY = "ironforge_nav_dir";
  const NAV_FROM_KEY = "ironforge_nav_from";
  const DOCK_ORDER = { home: 0, about: 1, shop: 2, profile: 3 };

  function detectCurrentDockId() {
    const path = window.location.pathname.split("/").pop() || "index.html";
    const isHome = path === "" || path === "index.html";
    if (path === "profile.html" || path === "auth.html") return "profile";
    if (path === "checkout.html") return null;
    if (isHome) {
      if (window.location.hash === "#shop") return "shop";
      if (window.location.hash === "#programs") return "about";
      return "home";
    }
    return "home";
  }

  function navigateSmoothly(url, targetDockId = null) {
    if (!url) return;
    const reduced =
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const fromId = detectCurrentDockId();
    const toId = targetDockId || fromId;

    try {
      sessionStorage.setItem(NAV_TRANSITION_KEY, "1");
      sessionStorage.setItem(NAV_DIR_KEY, "forward");
      if (fromId) sessionStorage.setItem(NAV_FROM_KEY, fromId);
    } catch (_) {}

    if (reduced) {
      window.location.href = url;
      return;
    }

    document.documentElement.classList.remove("is-slide-entering");
    document.documentElement.classList.add("is-slide-leaving");
    setTimeout(() => {
      window.location.href = url;
    }, 280);
  }

  function initPageTransitions() {
    if (document.documentElement.classList.contains("is-slide-entering")) {
      setTimeout(() => {
        document.documentElement.classList.remove("is-slide-entering");
      }, 390);
    }

    setTimeout(() => {
      try {
        sessionStorage.removeItem(NAV_TRANSITION_KEY);
        sessionStorage.removeItem(NAV_DIR_KEY);
      } catch (_) {}
    }, 500);

    window.addEventListener("pageshow", () => {
      document.documentElement.classList.remove("is-slide-leaving", "is-slide-entering");
    });

    document.addEventListener("click", (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      const link = e.target.closest("a[href]");
      if (!link) return;
      if (link.target && link.target !== "_self") return;
      if (link.hasAttribute("download") || link.closest(".mobile-pill-dock")) return;

      const rawHref = link.getAttribute("href");
      if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:")) {
        return;
      }

      let dest;
      try {
        dest = new URL(link.href, window.location.href);
      } catch (_) {
        return;
      }
      if (dest.origin !== window.location.origin) return;
      if (dest.pathname === window.location.pathname && dest.search === window.location.search && dest.hash) {
        return;
      }

      const destName = dest.pathname.split("/").pop() || "index.html";
      const targetId =
        destName === "profile.html" || destName === "auth.html"
          ? "profile"
          : dest.hash === "#shop"
          ? "shop"
          : dest.hash === "#programs"
          ? "about"
          : "home";

      e.preventDefault();
      navigateSmoothly(dest.href, targetId);
    });
  }

  function initResponsiveDock() {
    if (document.getElementById("mobile-pill-dock")) return;

    const path = window.location.pathname.split("/").pop() || "index.html";
    const isHome = path === "" || path === "index.html";
    const profileHref = getToken() ? "profile.html" : "auth.html?mode=login";
    const activeId = detectCurrentDockId();

    let fromId = null;
    try {
      fromId = sessionStorage.getItem(NAV_FROM_KEY);
      sessionStorage.removeItem(NAV_FROM_KEY);
    } catch (_) {}
    const initialDockId = fromId && fromId !== activeId && DOCK_ORDER[fromId] !== undefined ? fromId : activeId;

    const items = [
      {
        id: "home",
        label: "Home",
        href: "index.html",
        icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h4.5v-6h3v6H18a1 1 0 0 0 1-1V9.5"/></svg>',
      },
      {
        id: "about",
        label: "About",
        href: "index.html#programs",
        icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="10" x2="12" y2="16"/><circle cx="12" cy="7" r="0.8" fill="currentColor"/></svg>',
      },
      {
        id: "shop",
        label: "Shop",
        href: "index.html#shop",
        icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 7h12l1 13H5L6 7z"/><path d="M9 7a3 3 0 0 1 6 0"/></svg>',
      },
      {
        id: "profile",
        label: "Profile",
        href: profileHref,
        icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/></svg>',
      },
    ];

    const dock = document.createElement("nav");
    dock.id = "mobile-pill-dock";
    dock.className = "mobile-pill-dock";
    dock.setAttribute("aria-label", "Quick Page Navigation");

    dock.innerHTML = `
      <div class="pill-dock-track">
        ${items
          .map(
            (item) => `
          <a href="${escapeHtml(item.href)}" class="pill-dock-item${item.id === initialDockId ? " is-active" : ""}" data-dock-id="${item.id}" aria-label="${escapeHtml(item.label)}"${item.id === activeId ? ' aria-current="page"' : ""}>
            <span class="pill-dock-icon">${item.icon}</span>
            <span class="pill-dock-label">${escapeHtml(item.label)}</span>
          </a>`
          )
          .join("")}
      </div>
    `;

    document.body.appendChild(dock);

    function setActive(id) {
      dock.querySelectorAll(".pill-dock-item").forEach((el) => {
        const match = el.dataset.dockId === id;
        el.classList.toggle("is-active", match);
        if (match) el.setAttribute("aria-current", "page");
        else el.removeAttribute("aria-current");
      });
    }

    // Morph smoothly from previous page's pill into the new page's pill on arrival
    if (initialDockId !== activeId) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => setActive(activeId));
      });
    }

    let manualDockLockUntil = window.location.hash ? Date.now() + 700 : 0;

    dock.querySelectorAll(".pill-dock-item").forEach((el) => {
      el.addEventListener("click", (e) => {
        const id = el.dataset.dockId;
        const href = el.getAttribute("href");
        e.preventDefault();
        manualDockLockUntil = Date.now() + 700;
        setActive(id);

        if (isHome && id === "home") {
          window.scrollTo({ top: 0, behavior: "smooth" });
          history.replaceState(null, "", "index.html");
          return;
        }
        if (isHome && id === "about") {
          const aboutEl = document.getElementById("programs");
          if (aboutEl) {
            aboutEl.scrollIntoView({ behavior: "smooth", block: "start" });
            history.replaceState(null, "", "#programs");
            return;
          }
        }
        if (isHome && id === "shop") {
          const shopEl = document.getElementById("shop");
          if (shopEl) {
            shopEl.scrollIntoView({ behavior: "smooth", block: "start" });
            history.replaceState(null, "", "#shop");
            return;
          }
        }
        if (window.location.pathname.endsWith(href.split("#")[0].split("?")[0])) {
          return;
        }

        // Start full-screen left slide & pill expansion smoothly without white fade
        setTimeout(() => navigateSmoothly(href, id), 90);
      });
    });

    // Prefetch primary dock destination so full-screen slide transition feels instantaneous
    [profileHref, "index.html"].forEach((url) => {
      const targetPath = url.split("#")[0].split("?")[0];
      if (path === targetPath) return;
      const linkEl = document.createElement("link");
      linkEl.rel = "prefetch";
      linkEl.as = "document";
      linkEl.href = url;
      document.head.appendChild(linkEl);
    });

    if (isHome) {
      const programsSec = document.getElementById("programs");
      const shopSec = document.getElementById("shop");
      const updateHomeDockFromScroll = () => {
        if (Date.now() < manualDockLockUntil) return;
        const y = window.scrollY + 180;
        if (shopSec && y >= shopSec.offsetTop) {
          setActive("shop");
        } else if (programsSec && y >= programsSec.offsetTop) {
          setActive("about");
        } else {
          setActive("home");
        }
      };
      window.addEventListener("scroll", updateHomeDockFromScroll, { passive: true });
      if (!window.location.hash) updateHomeDockFromScroll();
    }
  }

  const PHONE_COUNTRIES = [
    { iso: "IN", name: "India", dial: "+91", sample: "98765 43210" },
    { iso: "US", name: "United States", dial: "+1", sample: "(555) 234-8910" },
    { iso: "CA", name: "Canada", dial: "+1", sample: "(416) 555-0192" },
    { iso: "UK", name: "United Kingdom", dial: "+44", sample: "7700 900123" },
    { iso: "AE", name: "UAE", dial: "+971", sample: "50 123 4567" },
    { iso: "AU", name: "Australia", dial: "+61", sample: "412 345 678" },
    { iso: "SG", name: "Singapore", dial: "+65", sample: "8123 4567" },
    { iso: "DE", name: "Germany", dial: "+49", sample: "151 23456789" },
    { iso: "FR", name: "France", dial: "+33", sample: "6 12 34 56 78" },
    { iso: "JP", name: "Japan", dial: "+81", sample: "90-1234-5678" },
    { iso: "SA", name: "Saudi Arabia", dial: "+966", sample: "50 123 4567" },
    { iso: "PK", name: "Pakistan", dial: "+92", sample: "300 1234567" },
    { iso: "NP", name: "Nepal", dial: "+977", sample: "984 1234567" },
    { iso: "BD", name: "Bangladesh", dial: "+880", sample: "1712 345678" },
    { iso: "LK", name: "Sri Lanka", dial: "+94", sample: "71 234 5678" },
    { iso: "MY", name: "Malaysia", dial: "+60", sample: "12 345 6789" },
    { iso: "NZ", name: "New Zealand", dial: "+64", sample: "21 123 4567" },
    { iso: "IT", name: "Italy", dial: "+39", sample: "312 345 6789" },
    { iso: "ES", name: "Spain", dial: "+34", sample: "612 34 56 78" },
    { iso: "BR", name: "Brazil", dial: "+55", flag: "🇧🇷", sample: "11 91234-5678" },
    { iso: "ZA", name: "South Africa", dial: "+27", sample: "82 123 4567" },
    { iso: "KR", name: "South Korea", dial: "+82", sample: "10 1234 5678" },
    { iso: "NL", name: "Netherlands", dial: "+31", sample: "6 12345678" },
    { iso: "CH", name: "Switzerland", dial: "+41", sample: "79 123 45 67" },
  ];

  const CA_AREA_CODES = new Set([
    "204", "226", "236", "249", "250", "289", "306", "343", "365", "367", "403", "416", "418",
    "431", "437", "438", "450", "506", "514", "519", "548", "579", "581", "587", "604", "613",
    "639", "647", "672", "705", "709", "742", "778", "780", "782", "807", "819", "825", "867",
    "873", "902", "905",
  ]);

  const DIAL_SORTED_COUNTRIES = [...PHONE_COUNTRIES].sort((a, b) => b.dial.length - a.dial.length);

  function detectCountryFromPhone(rawValue, fallbackIso = "IN") {
    const raw = String(rawValue || "").trim();
    if (!raw) return { country: null, reason: "" };

    let normalized = raw.replace(/[\s\-().]/g, "");
    if (normalized.startsWith("00") && normalized.length > 4) {
      normalized = "+" + normalized.slice(2);
    }

    // 1. Explicit international '+' prefix matching (longest dial code first)
    if (normalized.startsWith("+")) {
      const digitsAfterPlus = normalized.slice(1).replace(/\D/g, "");
      if (digitsAfterPlus.startsWith("1") && digitsAfterPlus.length >= 4) {
        const area = digitsAfterPlus.slice(1, 4);
        const targetIso = CA_AREA_CODES.has(area) ? "CA" : fallbackIso === "CA" ? "CA" : "US";
        const c = PHONE_COUNTRIES.find((x) => x.iso === targetIso) || PHONE_COUNTRIES[1];
        return { country: c, reason: `Detected from +1 (${area})` };
      }
      for (const c of DIAL_SORTED_COUNTRIES) {
        const dDigits = c.dial.slice(1);
        if (digitsAfterPlus.startsWith(dDigits)) {
          return { country: c, reason: `Detected from ${c.dial}` };
        }
      }
      return { country: null, reason: "" };
    }

    // 2. Local format / prefix pattern auto-detection when user omits '+'
    const digits = raw.replace(/\D/g, "");
    if (!digits) return { country: null, reason: "" };

    if (/^\(\d{3}\)/.test(raw) || /^[2-9]\d{2}[\s.-]\d{3}[\s.-]\d{4}$/.test(raw)) {
      const area = digits.slice(0, 3);
      const c = PHONE_COUNTRIES.find((x) => x.iso === (CA_AREA_CODES.has(area) ? "CA" : "US"));
      return { country: c, reason: "Detected from North American format" };
    }
    if (/^07\d{4,9}$/.test(digits)) {
      const c = PHONE_COUNTRIES.find((x) => x.iso === "UK");
      return { country: c, reason: "Detected from UK 07 mobile format" };
    }
    if (/^04\d{4,8}$/.test(digits)) {
      const c = PHONE_COUNTRIES.find((x) => x.iso === "AU");
      return { country: c, reason: "Detected from Australian 04 format" };
    }
    if (/^05[024568]\d{4,7}$/.test(digits)) {
      const c = PHONE_COUNTRIES.find((x) => x.iso === "AE");
      return { country: c, reason: "Detected from UAE 05x format" };
    }
    if (/^05[349]\d{4,7}$/.test(digits)) {
      const c = PHONE_COUNTRIES.find((x) => x.iso === "SA");
      return { country: c, reason: "Detected from Saudi 05x format" };
    }
    if (/^91[6-9]\d{9}$/.test(digits)) {
      const c = PHONE_COUNTRIES.find((x) => x.iso === "IN");
      return { country: c, reason: "Detected from 91 country prefix" };
    }
    if (/^[6-9]\d{9}$/.test(digits) || (/^[6-9]\d{4,}$/.test(digits) && digits.length <= 10 && fallbackIso === "IN")) {
      const c = PHONE_COUNTRIES.find((x) => x.iso === "IN");
      return { country: c, reason: "Detected from Indian 10-digit mobile format" };
    }
    if (/^[89]\d{7}$/.test(digits) && digits.length === 8 && fallbackIso === "SG") {
      const c = PHONE_COUNTRIES.find((x) => x.iso === "SG");
      return { country: c, reason: "Detected from Singapore 8-digit format" };
    }
    return { country: null, reason: "" };
  }

  function stripDialPrefix(rawValue, dialCode) {
    const raw = String(rawValue || "").trim();
    if (!raw || !dialCode) return raw;
    const norm = raw.startsWith("00") ? "+" + raw.slice(2) : raw;
    if (norm.startsWith(dialCode)) {
      return norm.slice(dialCode.length).trim().replace(/^[-.\s]+/, "");
    }
    return raw;
  }

  function getFullPhoneNumber(inputOrId) {
    const input = typeof inputOrId === "string" ? document.getElementById(inputOrId) : inputOrId;
    if (!input) return "";
    const raw = String(input.value || "").trim();
    if (!raw) return "";
    if (raw.startsWith("+") || raw.startsWith("00")) return raw;
    const select = input._phoneCountrySelect;
    const c = select
      ? PHONE_COUNTRIES.find((x) => x.iso === select.value) || PHONE_COUNTRIES[0]
      : PHONE_COUNTRIES[0];
    return `${c.dial} ${raw}`;
  }

  function initPhoneCountryInputs(root = document) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('input[type="tel"]').forEach((input) => {
      if (input.dataset.phoneEnhanced === "1") {
        if (typeof input._syncPhoneCountry === "function") input._syncPhoneCountry();
        return;
      }
      input.dataset.phoneEnhanced = "1";

      const group = document.createElement("div");
      group.className = "phone-input-group";

      const select = document.createElement("select");
      select.className = "input phone-country-select";
      select.setAttribute("aria-label", "Country code");
      PHONE_COUNTRIES.forEach((c) => {
        const opt = document.createElement("option");
        opt.value = c.iso;
        opt.textContent = `${c.iso} ${c.dial}`;
        opt.title = `${c.name} (${c.dial})`;
        select.appendChild(opt);
      });
      input._phoneCountrySelect = select;

      const setOptionLabels = (expanded) => {
        Array.from(select.options).forEach((opt) => {
          const c = PHONE_COUNTRIES.find((x) => x.iso === opt.value);
          if (!c) return;
          opt.textContent = expanded ? `${c.name} (${c.dial})` : `${c.iso} ${c.dial}`;
        });
      };

      select.addEventListener("pointerdown", () => setOptionLabels(true));
      select.addEventListener("focus", () => setOptionLabels(true));
      select.addEventListener("blur", () => setOptionLabels(false));

      const parent = input.parentNode;
      if (!parent) return;
      parent.insertBefore(group, input);
      group.appendChild(select);
      group.appendChild(input);

      const getSelectedCountry = () =>
        PHONE_COUNTRIES.find((c) => c.iso === select.value) || PHONE_COUNTRIES[0];

      const updatePlaceholder = () => {
        const c = getSelectedCountry();
        input.placeholder = c.sample;
      };

      const syncFromInputValue = () => {
        const val = String(input.value || "").trim();
        if (!val) {
          updatePlaceholder();
          return;
        }
        const detected = detectCountryFromPhone(val, select.value);
        if (detected.country) {
          select.value = detected.country.iso;
        }
        updatePlaceholder();
      };

      input._syncPhoneCountry = syncFromInputValue;

      // Wrap input.value setter so DB pre-fills detect the country and show local digits cleanly on screen
      const protoDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
      if (protoDesc && protoDesc.configurable) {
        Object.defineProperty(input, "value", {
          configurable: true,
          get() {
            return protoDesc.get.call(this);
          },
          set(nextVal) {
            const rawStr = String(nextVal || "").trim();
            const detected = detectCountryFromPhone(rawStr, select.value);
            if (detected.country) {
              select.value = detected.country.iso;
            }
            const cleanDisplay =
              detected.country && (rawStr.startsWith("+") || rawStr.startsWith("00"))
                ? stripDialPrefix(rawStr, detected.country.dial)
                : rawStr;
            protoDesc.set.call(this, cleanDisplay);
            updatePlaceholder();
          },
        });
      }

      select.addEventListener("change", () => {
        setOptionLabels(false);
        const cur = String(input.value || "").trim();
        if (cur && (cur.startsWith("+") || cur.startsWith("00"))) {
          const norm = cur.startsWith("00") ? "+" + cur.slice(2) : cur;
          for (const item of DIAL_SORTED_COUNTRIES) {
            if (norm.startsWith(item.dial)) {
              protoDesc?.set.call(input, stripDialPrefix(cur, item.dial));
              break;
            }
          }
        }
        updatePlaceholder();
      });

      input.addEventListener("input", syncFromInputValue);

      syncFromInputValue();
    });
  }

  function bootNavigationChrome() {
    initPageTransitions();
    initResponsiveDock();
    initPhoneCountryInputs();
  }

  if (document.body) {
    bootNavigationChrome();
  } else {
    document.addEventListener("DOMContentLoaded", bootNavigationChrome);
  }
  /* ============================================================
     CUSTOMER SUPPORT WIDGET (Floating Help Launcher + Modal)
     ============================================================ */
  const SUPPORT_FAQS = [
    {
      q: "Can I cancel my order after placing, packing, or dispatch?",
      a: "Yes. Open Profile -> Membership & Security -> My Order History -> Order Options -> Cancel Order. Before/after packing cancels instantly; if already dispatched, our courier/desk intercepts or issues a refund on doorstep return.",
    },
    {
      q: "How long do refunds take after order cancellation?",
      a: "Prepaid UPI/Card cancellations move straight to Refund Initiated and typically reflect within 3–5 business days. COD cancellations require no refund.",
    },
    {
      q: "Where can I download my GST Tax Invoice PDF?",
      a: "Go to Profile -> My Order History -> Order Options -> Download Server PDF (or Download GST Invoice to print/save as PDF).",
    },
    {
      q: "How long does supplement delivery take?",
      a: "Club desk pickup is ready within 2 hours. Doorstep orders dispatch within 24 hours and arrive in 2–4 business days (Free above ₹1,999).",
    },
  ];

  let supportModalState = { initialized: false };

  function buildSupportModalDom() {
    if (document.getElementById("support-center-modal")) return;

    const backdrop = document.createElement("div");
    backdrop.id = "support-center-modal";
    backdrop.className = "modal-backdrop";
    backdrop.setAttribute("aria-hidden", "true");

    const card = document.createElement("div");
    card.className = "modal-card support-modal-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-labelledby", "sup-modal-title");

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.id = "sup-modal-close";
    closeBtn.className = "modal-close";
    closeBtn.setAttribute("aria-label", "Close Support");
    closeBtn.innerHTML = SVG_CLOSE;

    const tag = document.createElement("span");
    tag.className = "tag tag-accent";
    tag.textContent = "AKAI LIFT Care • 24/7 Support";

    const title = document.createElement("h3");
    title.id = "sup-modal-title";
    title.className = "support-modal-title";
    title.textContent = "Customer Support & Order Help";

    const sub = document.createElement("p");
    sub.className = "support-modal-sub";
    sub.textContent = "Check quick answers below or send a message to our gym & shop support desk.";

    // Quick FAQs
    const faqWrap = document.createElement("div");
    faqWrap.className = "support-faq-list";
    SUPPORT_FAQS.forEach((f) => {
      const det = document.createElement("details");
      det.className = "support-faq-item";
      const sum = document.createElement("summary");
      sum.textContent = f.q;
      const ans = document.createElement("p");
      ans.textContent = f.a;
      det.append(sum, ans);
      faqWrap.appendChild(det);
    });

    // Ticket Form
    const form = document.createElement("form");
    form.id = "support-ticket-form";
    form.className = "support-form-grid";

    function addField(id, labelText, elNode, full = false) {
      const wrap = document.createElement("div");
      wrap.className = full ? "field field-full" : "field";
      const lbl = document.createElement("label");
      lbl.setAttribute("for", id);
      lbl.textContent = labelText;
      elNode.id = id;
      if (!elNode.className) elNode.className = "input";
      wrap.append(lbl, elNode);
      form.appendChild(wrap);
      return elNode;
    }

    const catSel = document.createElement("select");
    [
      "Order & Delivery",
      "Cancellation & Refund",
      "Membership & Billing",
      "Product & Supplements",
      "Account & Login",
      "Other",
    ].forEach((c) => {
      const o = document.createElement("option");
      o.value = c;
      o.textContent = c;
      catSel.appendChild(o);
    });
    addField("sup-category", "Topic", catSel, false);

    const ordInp = document.createElement("input");
    ordInp.type = "text";
    ordInp.placeholder = "e.g., ORD-2026-1001 (Optional)";
    addField("sup-order-code", "Order ID (Optional)", ordInp, false);

    const nameInp = document.createElement("input");
    nameInp.type = "text";
    nameInp.required = true;
    nameInp.placeholder = "Your full name";
    addField("sup-name", "Full Name", nameInp, false);

    const emailInp = document.createElement("input");
    emailInp.type = "email";
    emailInp.required = true;
    emailInp.placeholder = "you@example.com";
    addField("sup-email", "Email Address", emailInp, false);

    const phoneInp = document.createElement("input");
    phoneInp.type = "tel";
    phoneInp.placeholder = "98765 43210 (Optional)";
    addField("sup-phone", "Phone (Optional)", phoneInp, false);

    const subjInp = document.createElement("input");
    subjInp.type = "text";
    subjInp.required = true;
    subjInp.maxLength = 120;
    subjInp.placeholder = "Brief summary of your question";
    addField("sup-subject", "Subject", subjInp, false);

    const msgInp = document.createElement("textarea");
    msgInp.rows = 3;
    msgInp.required = true;
    msgInp.maxLength = 1200;
    msgInp.placeholder = "Tell us how we can help with your order, cancellation, billing, or membership...";
    addField("sup-message", "Message", msgInp, true);

    const errBox = document.createElement("div");
    errBox.id = "sup-form-error";
    errBox.className = "form-error field-full";
    errBox.setAttribute("role", "alert");
    form.appendChild(errBox);

    const submitRow = document.createElement("div");
    submitRow.className = "support-submit-row field-full";
    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.id = "sup-submit-btn";
    submitBtn.className = "btn btn-primary";
    submitBtn.textContent = "Send Support Request";
    submitRow.appendChild(submitBtn);
    form.appendChild(submitRow);

    card.append(closeBtn, tag, title, sub, faqWrap, form);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const closeModal = () => {
      backdrop.classList.remove("open");
      backdrop.setAttribute("aria-hidden", "true");
    };
    closeBtn.addEventListener("click", closeModal);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && backdrop.classList.contains("open")) closeModal();
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errBox.textContent = "";
      errBox.classList.remove("show");
      submitBtn.disabled = true;
      submitBtn.textContent = "Sending...";
      try {
        const res = await GymAPI.submitSupportTicket({
          category: catSel.value,
          order_code: ordInp.value.trim(),
          name: nameInp.value.trim(),
          email: emailInp.value.trim(),
          phone: phoneInp.value.trim(),
          subject: subjInp.value.trim(),
          message: msgInp.value.trim(),
        });
        closeModal();
        subjInp.value = "";
        msgInp.value = "";
        ordInp.value = "";
        showToast(`Support ticket ${res.ticket?.ticket_code || ""} sent! Our team will reply shortly.`, "success");
        window.dispatchEvent(new CustomEvent("ironforge:support_created", { detail: res }));
      } catch (err) {
        errBox.textContent = err.message || "Could not send support request.";
        errBox.classList.add("show");
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Send Support Request";
      }
    });
  }

  async function openSupportModal(prefill = {}) {
    buildSupportModalDom();
    const modal = document.getElementById("support-center-modal");
    const errBox = document.getElementById("sup-form-error");
    if (errBox) {
      errBox.textContent = "";
      errBox.classList.remove("show");
    }
    const catEl = document.getElementById("sup-category");
    const ordEl = document.getElementById("sup-order-code");
    const subjEl = document.getElementById("sup-subject");
    const nameEl = document.getElementById("sup-name");
    const emailEl = document.getElementById("sup-email");
    const phoneEl = document.getElementById("sup-phone");

    if (prefill.category && catEl) catEl.value = prefill.category;
    if (ordEl) ordEl.value = prefill.order_code || "";
    if (subjEl && prefill.subject !== undefined) subjEl.value = prefill.subject;

    if ((!nameEl.value || !emailEl.value) && getToken()) {
      try {
        const b = await GymAPI.getMe();
        if (b?.user) {
          if (!nameEl.value) nameEl.value = b.user.full_name || "";
          if (!emailEl.value) emailEl.value = b.user.email || "";
          if (!phoneEl.value) phoneEl.value = b.user.phone || "";
        }
      } catch (_) {}
    }

    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function initSupportWidget() {
    if (supportModalState.initialized) return;
    if (document.body.classList.contains("admin-body") || document.querySelector(".error-shell")) return;
    supportModalState.initialized = true;

    buildSupportModalDom();

    document.addEventListener("click", (e) => {
      const trigger = e.target.closest("[data-open-support]");
      if (!trigger) return;
      e.preventDefault();
      openSupportModal({
        category: trigger.dataset.supportCategory || "",
        order_code: trigger.dataset.supportOrder || "",
        subject: trigger.dataset.supportSubject || "",
      });
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    initPhoneCountryInputs();
    initSupportWidget();
  });

  let activeUiMenu = null;
  let activeUiTrigger = null;

  function closeUiActionMenus() {
    if (activeUiMenu) {
      activeUiMenu.remove();
      activeUiMenu = null;
    }
    if (activeUiTrigger) {
      activeUiTrigger.setAttribute("aria-expanded", "false");
      activeUiTrigger = null;
    }
    document.querySelectorAll(".ui-inline-menu").forEach((m) => {
      m.hidden = true;
    });
    document.querySelectorAll(".ui-dd-toggle").forEach((b) => {
      b.setAttribute("aria-expanded", "false");
    });
  }

  document.addEventListener("click", (e) => {
    const toggle = e.target.closest(".ui-dd-toggle");
    if (toggle) {
      e.stopPropagation();
      const wrap = toggle.closest(".ui-inline-dropdown");
      const menu = wrap?.querySelector(".ui-inline-menu");
      if (!menu) return;
      const willOpen = menu.hidden;
      closeUiActionMenus();
      if (willOpen) {
        menu.hidden = false;
        toggle.setAttribute("aria-expanded", "true");
      }
      return;
    }
    if (e.target.closest(".ui-floating-menu") || e.target.closest(".ui-inline-menu")) {
      if (e.target.closest(".ui-menu-item")) {
        setTimeout(closeUiActionMenus, 0);
      }
      return;
    }
    if (!e.target.closest(".ui-action-dd-wrap")) {
      closeUiActionMenus();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeUiActionMenus();
  });
  window.addEventListener("resize", closeUiActionMenus);

  function createActionDropdown(label = "Options", items = [], btnClass = "btn btn-primary btn-sm") {
    const cleanItems = (items || []).filter(Boolean);
    const wrap = document.createElement("div");
    wrap.className = "ui-action-dd-wrap";

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = `${btnClass} ui-action-dd-btn`;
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
      const wasSame = activeUiTrigger === trigger;
      closeUiActionMenus();
      if (wasSame) return;

      const menu = document.createElement("div");
      menu.className = "ui-floating-menu";
      menu.setAttribute("role", "menu");

      cleanItems.forEach((it) => {
        if (it.divider) {
          const div = document.createElement("div");
          div.className = "ui-menu-divider";
          menu.appendChild(div);
          return;
        }
        let node;
        if (it.href) {
          node = document.createElement("a");
          node.href = it.href;
          if (it.download) node.setAttribute("download", "");
        } else {
          node = document.createElement("button");
          node.type = "button";
        }
        node.className = `ui-menu-item${it.danger ? " is-danger" : ""}`;
        node.setAttribute("role", "menuitem");
        node.textContent = it.label;
        if (it.onClick) {
          node.addEventListener("click", () => {
            closeUiActionMenus();
            it.onClick();
          });
        } else {
          node.addEventListener("click", () => closeUiActionMenus());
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

      activeUiMenu = menu;
      activeUiTrigger = trigger;
      trigger.setAttribute("aria-expanded", "true");
    });

    wrap.appendChild(trigger);
    return wrap;
  }

  function getBillPdfUrl(orderCode, receiptSig = "") {
    const base = `/api/orders/${encodeURIComponent(orderCode)}/bill.pdf`;
    if (receiptSig) return `${base}?receipt_sig=${encodeURIComponent(receiptSig)}`;
    const tok = getToken();
    return tok ? `${base}?token=${encodeURIComponent(tok)}` : base;
  }

  function initThemeToggle() {
    const sunSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
    const moonSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

    const applyTheme = (mode) => {
      const dark = mode === "dark";
      const root = document.documentElement;
      if (dark) {
        root.setAttribute("data-theme", "dark");
        root.style.removeProperty("--bg-primary");
        root.style.removeProperty("--text-primary");
      } else {
        root.removeAttribute("data-theme");
      }
      document.querySelectorAll(".theme-toggle-btn").forEach((btn) => {
        btn.innerHTML = dark ? sunSvg : moonSvg;
        btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
        btn.setAttribute("title", dark ? "Switch to Light Mode" : "Switch to Dark Mode");
      });
    };

    let saved = "light";
    try { saved = localStorage.getItem("ironforge_theme") === "dark" ? "dark" : "light"; } catch (_) {}
    applyTheme(saved);

    document.querySelectorAll(".theme-toggle-btn").forEach((btn) => {
      if (btn.dataset.themeBound === "1") return;
      btn.dataset.themeBound = "1";
      btn.addEventListener("click", () => {
        const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
        try { localStorage.setItem("ironforge_theme", next); } catch (_) {}
        applyTheme(next);
      });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initThemeToggle);
  } else {
    initThemeToggle();
  }

  global.GymAPI = GymAPI;
  global.GymUI = {
    initThemeToggle,
    SVG_MINUS,
    SVG_PLUS,
    SVG_CLOSE,
    escapeHtml,
    formatInr,
    showToast,
    calcBMI,
    getContrastText,
    getBillPdfUrl,
    syncNavbarAuth,
    syncCartBadge,
    initCartDrawer,
    initMobileNav,
    initResponsiveDock,
    initPageTransitions,
    initScrollReveal,
    detectCountryFromPhone,
    getFullPhoneNumber,
    initPhoneCountryInputs,
    createActionDropdown,
    closeUiActionMenus,
    saveStreakCelebration,
    consumeStreakCelebration,
    openSupportModal,
    initSupportWidget,
  };
})(window);
