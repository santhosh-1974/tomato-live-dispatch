(function () {
  "use strict";

  var app = window.TomatoApp;
  var form = document.getElementById("signin-form");
  var emailInput = document.getElementById("email");
  var passwordInput = document.getElementById("password");
  var errorBox = document.getElementById("signin-error");
  var submitBtn = document.getElementById("signin-submit");

  function showError(message, isWarning) {
    errorBox.textContent = message;
    errorBox.classList.remove("hidden", "alert-error", "alert-warning");
    errorBox.classList.add(isWarning ? "alert-warning" : "alert-error");
  }

  function clearError() {
    errorBox.textContent = "";
    errorBox.classList.add("hidden");
  }

  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    clearError();

    var email = emailInput.value.trim();
    var password = passwordInput.value;
    if (!email || !password) {
      showError("Enter both email and password.", false);
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Signing in...";

    try {
      var res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email, password: password }),
      });
      var data = await app.readJsonSafe(res);

      if (!res.ok) {
        if (res.status === 429) {
          var retryAfter = res.headers.get("Retry-After");
          var waitText = retryAfter ? " Wait " + retryAfter + " seconds and try again." : " Wait a moment and try again.";
          showError("Too many sign in attempts." + waitText, true);
          return;
        }
        var apiMsg = data && data.error && typeof data.error.message === "string"
          ? data.error.message
          : "Invalid email or password.";
        showError(apiMsg, false);
        return;
      }

      if (!data || typeof data.token !== "string" || !data.user) {
        showError("Unexpected response from server.", false);
        return;
      }

      app.setSession(data.token, data.user);
      if (data.user.role === "admin") {
        window.location.href = "/ops";
      } else {
        window.location.href = "/orders";
      }
    } catch (_err) {
      showError("Unable to reach the server. Check your connection and try again.", false);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Sign in";
    }
  });
})();
