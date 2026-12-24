/**
 * AKAI LIFT — Login & Sign Up Page Logic
 */

document.addEventListener("DOMContentLoaded", async () => {
  const API = window.GymAPI;
  const { escapeHtml, showToast, saveStreakCelebration } = window.GymUI;

  const params = new URLSearchParams(window.location.search);
  const initialMode = params.get("mode") === "signup" ? "signup" : "login";
  const initialPlan = params.get("plan");
  const initialBilling = params.get("billing");
  const rawNext = String(params.get("next") || "profile.html").trim();
  const nextUrl = /^(?:profile\.html|checkout\.html|index\.html)(?:[?#][^\s]*)?$/i.test(rawNext) ? rawNext : "profile.html";

  const loginForm = document.getElementById("login-form");
  const signupForm = document.getElementById("signup-form");
  const tabBtns = document.querySelectorAll(".tab-btn");
  const errorBox = document.getElementById("auth-error");

  function setError(msg) {
    if (!msg) {
      errorBox.classList.remove("show");
      errorBox.textContent = "";
      return;
    }
    errorBox.textContent = msg;
    errorBox.classList.add("show");
  }

  function switchMode(mode) {
    setError("");
    tabBtns.forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
    if (mode === "signup") {
      loginForm.style.display = "none";
      signupForm.style.display = "block";
    } else {
      signupForm.style.display = "none";
      loginForm.style.display = "block";
    }
  }

  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => switchMode(btn.dataset.mode));
  });

  if (initialPlan && ["essential", "performance", "elite"].includes(initialPlan)) {
    document.getElementById("signup-plan").value = initialPlan;
  }
  if (initialBilling && ["monthly", "annual"].includes(initialBilling)) {
    document.getElementById("signup-billing").value = initialBilling;
  }
  switchMode(initialMode);

  // If already logged in, go directly to profile (or nextUrl)
  const existing = await API.getProfile();
  if (existing && existing.user) {
    window.location.replace(nextUrl);
    return;
  }

  // Password show/hide toggles
  document.querySelectorAll(".toggle-pw").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.target);
      if (!input) return;
      const isHidden = input.type === "password";
      input.type = isHidden ? "text" : "password";
      btn.textContent = isHidden ? "Hide" : "Show";
    });
  });

  // Password strength meter
  const signupPw = document.getElementById("signup-password");
  const strengthBar = document.getElementById("pw-strength-bar");
  signupPw?.addEventListener("input", () => {
    const val = signupPw.value;
    let score = 0;
    if (val.length >= 6) score += 25;
    if (val.length >= 10) score += 25;
    if (/[A-Z]/.test(val) && /[a-z]/.test(val)) score += 25;
    if (/[0-9!@#$%^&*]/.test(val)) score += 25;
    strengthBar.style.width = `${score}%`;
    if (score <= 25) strengthBar.style.background = "#adb5bd";
    else if (score <= 50) strengthBar.style.background = "#6c757d";
    else if (score <= 75) strengthBar.style.background = "#495057";
    else strengthBar.style.background = "#212529";
  });

  // Login submit
  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    setError("");
    const email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;
    try {
      const res = await API.login(email, password);
      saveStreakCelebration(res.streak);
      showToast("Welcome back! Loading your profile...", "success");
      setTimeout(() => (window.location.href = nextUrl), 350);
    } catch (err) {
      setError(err.message);
    }
  });

  // Sign Up submit
  signupForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    setError("");
    const payload = {
      full_name: document.getElementById("signup-name").value.trim(),
      email: document.getElementById("signup-email").value.trim(),
      phone: window.GymUI.getFullPhoneNumber ? window.GymUI.getFullPhoneNumber("signup-phone") : document.getElementById("signup-phone").value.trim(),
      password: document.getElementById("signup-password").value,
      fitness_goal: document.getElementById("signup-goal").value,
      experience_level: document.getElementById("signup-level").value,
      plan_id: document.getElementById("signup-plan").value,
      billing_cycle: document.getElementById("signup-billing").value,
    };
    try {
      const res = await API.signup(payload);
      saveStreakCelebration(res.streak);
      const targetAfterSignup = /^checkout\.html/i.test(nextUrl)
        ? nextUrl
        : API.getMembershipCheckoutUrl(payload.plan_id, payload.billing_cycle, true);
      showToast("Account created! Redirecting to membership checkout…", "success");
      setTimeout(() => (window.location.href = targetAfterSignup), 400);
    } catch (err) {
      setError(err.message);
    }
  });

  // Google Sign-In integration
  const googleSlot = document.getElementById("google-btn-slot");
  const googleFallbackBtn = document.getElementById("google-fallback-btn");
  const googleNote = document.getElementById("google-setup-note");

  async function handleGoogleCredential(response) {
    setError("");
    if (!response || !response.credential) {
      setError("Google Sign-In did not return a credential.");
      return;
    }
    try {
      const extras = {
        plan_id: document.getElementById("signup-plan")?.value || "performance",
        billing_cycle: document.getElementById("signup-billing")?.value || "monthly",
        fitness_goal: document.getElementById("signup-goal")?.value || "Muscle Gain",
        experience_level: document.getElementById("signup-level")?.value || "Intermediate",
      };
      const res = await API.googleAuth(response.credential, extras);
      saveStreakCelebration(res.streak);
      const targetAfterGoogle =
        res.is_new_user && !/^checkout\.html/i.test(nextUrl)
          ? API.getMembershipCheckoutUrl(extras.plan_id, extras.billing_cycle, true)
          : nextUrl;
      showToast(
        res.is_new_user
          ? "Account created with Google! Complete membership checkout…"
          : "Signed in with Google!",
        "success"
      );
      setTimeout(() => (window.location.href = targetAfterGoogle), 350);
    } catch (err) {
      setError(err.message);
    }
  }

  function initGoogleSignIn(clientId) {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (!window.google?.accounts?.id) return;
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: handleGoogleCredential,
      });
      if (googleFallbackBtn) googleFallbackBtn.style.display = "none";
      if (googleSlot) {
        const renderGoogleBtn = () => {
          const avail = googleSlot.parentElement?.clientWidth || Math.max(220, window.innerWidth - 64);
          googleSlot.replaceChildren();
          window.google.accounts.id.renderButton(googleSlot, {
            theme: "filled_black",
            size: "large",
            shape: "pill",
            text: "continue_with",
            width: Math.min(400, Math.max(220, Math.floor(avail))),
          });
        };
        renderGoogleBtn();
        let resizeTimer = null;
        window.addEventListener("resize", () => {
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(renderGoogleBtn, 180);
        });
      }
    };
    script.onerror = () => {
      if (googleNote) {
        googleNote.textContent = "Could not load Google Sign-In script. Check your internet connection.";
        googleNote.classList.add("show");
      }
    };
    document.head.appendChild(script);
  }

  const cfg = await API.getConfig();
  if (cfg.google_enabled && cfg.google_client_id) {
    initGoogleSignIn(cfg.google_client_id);
  } else {
    googleFallbackBtn?.addEventListener("click", () => {
      if (!googleNote) return;
      if (cfg.offline_mode) {
        const currentLoc = window.location.protocol === "file:" ? "file:// (local file)" : window.location.origin;
        const targetUrl = `http://127.0.0.1:8080/auth.html${window.location.search || ""}`;
        googleNote.innerHTML = `
          <div>You opened this page from <code>${escapeHtml(currentLoc)}</code> instead of the Python server.</div>
          <div style="margin-top:0.45rem;">Make sure <code>python server.py</code> is running, then open the server URL below:</div>
          <a href="${escapeHtml(targetUrl)}" class="btn btn-primary btn-sm" style="margin-top:0.6rem;">Open ${escapeHtml(targetUrl)} →</a>
        `;
      } else {
        googleNote.innerHTML =
          'Add your Google Cloud OAuth <code>google_client_id</code> in <code>config.json</code> (and refresh) to activate Google Sign-In.';
      }
      googleNote.classList.add("show");
    });
  }
});
