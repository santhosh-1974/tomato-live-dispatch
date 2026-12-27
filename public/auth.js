(function () {
  "use strict";

  var LOCK_KEY = "tomato_login_lock_until";

  function getLockRemaining() {
    try {
      var raw = sessionStorage.getItem(LOCK_KEY);
      if (!raw) {
        return 0;
      }
      var until = Number(raw);
      if (!Number.isFinite(until)) {
        return 0;
      }
      var rem = Math.ceil((until - Date.now()) / 1000);
      if (rem <= 0) {
        sessionStorage.removeItem(LOCK_KEY);
        return 0;
      }
      return rem;
    } catch (_err) {
      return 0;
    }
  }

  function setLockSeconds(seconds) {
    try {
      sessionStorage.setItem(LOCK_KEY, String(Date.now() + seconds * 1000));
    } catch (_err) {
      // Ignore storage errors.
    }
  }

  function clearLock() {
    try {
      sessionStorage.removeItem(LOCK_KEY);
    } catch (_err) {
      // Ignore storage errors.
    }
  }

  function makePasswordField(id, labelText, autocomplete, app) {
    var field = app.makeEl("div", "field");
    var label = app.makeEl("label", "", labelText);
    label.setAttribute("for", id);

    var wrap = app.makeEl("div", "password-wrap");
    var input = document.createElement("input");
    input.id = id;
    input.name = id;
    input.type = "password";
    input.setAttribute("autocomplete", autocomplete);
    input.required = true;

    var toggle = app.makeEl("button", "password-toggle");
    toggle.type = "button";
    toggle.id = id + "-toggle";
    app.mountPasswordToggle(toggle, input);

    wrap.appendChild(input);
    wrap.appendChild(toggle);
    field.appendChild(label);
    field.appendChild(wrap);
    return { field: field, input: input };
  }

  function mountAuth(container, options) {
    var app = window.TomatoApp;
    if (!container || !app) {
      return;
    }

    var opts = options || {};
    var params = new URLSearchParams(window.location.search);
    var initialMode = params.get("mode") === "signup" ? "signup" : "signin";
    var countdownTimer = null;
    var submitting = false;

    container.textContent = "";

    var card = app.makeEl("div", "auth-card");
    var headerEyebrow = app.makeEl("p", "eyebrow", "TOMATO LIVE");
    var heading = app.makeEl("h1", "", initialMode === "signup" ? "Create account" : "Sign in");
    heading.id = "auth-heading";
    var lead = app.makeEl(
      "p",
      "muted",
      initialMode === "signup"
        ? "Create a customer account to place orders and track deliveries live."
        : "Sign in to view your orders, track deliveries, or open Operations.",
    );

    var tabs = app.makeEl("div", "auth-tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Authentication mode");

    var tabSignIn = app.makeEl("button", "auth-tab", "Sign in");
    tabSignIn.id = "tab-signin";
    tabSignIn.type = "button";
    tabSignIn.setAttribute("role", "tab");
    tabSignIn.setAttribute("aria-controls", "panel-signin");

    var tabSignUp = app.makeEl("button", "auth-tab", "Create account");
    tabSignUp.id = "tab-signup";
    tabSignUp.type = "button";
    tabSignUp.setAttribute("role", "tab");
    tabSignUp.setAttribute("aria-controls", "panel-signup");

    tabs.appendChild(tabSignIn);
    tabs.appendChild(tabSignUp);

    var alertBox = app.makeEl("div", "alert alert-error hidden");
    alertBox.id = "auth-alert";
    alertBox.setAttribute("role", "alert");

    // Sign in form
    var signInPanel = app.makeEl("div");
    signInPanel.id = "panel-signin";
    signInPanel.setAttribute("role", "tabpanel");

    var signInForm = document.createElement("form");
    signInForm.id = "signin-form";
    signInForm.noValidate = true;

    var siEmailField = app.makeEl("div", "field");
    var siEmailLabel = app.makeEl("label", "", "Email");
    siEmailLabel.setAttribute("for", "signin-email");
    var siEmailInput = document.createElement("input");
    siEmailInput.id = "signin-email";
    siEmailInput.name = "email";
    siEmailInput.type = "email";
    siEmailInput.setAttribute("autocomplete", "email");
    siEmailInput.required = true;
    siEmailField.appendChild(siEmailLabel);
    siEmailField.appendChild(siEmailInput);

    var siPw = makePasswordField("signin-password", "Password", "current-password", app);

    var siSubmit = app.makeEl("button", "btn btn-primary btn-block", "Sign in");
    siSubmit.id = "signin-submit";
    siSubmit.type = "submit";

    signInForm.appendChild(siEmailField);
    signInForm.appendChild(siPw.field);
    signInForm.appendChild(siSubmit);
    signInPanel.appendChild(signInForm);

    // Sign up form
    var signUpPanel = app.makeEl("div");
    signUpPanel.id = "panel-signup";
    signUpPanel.setAttribute("role", "tabpanel");

    var signUpForm = document.createElement("form");
    signUpForm.id = "signup-form";
    signUpForm.noValidate = true;

    var suNameField = app.makeEl("div", "field");
    var suNameLabel = app.makeEl("label", "", "Full name");
    suNameLabel.setAttribute("for", "signup-name");
    var suNameInput = document.createElement("input");
    suNameInput.id = "signup-name";
    suNameInput.name = "name";
    suNameInput.type = "text";
    suNameInput.setAttribute("autocomplete", "name");
    suNameInput.required = true;
    suNameField.appendChild(suNameLabel);
    suNameField.appendChild(suNameInput);

    var suEmailField = app.makeEl("div", "field");
    var suEmailLabel = app.makeEl("label", "", "Email");
    suEmailLabel.setAttribute("for", "signup-email");
    var suEmailInput = document.createElement("input");
    suEmailInput.id = "signup-email";
    suEmailInput.name = "email";
    suEmailInput.type = "email";
    suEmailInput.setAttribute("autocomplete", "email");
    suEmailInput.required = true;
    suEmailField.appendChild(suEmailLabel);
    suEmailField.appendChild(suEmailInput);

    var suPw = makePasswordField("signup-password", "Password", "new-password", app);
    var suHint = app.makeEl("p", "field-hint", "Use at least 8 characters. Public signup creates customer accounts only.");
    suPw.field.appendChild(suHint);

    var suConfirm = makePasswordField("signup-confirm", "Confirm password", "new-password", app);

    var suSubmit = app.makeEl("button", "btn btn-primary btn-block", "Create account");
    suSubmit.id = "signup-submit";
    suSubmit.type = "submit";

    signUpForm.appendChild(suNameField);
    signUpForm.appendChild(suEmailField);
    signUpForm.appendChild(suPw.field);
    signUpForm.appendChild(suConfirm.field);
    signUpForm.appendChild(suSubmit);
    signUpPanel.appendChild(signUpForm);

    var footNote = app.makeEl("p", "muted section-gap", "Session tokens stay in memory and sessionStorage for this tab.");

    card.appendChild(headerEyebrow);
    card.appendChild(heading);
    card.appendChild(lead);
    card.appendChild(tabs);
    card.appendChild(alertBox);
    card.appendChild(signInPanel);
    card.appendChild(signUpPanel);
    card.appendChild(footNote);
    container.appendChild(card);

    function showAlert(message, kind) {
      alertBox.textContent = message;
      alertBox.className = "alert " + (kind === "warning" ? "alert-warning" : kind === "success" ? "alert-success" : "alert-error");
    }

    function hideAlert() {
      alertBox.textContent = "";
      alertBox.className = "alert hidden";
    }

    function stopCountdown() {
      if (countdownTimer !== null) {
        window.clearInterval(countdownTimer);
        countdownTimer = null;
      }
    }

    function applyCountdownTick(remaining) {
      if (remaining <= 0) {
        stopCountdown();
        clearLock();
        siSubmit.disabled = false;
        siSubmit.textContent = "Sign in";
        hideAlert();
        return;
      }
      siSubmit.disabled = true;
      siSubmit.textContent = "Try again in " + remaining + "s";
      showAlert("Too many attempts. Try again in " + remaining + "s.", "warning");
    }

    function startCountdown(seconds) {
      stopCountdown();
      var total = Math.max(1, Math.ceil(seconds));
      setLockSeconds(total);
      applyCountdownTick(total);

      countdownTimer = window.setInterval(function () {
        var remaining = getLockRemaining();
        applyCountdownTick(remaining);
      }, 1000);
    }

    function setMode(mode) {
      var isSignUp = mode === "signup";
      tabSignIn.setAttribute("aria-selected", isSignUp ? "false" : "true");
      tabSignUp.setAttribute("aria-selected", isSignUp ? "true" : "false");
      signInPanel.classList.toggle("hidden", isSignUp);
      signUpPanel.classList.toggle("hidden", !isSignUp);
      heading.textContent = isSignUp ? "Create account" : "Sign in";
      lead.textContent = isSignUp
        ? "Create a customer account to place orders and track deliveries live."
        : "Sign in to view your orders, track deliveries, or open Operations.";
      if (isSignUp) {
        if (getLockRemaining() > 0) {
          hideAlert();
        }
      } else {
        var rem = getLockRemaining();
        if (rem > 0) {
          applyCountdownTick(rem);
        } else {
          hideAlert();
        }
      }
    }

    tabSignIn.addEventListener("click", function () {
      setMode("signin");
    });

    tabSignUp.addEventListener("click", function () {
      setMode("signup");
    });

    setMode(initialMode);
    var activeLock = getLockRemaining();
    if (activeLock > 0) {
      startCountdown(activeLock);
    }

    signInForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (submitting || getLockRemaining() > 0) {
        return;
      }
      hideAlert();

      var email = siEmailInput.value.trim();
      var password = siPw.input.value;
      if (!email || !password) {
        showAlert("Enter both email and password.", "error");
        return;
      }

      submitting = true;
      siSubmit.disabled = true;
      siSubmit.textContent = "Signing in...";

      try {
        var res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: email, password: password }),
        });
        var data = await app.readJsonSafe(res);

        if (!res.ok) {
          if (res.status === 429) {
            var retrySec = app.parseRetryAfterSeconds(res, data);
            startCountdown(retrySec);
            return;
          }
          var errMsg = data && data.error && typeof data.error.message === "string"
            ? data.error.message
            : "Invalid email or password.";
          showAlert(errMsg, "error");
          siSubmit.disabled = false;
          siSubmit.textContent = "Sign in";
          return;
        }

        if (!data || typeof data.token !== "string" || !data.user) {
          showAlert("Unexpected response from server.", "error");
          siSubmit.disabled = false;
          siSubmit.textContent = "Sign in";
          return;
        }

        stopCountdown();
        clearLock();
        app.setSession(data.token, data.user);
        app.toast("Signed in as " + data.user.role + ".", "success");

        if (typeof opts.onSuccess === "function") {
          opts.onSuccess(data.user);
        } else if (data.user.role === "admin") {
          window.location.href = "/ops";
        } else {
          window.location.href = "/orders";
        }
      } catch (_err) {
        showAlert("Unable to reach the server. Check your connection and try again.", "error");
        siSubmit.disabled = false;
        siSubmit.textContent = "Sign in";
      } finally {
        submitting = false;
      }
    });

    signUpForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (submitting) {
        return;
      }
      hideAlert();

      var name = suNameInput.value.trim();
      var email = suEmailInput.value.trim();
      var password = suPw.input.value;
      var confirm = suConfirm.input.value;

      if (!name || !email || !password || !confirm) {
        showAlert("Complete every field to create your account.", "error");
        return;
      }
      if (password.length < 8) {
        showAlert("Password must be at least 8 characters.", "error");
        return;
      }
      if (password !== confirm) {
        showAlert("Password confirmation does not match.", "error");
        return;
      }

      submitting = true;
      suSubmit.disabled = true;
      suSubmit.textContent = "Creating account...";

      try {
        var res = await fetch("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: name, email: email, password: password }),
        });
        var data = await app.readJsonSafe(res);

        if (!res.ok) {
          var errMsg = data && data.error && typeof data.error.message === "string"
            ? data.error.message
            : "Could not create account.";
          if (res.status === 429) {
            var retrySec = app.parseRetryAfterSeconds(res, data);
            showAlert("Too many attempts. Try again in " + retrySec + "s.", "warning");
          } else {
            showAlert(errMsg, "error");
          }
          return;
        }

        if (!data || typeof data.token !== "string" || !data.user) {
          showAlert("Unexpected response from server.", "error");
          return;
        }

        app.setSession(data.token, data.user);
        app.toast("Account created. Signed in as customer.", "success");

        if (typeof opts.onSuccess === "function") {
          opts.onSuccess(data.user);
        } else {
          window.location.href = "/orders";
        }
      } catch (_err) {
        showAlert("Unable to reach the server. Check your connection and try again.", "error");
      } finally {
        submitting = false;
        suSubmit.disabled = false;
        suSubmit.textContent = "Create account";
      }
    });

    window.addEventListener("beforeunload", stopCountdown);
  }

  window.TomatoAuth = {
    mountAuth: mountAuth,
  };
})();
