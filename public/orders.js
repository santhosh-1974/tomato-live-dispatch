(function () {
  "use strict";

  var app = window.TomatoApp;
  var stateEl = document.getElementById("orders-state");
  var liveEl = document.getElementById("orders-live");
  var alertBox = document.getElementById("orders-alert");
  var alertText = document.getElementById("orders-alert-text");
  var signInLink = document.getElementById("orders-signin-link");
  var retryBtn = document.getElementById("orders-retry-btn");
  var refreshBtn = document.getElementById("orders-refresh");
  var tableWrap = document.getElementById("orders-table-wrap");
  var tbody = document.getElementById("orders-tbody");

  function showSignedOut(message) {
    stateEl.classList.add("hidden");
    tableWrap.classList.add("hidden");
    alertBox.classList.remove("hidden");
    alertText.textContent = message;
    signInLink.classList.remove("hidden");
    retryBtn.classList.add("hidden");
    refreshBtn.disabled = true;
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

        var tdId = app.makeEl("td", "mono", app.shortId(order.id));
        var tdStatus = document.createElement("td");
        tdStatus.appendChild(app.makeEl("span", app.statusToneClass(order.status), order.status));
        var tdTotal = app.makeEl("td", "mono", app.formatRupees(order.total));
        var tdTime = app.makeEl("td", "small", app.formatTime(order.created_at));
        var tdAction = document.createElement("td");
        var trackLink = app.makeEl("a", "table-link", "Track");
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
