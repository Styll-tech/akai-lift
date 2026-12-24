/**
 * AKAI LIFT — Reusable Error Page Controller
 * Safely maps an allowlisted code (from ?code= or server data attribute)
 * to friendly gym-themed copy using textContent only.
 */

(function () {
  var ERRORS = {
    "404": {
      badge: "404 Error",
      code: "404",
      title: "Page not found",
      message: "This page skipped leg day. Check the menu or head back to the main gym floor.",
      docTitle: "404 — Page Not Found | AKAI LIFT",
      showLogin: false,
      showRetry: false,
    },
    "403": {
      badge: "Restricted",
      code: "403",
      title: "Not allowed here",
      message: "You do not have permission to open this area.",
      docTitle: "403 — Access Denied | AKAI LIFT",
      showLogin: false,
      showRetry: false,
    },
    "401": {
      badge: "Session Timeout",
      code: "401",
      title: "Session expired",
      message: "Your session expired. Please log in again to continue.",
      docTitle: "401 — Session Expired | AKAI LIFT",
      showLogin: true,
      showRetry: false,
    },
    "429": {
      badge: "Slow Down",
      code: "429",
      title: "Too many attempts",
      message: "Too many attempts right now. Please wait a few minutes and try again.",
      docTitle: "429 — Too Many Attempts | AKAI LIFT",
      showLogin: false,
      showRetry: false,
    },
    "500": {
      badge: "Server Snag",
      code: "500",
      title: "Something broke on our side",
      message: "Something broke on our side and we are fixing it. Please try again shortly.",
      docTitle: "500 — Server Error | AKAI LIFT",
      showLogin: false,
      showRetry: true,
    },
    "503": {
      badge: "Maintenance",
      code: "503",
      title: "Back soon",
      message: "We are doing scheduled maintenance on the club site and will be back soon.",
      docTitle: "503 — Maintenance | AKAI LIFT",
      showLogin: false,
      showRetry: true,
    },
    "suspended": {
      badge: "Account Paused",
      code: "PAUSED",
      title: "Your account is paused",
      message: "Your account is currently paused. Please contact the gym desk for assistance.",
      docTitle: "Account Paused | AKAI LIFT",
      showLogin: false,
      showRetry: false,
    },
  };

  function resolveKey() {
    var params = new URLSearchParams(window.location.search);
    var rawQuery = params.get("code");
    if (rawQuery !== null) {
      var qKey = rawQuery.trim().toLowerCase();
      if (Object.prototype.hasOwnProperty.call(ERRORS, qKey)) {
        return qKey;
      }
      return "404";
    }
    var serverCode = document.body.getAttribute("data-server-code");
    if (serverCode) {
      var sKey = serverCode.trim().toLowerCase();
      if (Object.prototype.hasOwnProperty.call(ERRORS, sKey)) {
        return sKey;
      }
    }
    return "404";
  }

  var key = resolveKey();
  var cfg = ERRORS[key] || ERRORS["404"];

  document.title = cfg.docTitle;
  document.getElementById("err-badge").textContent = cfg.badge;
  document.getElementById("err-code").textContent = cfg.code;
  document.getElementById("err-title").textContent = cfg.title;
  document.getElementById("err-message").textContent = cfg.message;

  var actions = document.getElementById("err-actions");
  actions.textContent = "";

  if (cfg.showLogin) {
    var loginLink = document.createElement("a");
    loginLink.href = "/auth.html?mode=login";
    loginLink.className = "btn btn-primary";
    loginLink.textContent = "Log in";
    actions.appendChild(loginLink);
  }

  if (cfg.showRetry) {
    var retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "btn btn-primary";
    retryBtn.textContent = "Try again";
    retryBtn.addEventListener("click", function () {
      window.location.reload();
    });
    actions.appendChild(retryBtn);
  }

  var homeLink = document.createElement("a");
  homeLink.href = "/index.html";
  homeLink.className = cfg.showLogin || cfg.showRetry ? "btn btn-outline" : "btn btn-primary";
  homeLink.textContent = "Go to home";
  actions.appendChild(homeLink);
})();
