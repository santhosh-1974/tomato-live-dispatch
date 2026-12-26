(function () {
  "use strict";

  var TOKEN_KEY = "tomato_token";
  var USER_KEY = "tomato_user";

  var memoryToken = null;
  var memoryUser = null;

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
    updateNav();
  }

  function clearSession() {
    memoryToken = null;
    memoryUser = null;
    try {
      sessionStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem(USER_KEY);
    } catch (_err) {
      // Ignore storage removal errors.
    }
    updateNav();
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
      return "status-text status-ok";
    }
    if (status === "CANCELLED" || status === "RIDER_OFFLINE" || status === "OFFERS_TIMING_OUT" || status === "NO_RIDER_AVAILABLE") {
      return "status-text status-alert";
    }
    if (status === "PAYMENT_PENDING" || status === "RESTAURANT_SLOW" || status === "RIDER_SLOW" || status === "PENDING") {
      return "status-text status-warn";
    }
    return "status-text";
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

  function updateNav() {
    var token = getToken();
    var user = getUser();
    var authLink = document.getElementById("nav-auth-link");
    var opsLink = document.getElementById("nav-ops-link");

    if (opsLink) {
      if (user && user.role === "admin" && token) {
        opsLink.classList.remove("hidden");
      } else {
        opsLink.classList.add("hidden");
      }
    }

    if (authLink) {
      if (token) {
        authLink.textContent = "Sign out";
        authLink.setAttribute("href", "/");
        authLink.onclick = function (event) {
          event.preventDefault();
          clearSession();
          window.location.href = "/";
        };
      } else {
        authLink.textContent = "Sign in";
        authLink.setAttribute("href", "/signin");
        authLink.onclick = null;
      }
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

  window.TomatoApp = {
    getToken: getToken,
    getUser: getUser,
    setSession: setSession,
    clearSession: clearSession,
    apiFetch: apiFetch,
    readJsonSafe: readJsonSafe,
    formatRupees: formatRupees,
    formatTime: formatTime,
    shortId: shortId,
    statusToneClass: statusToneClass,
    makeEl: makeEl,
    updateNav: updateNav,
    streamSse: streamSse,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", updateNav);
  } else {
    updateNav();
  }
})();
