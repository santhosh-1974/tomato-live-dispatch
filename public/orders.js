(function () {
  "use strict";

  var app = window.TomatoApp;
  var stateEl = document.getElementById("orders-state");
  var contextEl = document.getElementById("orders-context");
  var liveEl = document.getElementById("orders-live");
  var alertBox = document.getElementById("orders-alert");
  var alertText = document.getElementById("orders-alert-text");
  var signInLink = document.getElementById("orders-signin-link");
  var retryBtn = document.getElementById("orders-retry-btn");
  var refreshBtn = document.getElementById("orders-refresh");
  var tableWrap = document.getElementById("orders-table-wrap");
  var tbody = document.getElementById("orders-tbody");

  function setContext() {
    var user = app.getUser();
    if (user && user.role) {
      contextEl.textContent = "Signed in as role: " + user.role + (user.email ? " (" + user.email + ")" : "") + ".";
    } else {
      contextEl.textContent = "Showing orders visible to your authenticated account.";
    }
  }

  function showSignedOut(message) {
    stateEl.classList.add("hidden");
    tableWrap.classList.add("hidden");
    alertBox.classList.remove("hidden");
    alertText.textContent = message;
    signInLink.classList.remove("hidden");
    retryBtn.classList.add("hidden");
    refreshBtn.disabled = true;
    contextEl.textContent = "Authentication required.";
  }

  function showRetryError(message) {
    stateEl.classList.add("hidden");
    tableWrap.classList.add("hidden");
    alertBox.classList.remove("hidden");
    alertText.textContent = message;
    signInLink.classList.add("hidden");
    retryBtn.classList.remove("hidden");
  }

  async function loadOrders() {
    var token = app.getToken();
    if (!token) {
      showSignedOut("Sign in to view your orders.");
      return;
    }

    setContext();
    refreshBtn.disabled = true;
    retryBtn.disabled = true;
    alertBox.classList.add("hidden");
    tableWrap.classList.add("hidden");
    stateEl.textContent = "Loading orders...";
    stateEl.classList.remove("hidden");

    try {
      var res = await app.apiFetch("/api/orders", { method: "GET" });
      if (res.status === 401) {
        app.clearSession();
        showSignedOut("Session expired. Please sign in again.");
        return;
      }
      if (!res.ok) {
        var errBody = await app.readJsonSafe(res);
        var msg = errBody && errBody.error && typeof errBody.error.message === "string"
          ? errBody.error.message
          : "Could not load orders.";
        showRetryError(msg);
        return;
      }

      var data = await app.readJsonSafe(res);
      var orders = data && Array.isArray(data.orders) ? data.orders : [];

      tbody.textContent = "";
      if (orders.length === 0) {
        stateEl.textContent = "You have no orders yet.";
        stateEl.classList.remove("hidden");
        liveEl.textContent = "You have no orders yet.";
        return;
      }

      for (var i = 0; i < orders.length; i += 1) {
        var order = orders[i];
        var tr = document.createElement("tr");

        var tdId = app.makeEl("td", "mono nowrap", app.shortId(order.id));
        tdId.setAttribute("data-label", "Order ID");

        var tdStatus = document.createElement("td");
        tdStatus.setAttribute("data-label", "Status");
        tdStatus.appendChild(app.makeEl("span", app.statusToneClass(order.status), order.status));

        var tdTotal = app.makeEl("td", "mono nowrap align-right", app.formatRupees(order.total));
        tdTotal.setAttribute("data-label", "Total");

        var tdTime = app.makeEl("td", "small nowrap num", app.formatTime(order.created_at));
        tdTime.setAttribute("data-label", "Placed");

        var tdAction = document.createElement("td");
        tdAction.className = "align-right";
        tdAction.setAttribute("data-label", "Action");
        var trackLink = app.makeEl("a", "table-link", "Track order");
        trackLink.setAttribute("href", "/orders/" + encodeURIComponent(order.id));
        tdAction.appendChild(trackLink);

        tr.appendChild(tdId);
        tr.appendChild(tdStatus);
        tr.appendChild(tdTotal);
        tr.appendChild(tdTime);
        tr.appendChild(tdAction);
        tbody.appendChild(tr);
      }

      stateEl.classList.add("hidden");
      tableWrap.classList.remove("hidden");
      liveEl.textContent = "Loaded " + orders.length + " orders.";
    } catch (_err) {
      showRetryError("Could not reach the server. Try again.");
    } finally {
      refreshBtn.disabled = !app.getToken();
      retryBtn.disabled = false;
    }
  }

  refreshBtn.addEventListener("click", loadOrders);
  retryBtn.addEventListener("click", loadOrders);
  loadOrders();
})();
