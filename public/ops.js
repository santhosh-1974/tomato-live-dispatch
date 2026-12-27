(function () {
  "use strict";

  var app = window.TomatoApp;
  var refreshBtn = document.getElementById("ops-refresh");
  var updatedEl = document.getElementById("ops-updated");
  var liveEl = document.getElementById("ops-live");
  var alertBox = document.getElementById("ops-alert");
  var alertText = document.getElementById("ops-alert-text");
  var signInLink = document.getElementById("ops-signin-link");
  var summaryEl = document.getElementById("ops-summary");
  var activeCountEl = document.getElementById("ops-active-count");
  var delayCountEl = document.getElementById("ops-delay-count");
  var riderCountEl = document.getElementById("ops-rider-count");
  var ordersPanel = document.getElementById("ops-orders-panel");
  var ordersEmpty = document.getElementById("ops-orders-empty");
  var tableWrap = document.getElementById("ops-table-wrap");
  var tbody = document.getElementById("ops-tbody");
  var ridersPanel = document.getElementById("ops-riders-panel");
  var ridersLayer = document.getElementById("riders-layer");
  var ridersNote = document.getElementById("ops-riders-note");
  var usersPanel = document.getElementById("ops-users-panel");
  var createUserForm = document.getElementById("admin-create-user-form");
  var cuRole = document.getElementById("cu-role");
  var cuCapacityWrap = document.getElementById("cu-capacity-wrap");
  var cuPwInput = document.getElementById("cu-password");
  var cuPwToggle = document.getElementById("cu-password-toggle");
  var cuSubmit = document.getElementById("cu-submit");
  var cuError = document.getElementById("cu-error");
  var filterAllBtn = document.getElementById("filter-all");
  var filterDelayedBtn = document.getElementById("filter-delayed");
  var filterOfferBtn = document.getElementById("filter-offer");
  var filterButtons = [filterAllBtn, filterDelayedBtn, filterOfferBtn];

  if (cuPwToggle && cuPwInput) {
    app.mountPasswordToggle(cuPwToggle, cuPwInput);
  }
  if (cuRole && cuCapacityWrap) {
    cuRole.addEventListener("change", function () {
      cuCapacityWrap.classList.toggle("hidden", cuRole.value !== "rider");
    });
  }

  var pollTimer = null;
  var tickTimer = null;
  var serverOffsetMs = 0;
  var stopped = false;
  var activeFilter = "all";
  var lastActiveOrders = [];
  var lastDelayByOrderId = new Map();

  function showBlocked(message, showSignIn) {
    stopped = true;
    if (pollTimer) { window.clearInterval(pollTimer); pollTimer = null; }
    if (tickTimer) { window.clearInterval(tickTimer); tickTimer = null; }
    summaryEl.classList.add("hidden");
    ordersPanel.classList.add("hidden");
    ridersPanel.classList.add("hidden");
    if (usersPanel) { usersPanel.classList.add("hidden"); }
    alertBox.classList.remove("hidden");
    alertText.textContent = message;
    signInLink.classList.toggle("hidden", !showSignIn);
    refreshBtn.disabled = true;
  }

  function formatCountdown(expiresAtIso) {
    if (!expiresAtIso) {
      return "None";
    }
    var expiresMs = new Date(expiresAtIso).getTime();
    if (Number.isNaN(expiresMs)) {
      return "Unknown";
    }
    var remainingSec = Math.ceil((expiresMs - (Date.now() + serverOffsetMs)) / 1000);
    if (remainingSec <= 0) {
      return "Expired";
    }
    return remainingSec + "s";
  }

  function updateCountdowns() {
    var cells = tbody.querySelectorAll("[data-offer-expires]");
    for (var i = 0; i < cells.length; i += 1) {
      var cell = cells[i];
      var exp = cell.getAttribute("data-offer-expires");
      cell.textContent = formatCountdown(exp);
    }
  }

  function renderRidersPlot(riders) {
    while (ridersLayer.firstChild) {
      ridersLayer.removeChild(ridersLayer.firstChild);
    }

    if (!Array.isArray(riders) || riders.length === 0) {
      ridersNote.textContent = "No online riders reported in Redis GEO.";
      return;
    }

    var minLat = riders[0].lat;
    var maxLat = riders[0].lat;
    var minLng = riders[0].lng;
    var maxLng = riders[0].lng;

    for (var i = 1; i < riders.length; i += 1) {
      if (riders[i].lat < minLat) { minLat = riders[i].lat; }
      if (riders[i].lat > maxLat) { maxLat = riders[i].lat; }
      if (riders[i].lng < minLng) { minLng = riders[i].lng; }
      if (riders[i].lng > maxLng) { maxLng = riders[i].lng; }
    }

    var latSpan = Math.max(maxLat - minLat, 0.004);
    var lngSpan = Math.max(maxLng - minLng, 0.004);
    var ns = "http://www.w3.org/2000/svg";

    for (var j = 0; j < riders.length; j += 1) {
      var r = riders[j];
      var x = Math.round(56 + ((r.lng - minLng) / lngSpan) * 528);
      var y = Math.round(224 - ((r.lat - minLat) / latSpan) * 168);

      var ring = document.createElementNS(ns, "circle");
      ring.setAttribute("cx", String(x));
      ring.setAttribute("cy", String(y));
      ring.setAttribute("r", "10");
      ring.setAttribute("fill", "none");
      ring.setAttribute("stroke", "#EF4444");
      ring.setAttribute("stroke-width", "1.5");
      ridersLayer.appendChild(ring);

      var dot = document.createElementNS(ns, "circle");
      dot.setAttribute("cx", String(x));
      dot.setAttribute("cy", String(y));
      dot.setAttribute("r", "5");
      dot.setAttribute("fill", "#DC2626");

      var title = document.createElementNS(ns, "title");
      title.textContent = "Rider " + app.shortId(r.id) + " (" + r.lat.toFixed(4) + ", " + r.lng.toFixed(4) + ")";
      dot.appendChild(title);
      ridersLayer.appendChild(dot);

      if (riders.length <= 12) {
        var label = document.createElementNS(ns, "text");
        label.setAttribute("x", String(x));
        label.setAttribute("y", String(Math.max(24, y - 16)));
        label.setAttribute("text-anchor", "middle");
        label.setAttribute("font-size", "14");
        label.setAttribute("class", "plot-rest-label");
        label.textContent = app.shortId(r.id);
        ridersLayer.appendChild(label);
      }
    }

    ridersNote.textContent =
      minLat.toFixed(4) + ", " + minLng.toFixed(4) + " to " + maxLat.toFixed(4) + ", " + maxLng.toFixed(4);
  }

  function updateFilterLabels(activeOrders, delayByOrderId) {
    var delayedCount = 0;
    var offerCount = 0;
    for (var i = 0; i < activeOrders.length; i += 1) {
      var order = activeOrders[i];
      if (delayByOrderId.has(order.order_id)) {
        delayedCount += 1;
      }
      if (order.pending_offer && order.pending_offer.expires_at) {
        offerCount += 1;
      }
    }
    filterAllBtn.textContent = "All (" + activeOrders.length + ")";
    filterDelayedBtn.textContent = "Delayed (" + delayedCount + ")";
    filterOfferBtn.textContent = "Pending offer (" + offerCount + ")";
  }

  function renderOrdersTable(activeOrders, delayByOrderId) {
    updateFilterLabels(activeOrders, delayByOrderId);

    var filtered = [];
    for (var k = 0; k < activeOrders.length; k += 1) {
      var candidate = activeOrders[k];
      if (activeFilter === "delayed" && !delayByOrderId.has(candidate.order_id)) {
        continue;
      }
      if (activeFilter === "offer" && !(candidate.pending_offer && candidate.pending_offer.expires_at)) {
        continue;
      }
      filtered.push(candidate);
    }

    tbody.textContent = "";
    if (filtered.length === 0) {
      ordersEmpty.classList.remove("hidden");
      tableWrap.classList.add("hidden");
      return;
    }

    ordersEmpty.classList.add("hidden");
    tableWrap.classList.remove("hidden");

    for (var i = 0; i < filtered.length; i += 1) {
      var order = filtered[i];
      var tr = document.createElement("tr");

      var tdId = document.createElement("td");
      tdId.setAttribute("data-label", "Order ID");
      var link = app.makeEl("a", "table-link mono nowrap", app.shortId(order.order_id));
      link.setAttribute("href", "/orders/" + encodeURIComponent(order.order_id));
      tdId.appendChild(link);

      var tdStatus = document.createElement("td");
      tdStatus.setAttribute("data-label", "Status");
      tdStatus.appendChild(app.makeEl("span", app.statusToneClass(order.status), order.status));

      var tdPayment = document.createElement("td");
      tdPayment.setAttribute("data-label", "Payment");
      tdPayment.appendChild(app.makeEl("span", app.statusToneClass(order.payment_status), order.payment_status));

      var tdRider = app.makeEl("td", "mono nowrap", order.rider_id ? app.shortId(order.rider_id) : "None");
      tdRider.setAttribute("data-label", "Assigned rider");

      var tdOffer = document.createElement("td");
      tdOffer.className = "mono nowrap align-right";
      tdOffer.setAttribute("data-label", "Offer");
      if (order.pending_offer && order.pending_offer.expires_at) {
        tdOffer.setAttribute("data-offer-expires", order.pending_offer.expires_at);
        tdOffer.textContent = formatCountdown(order.pending_offer.expires_at);
      } else {
        tdOffer.textContent = "None";
      }

      var delayEntry = delayByOrderId.get(order.order_id);
      var reason = delayEntry ? delayEntry.delay_reason : "NOT_DELAYED";
      var tdDelay = document.createElement("td");
      tdDelay.setAttribute("data-label", "Delay reason");
      tdDelay.appendChild(app.makeEl("span", app.statusToneClass(reason), reason));

      tr.appendChild(tdId);
      tr.appendChild(tdStatus);
      tr.appendChild(tdPayment);
      tr.appendChild(tdRider);
      tr.appendChild(tdOffer);
      tr.appendChild(tdDelay);
      tbody.appendChild(tr);
    }
  }

  for (var f = 0; f < filterButtons.length; f += 1) {
    filterButtons[f].addEventListener("click", function (event) {
      var next = event.currentTarget.getAttribute("data-filter") || "all";
      activeFilter = next;
      for (var m = 0; m < filterButtons.length; m += 1) {
        var btn = filterButtons[m];
        btn.setAttribute("aria-pressed", btn.getAttribute("data-filter") === activeFilter ? "true" : "false");
      }
      renderOrdersTable(lastActiveOrders, lastDelayByOrderId);
    });
  }

  if (createUserForm) {
    createUserForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      cuError.classList.add("hidden");

      var role = cuRole.value;
      var name = document.getElementById("cu-name").value.trim();
      var email = document.getElementById("cu-email").value.trim();
      var password = cuPwInput.value;
      var latRaw = document.getElementById("cu-lat").value.trim();
      var lngRaw = document.getElementById("cu-lng").value.trim();
      var capRaw = document.getElementById("cu-capacity").value.trim();

      if (!name || !email || password.length < 8) {
        cuError.textContent = "Enter name, email, and a password of at least 8 characters.";
        cuError.classList.remove("hidden");
        return;
      }

      var payload = { name: name, email: email, password: password, role: role };
      if (latRaw !== "" && lngRaw !== "") {
        payload.lat = Number(latRaw);
        payload.lng = Number(lngRaw);
      }
      if (role === "rider" && capRaw !== "") {
        payload.capacity = Math.round(Number(capRaw));
      }

      cuSubmit.disabled = true;
      cuSubmit.textContent = "Creating...";

      try {
        var res = await app.apiFetch("/api/admin/users", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        var body = await app.readJsonSafe(res);
        if (!res.ok) {
          var msg = body && body.error && body.error.message ? body.error.message : "Could not create user.";
          cuError.textContent = msg;
          cuError.classList.remove("hidden");
          return;
        }
        createUserForm.reset();
        cuCapacityWrap.classList.toggle("hidden", cuRole.value !== "rider");
        app.toast("Created " + role + " account for " + email + ".", "success");
      } catch (_err) {
        cuError.textContent = "Unable to reach the server.";
        cuError.classList.remove("hidden");
      } finally {
        cuSubmit.disabled = false;
        cuSubmit.textContent = "Create account";
      }
    });
  }

  async function refreshOps() {
    if (stopped) {
      return;
    }
    var token = app.getToken();
    if (!token) {
      showBlocked("Sign in with an admin account to access Operations.", true);
      return;
    }

    refreshBtn.disabled = true;

    try {
      var results = await Promise.all([
        app.apiFetch("/api/admin/overview", { method: "GET" }),
        app.apiFetch("/api/admin/delays", { method: "GET" }),
      ]);
      var overviewRes = results[0];
      var delaysRes = results[1];

      if (overviewRes.status === 401 || delaysRes.status === 401) {
        app.clearSession();
        showBlocked("Session expired. Please sign in again.", true);
        return;
      }

      if (overviewRes.status === 403 || delaysRes.status === 403) {
        showBlocked("Admin access is required for Operations.", false);
        return;
      }

      if (!overviewRes.ok || !delaysRes.ok) {
        alertBox.classList.remove("hidden");
        alertText.textContent = "Could not refresh operations data. Retrying automatically.";
        signInLink.classList.add("hidden");
        return;
      }

      var overview = await app.readJsonSafe(overviewRes);
      var delaysBody = await app.readJsonSafe(delaysRes);
      if (!overview || !delaysBody) {
        return;
      }

      if (overview.server_time) {
        var serverMs = new Date(overview.server_time).getTime();
        if (!Number.isNaN(serverMs)) {
          serverOffsetMs = serverMs - Date.now();
        }
      }

      var activeOrders = Array.isArray(overview.active_orders) ? overview.active_orders : [];
      var onlineRiders = Array.isArray(overview.online_riders) ? overview.online_riders : [];
      var delays = Array.isArray(delaysBody.delays) ? delaysBody.delays : [];

      var delayByOrderId = new Map();
      for (var i = 0; i < delays.length; i += 1) {
        delayByOrderId.set(delays[i].order_id, delays[i]);
      }

      lastActiveOrders = activeOrders;
      lastDelayByOrderId = delayByOrderId;

      alertBox.classList.add("hidden");
      summaryEl.classList.remove("hidden");
      ordersPanel.classList.remove("hidden");
      ridersPanel.classList.remove("hidden");
      if (usersPanel) { usersPanel.classList.remove("hidden"); }

      activeCountEl.textContent = String(activeOrders.length);
      delayCountEl.textContent = String(delays.length);
      riderCountEl.textContent = String(onlineRiders.length);

      renderOrdersTable(activeOrders, delayByOrderId);
      renderRidersPlot(onlineRiders);

      var stamp = overview.server_time ? app.formatTime(overview.server_time) : app.formatTime(new Date().toISOString());
      updatedEl.textContent = "Last updated: " + stamp + ". Polling every 5 seconds.";
      liveEl.textContent = activeOrders.length + " active orders, " + delays.length + " delayed, " + onlineRiders.length + " online riders.";
    } catch (_err) {
      alertBox.classList.remove("hidden");
      alertText.textContent = "Unable to reach the server. Retrying automatically.";
      signInLink.classList.add("hidden");
    } finally {
      if (!stopped) {
        refreshBtn.disabled = false;
      }
    }
  }

  refreshBtn.addEventListener("click", refreshOps);
  refreshOps();
  pollTimer = window.setInterval(refreshOps, 5000);
  tickTimer = window.setInterval(updateCountdowns, 1000);

  window.addEventListener("beforeunload", function () {
    stopped = true;
    if (pollTimer) { window.clearInterval(pollTimer); }
    if (tickTimer) { window.clearInterval(tickTimer); }
  });
})();
