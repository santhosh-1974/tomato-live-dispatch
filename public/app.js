(function () {
  "use strict";

  var TOKEN_KEY = "tomato_token";
  var USER_KEY = "tomato_user";
  var THEME_KEY = "tomato_theme";
  var SVG_NS = "http://www.w3.org/2000/svg";

  var memoryToken = null;
  var memoryUser = null;
  var profileChecked = false;
  var accountMenuOpen = false;

  function loadSession() {
    if (!memoryToken) {
      try {
        var storedToken = sessionStorage.getItem(TOKEN_KEY);
        if (storedToken) {
          memoryToken = storedToken;
        }
      } catch (_err) {
        memoryToken = null;
      }
    }
    if (!memoryUser) {
      try {
        var storedUser = sessionStorage.getItem(USER_KEY);
        if (storedUser) {
          memoryUser = JSON.parse(storedUser);
        }
      } catch (_err) {
        memoryUser = null;
      }
    }
  }

  function getToken() {
    loadSession();
    return memoryToken;
  }

  function getUser() {
    loadSession();
    return memoryUser;
  }

  function setSession(token, user) {
    memoryToken = token;
    memoryUser = user;
    try {
      sessionStorage.setItem(TOKEN_KEY, token);
      sessionStorage.setItem(USER_KEY, JSON.stringify(user));
    } catch (_err) {
      // Memory copy still works if storage is blocked.
    }
    updateHeader();
  }

  function clearSession() {
    memoryToken = null;
    memoryUser = null;
    profileChecked = false;
    try {
      sessionStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem(USER_KEY);
    } catch (_err) {
      // Ignore storage removal errors.
    }
    updateHeader();
  }

  function getTheme() {
    var attr = document.documentElement.getAttribute("data-theme");
    return attr === "dark" ? "dark" : "light";
  }

  function setTheme(theme) {
    var next = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch (_err) {
      // Ignore storage errors.
    }
    updateThemeButton();
  }

  function makeSvg(paths, className) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", className || "icon");
    for (var i = 0; i < paths.length; i += 1) {
      var spec = paths[i];
      var node = document.createElementNS(SVG_NS, spec.tag);
      var keys = Object.keys(spec.attrs);
      for (var j = 0; j < keys.length; j += 1) {
        node.setAttribute(keys[j], spec.attrs[keys[j]]);
      }
      svg.appendChild(node);
    }
    return svg;
  }

  var ICONS = {
    sun: function (cls) {
      return makeSvg([
        { tag: "circle", attrs: { cx: "12", cy: "12", r: "4" } },
        { tag: "path", attrs: { d: "M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" } },
      ], cls);
    },
    moon: function (cls) {
      return makeSvg([
        { tag: "path", attrs: { d: "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" } },
      ], cls);
    },
    eye: function (cls) {
      return makeSvg([
        { tag: "path", attrs: { d: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" } },
        { tag: "circle", attrs: { cx: "12", cy: "12", r: "3" } },
      ], cls);
    },
    eyeOff: function (cls) {
      return makeSvg([
        { tag: "path", attrs: { d: "M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94M9.9 4.24A10.8 10.8 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19" } },
        { tag: "path", attrs: { d: "M14.12 14.12a3 3 0 1 1-4.24-4.24M1 1l22 22" } },
      ], cls);
    },
    plus: function (cls) {
      return makeSvg([
        { tag: "path", attrs: { d: "M12 5v14M5 12h14" } },
      ], cls);
    },
    refresh: function (cls) {
      return makeSvg([
        { tag: "path", attrs: { d: "M21 12a9 9 0 1 1-2.64-6.36L21 8" } },
        { tag: "path", attrs: { d: "M21 3v5h-5" } },
      ], cls);
    },
    close: function (cls) {
      return makeSvg([
        { tag: "path", attrs: { d: "M18 6 6 18M6 6l12 12" } },
      ], cls);
    },
    chevronDown: function (cls) {
      return makeSvg([
        { tag: "path", attrs: { d: "m6 9 6 6 6-6" } },
      ], cls);
    },
  };

  function updateThemeButton() {
    var btn = document.getElementById("theme-toggle");
    if (!btn) {
      return;
    }
    var current = getTheme();
    btn.textContent = "";
    if (current === "dark") {
      btn.setAttribute("aria-label", "Switch to light mode");
      btn.setAttribute("title", "Switch to light mode");
      btn.appendChild(ICONS.sun("icon"));
    } else {
      btn.setAttribute("aria-label", "Switch to dark mode");
      btn.setAttribute("title", "Switch to dark mode");
      btn.appendChild(ICONS.moon("icon"));
    }
  }

  function ensureToastContainer() {
    var existing = document.getElementById("toast-container");
    if (existing) {
      return existing;
    }
    var box = document.createElement("div");
    box.id = "toast-container";
    box.className = "toast-container";
    box.setAttribute("aria-live", "polite");
    box.setAttribute("aria-atomic", "false");
    document.body.appendChild(box);
    return box;
  }

  function toast(message, kind) {
    var box = ensureToastContainer();
    var el = document.createElement("div");
    var tone = kind === "success" ? "toast-success" : kind === "error" ? "toast-error" : kind === "warning" ? "toast-warning" : "";
    el.className = "toast " + tone;
    el.setAttribute("role", kind === "error" ? "alert" : "status");

    var text = document.createElement("span");
    text.textContent = message;
    el.appendChild(text);

    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "toast-close";
    closeBtn.setAttribute("aria-label", "Dismiss notification");
    closeBtn.appendChild(ICONS.close("icon-sm"));
    closeBtn.addEventListener("click", function () {
      if (el.parentNode) {
        el.parentNode.removeChild(el);
      }
    });
    el.appendChild(closeBtn);
    box.appendChild(el);

    window.setTimeout(function () {
      if (el.parentNode) {
        el.parentNode.removeChild(el);
      }
    }, 4500);
  }

  function mountPasswordToggle(buttonEl, inputEl) {
    function syncIcon() {
      var shown = inputEl.type === "text";
      buttonEl.textContent = "";
      buttonEl.setAttribute("aria-label", shown ? "Hide password" : "Show password");
      buttonEl.setAttribute("aria-pressed", shown ? "true" : "false");
      buttonEl.appendChild(shown ? ICONS.eyeOff("icon") : ICONS.eye("icon"));
    }
    syncIcon();
    buttonEl.addEventListener("click", function () {
      inputEl.type = inputEl.type === "password" ? "text" : "password";
      syncIcon();
    });
  }

  function parseRetryAfterSeconds(res, errorBody) {
    if (res && res.headers) {
      var header = res.headers.get("Retry-After");
      if (header) {
        var numeric = Number(header.trim());
        if (Number.isFinite(numeric) && numeric > 0) {
          return Math.ceil(numeric);
        }
        var dateMs = Date.parse(header);
        if (!Number.isNaN(dateMs)) {
          var diffSec = Math.ceil((dateMs - Date.now()) / 1000);
          if (diffSec > 0) {
            return diffSec;
          }
        }
      }
    }
    var msg = errorBody && errorBody.error && typeof errorBody.error.message === "string"
      ? errorBody.error.message
      : "";
    var match = msg.match(/(\d+)\s*s(?:ec(?:ond)?s?)?/i);
    if (match && match[1]) {
      var parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.ceil(parsed);
      }
    }
    return 60;
  }

  async function apiFetch(url, options) {
    var opts = options ? Object.assign({}, options) : {};
    var headers = new Headers(opts.headers || {});
    var token = getToken();
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", "Bearer " + token);
    }
    opts.headers = headers;
    return fetch(url, opts);
  }

  async function readJsonSafe(res) {
    try {
      return await res.json();
    } catch (_err) {
      return null;
    }
  }

  function formatRupees(paise) {
    if (typeof paise !== "number" || !Number.isFinite(paise)) {
      return "Rs 0.00";
    }
    return "Rs " + (paise / 100).toFixed(2);
  }

  function formatTime(isoString) {
    if (!isoString) {
      return "Not recorded";
    }
    var date = new Date(isoString);
    if (Number.isNaN(date.getTime())) {
      return "Invalid time";
    }
    return date.toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function shortId(id) {
    if (typeof id !== "string" || id.length === 0) {
      return "None";
    }
    return id.slice(0, 8);
  }

  function statusToneClass(status) {
    if (status === "DELIVERED" || status === "PAID") {
      return "tag tag-ok";
    }
    if (status === "CANCELLED" || status === "RIDER_OFFLINE" || status === "OFFERS_TIMING_OUT" || status === "NO_RIDER_AVAILABLE") {
      return "tag tag-alert";
    }
    if (status === "PAYMENT_PENDING" || status === "RESTAURANT_SLOW" || status === "RIDER_SLOW" || status === "PENDING") {
      return "tag tag-warn";
    }
    return "tag";
  }

  function makeEl(tag, className, text) {
    var el = document.createElement(tag);
    if (className) {
      el.className = className;
    }
    if (typeof text === "string") {
      el.textContent = text;
    }
    return el;
  }

  function generateUuid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "key-" + Date.now() + "-" + Math.random().toString(16).slice(2);
  }

  function closeAccountMenu() {
    accountMenuOpen = false;
    var pop = document.getElementById("account-popover");
    var trigger = document.getElementById("account-trigger");
    if (pop) {
      pop.classList.add("hidden");
    }
    if (trigger) {
      trigger.setAttribute("aria-expanded", "false");
    }
  }

  function updateHeader() {
    updateThemeButton();
    var token = getToken();
    var user = getUser();
    var opsLink = document.getElementById("nav-ops-link");
    var authArea = document.getElementById("header-auth-area");

    if (opsLink) {
      if (token && user && user.role === "admin") {
        opsLink.classList.remove("hidden");
      } else {
        opsLink.classList.add("hidden");
      }
    }

    if (!authArea) {
      return;
    }
    authArea.textContent = "";

    if (!token) {
      var signInBtn = makeEl("a", "btn btn-subtle", "Sign in");
      signInBtn.setAttribute("href", "/signin");
      var signUpBtn = makeEl("a", "btn btn-primary", "Sign up");
      signUpBtn.setAttribute("href", "/signin?mode=signup");
      authArea.appendChild(signInBtn);
      authArea.appendChild(signUpBtn);
      return;
    }

    var wrap = makeEl("div", "account-menu");
    var trigger = makeEl("button", "account-trigger");
    trigger.id = "account-trigger";
    trigger.type = "button";
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");

    var emailSpan = makeEl("span", "account-email", (user && user.email) ? user.email : "Account");
    var roleSpan = makeEl("span", "role-chip", (user && user.role) ? user.role : "user");
    trigger.appendChild(emailSpan);
    trigger.appendChild(roleSpan);
    trigger.appendChild(ICONS.chevronDown("icon-sm"));

    var pop = makeEl("div", "account-popover hidden");
    pop.id = "account-popover";
    pop.setAttribute("role", "menu");

    var meta = makeEl("div", "account-meta");
    meta.appendChild(makeEl("p", "account-meta-name", (user && user.name) ? user.name : "Signed in"));
    meta.appendChild(makeEl("p", "account-meta-email", (user && user.email) ? user.email : "Authenticated session"));
    pop.appendChild(meta);

    var ordersItem = makeEl("a", "menu-item", "My orders");
    ordersItem.setAttribute("href", "/orders");
    ordersItem.setAttribute("role", "menuitem");
    pop.appendChild(ordersItem);

    if (user && user.role === "admin") {
      var opsItem = makeEl("a", "menu-item", "Operations");
      opsItem.setAttribute("href", "/ops");
      opsItem.setAttribute("role", "menuitem");
      pop.appendChild(opsItem);
    }

    var docsItem = makeEl("a", "menu-item", "API docs");
    docsItem.setAttribute("href", "/docs");
    docsItem.setAttribute("role", "menuitem");
    pop.appendChild(docsItem);

    var signOutBtn = makeEl("button", "menu-item menu-item-danger", "Sign out");
    signOutBtn.type = "button";
    signOutBtn.setAttribute("role", "menuitem");
    signOutBtn.addEventListener("click", function () {
      clearSession();
      toast("Signed out.", "success");
      window.location.href = "/";
    });
    pop.appendChild(signOutBtn);

    trigger.addEventListener("click", function (event) {
      event.stopPropagation();
      accountMenuOpen = !accountMenuOpen;
      if (accountMenuOpen) {
        pop.classList.remove("hidden");
        trigger.setAttribute("aria-expanded", "true");
      } else {
        closeAccountMenu();
      }
    });

    wrap.appendChild(trigger);
    wrap.appendChild(pop);
    authArea.appendChild(wrap);
  }

  async function refreshCurrentUser() {
    if (profileChecked || !getToken()) {
      return;
    }
    profileChecked = true;
    try {
      var res = await apiFetch("/api/auth/me", { method: "GET" });
      if (res.status === 401) {
        clearSession();
        return;
      }
      if (!res.ok) {
        return;
      }
      var data = await readJsonSafe(res);
      if (data && data.user) {
        setSession(getToken(), data.user);
      }
    } catch (_err) {
      // Keep cached sessionStorage user on transient failure.
    }
  }

  async function streamSse(url, handlers) {
    var controller = handlers.controller;
    var token = getToken();
    if (!token) {
      if (handlers.onAuthError) {
        handlers.onAuthError(401);
      }
      return { terminal: true };
    }

    var res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: "Bearer " + token,
        Accept: "text/event-stream",
      },
      signal: controller.signal,
    });

    if (res.status === 401 || res.status === 403 || res.status === 404) {
      if (handlers.onHttpError) {
        handlers.onHttpError(res.status);
      }
      return { terminal: true };
    }

    if (!res.ok || !res.body) {
      throw new Error("Stream failed with status " + res.status);
    }

    if (handlers.onOpen) {
      handlers.onOpen();
    }

    var reader = res.body.getReader();
    var decoder = new TextDecoder();
    var buffer = "";

    while (true) {
      var chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      var blocks = buffer.split("\n\n");
      buffer = blocks.pop() || "";

      for (var i = 0; i < blocks.length; i += 1) {
        var block = blocks[i];
        if (!block) {
          continue;
        }
        var lines = block.split("\n");
        var eventName = "message";
        var dataLines = [];
        for (var j = 0; j < lines.length; j += 1) {
          var line = lines[j];
          if (line.indexOf("event:") === 0) {
            eventName = line.slice(6).trim();
          } else if (line.indexOf("data:") === 0) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length > 0 && handlers.onEvent) {
          try {
            handlers.onEvent(eventName, JSON.parse(dataLines.join("\n")));
          } catch (_parseErr) {
            // Ignore malformed SSE event payload.
          }
        }
      }
    }

    return { terminal: false };
  }

  function init() {
    var themeBtn = document.getElementById("theme-toggle");
    if (themeBtn) {
      themeBtn.addEventListener("click", function () {
        setTheme(getTheme() === "dark" ? "light" : "dark");
      });
    }
    document.addEventListener("click", function () {
      if (accountMenuOpen) {
        closeAccountMenu();
      }
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && accountMenuOpen) {
        closeAccountMenu();
      }
    });
    updateHeader();
    void refreshCurrentUser();
  }

  window.TomatoApp = {
    getToken: getToken,
    getUser: getUser,
    setSession: setSession,
    clearSession: clearSession,
    getTheme: getTheme,
    setTheme: setTheme,
    toast: toast,
    mountPasswordToggle: mountPasswordToggle,
    parseRetryAfterSeconds: parseRetryAfterSeconds,
    apiFetch: apiFetch,
    readJsonSafe: readJsonSafe,
    formatRupees: formatRupees,
    formatTime: formatTime,
    shortId: shortId,
    statusToneClass: statusToneClass,
    makeEl: makeEl,
    generateUuid: generateUuid,
    icons: ICONS,
    updateNav: updateHeader,
    updateHeader: updateHeader,
    streamSse: streamSse,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
