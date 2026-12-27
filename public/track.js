(function () {
  "use strict";

  var app = window.TomatoApp;
  var parts = window.location.pathname.split("/").filter(Boolean);
  var orderId = parts.length >= 2 ? decodeURIComponent(parts[1]) : "";

  document.title = "Order " + app.shortId(orderId) + " | Tomato Live";
  document.getElementById("order-short-id").textContent = app.shortId(orderId);

  var connectionLine = document.getElementById("connection-line");
  var liveEl = document.getElementById("track-live");
  var alertBox = document.getElementById("track-alert");
  var alertText = document.getElementById("track-alert-text");
  var signInLink = document.getElementById("track-signin-link");
  var summaryEl = document.getElementById("track-summary");
  var workspaceEl = document.getElementById("track-workspace");
  var supportPanel = document.getElementById("support-panel");
  var currentStatusEl = document.getElementById("current-status");
  var paymentLineEl = document.getElementById("payment-line");
  var actionsBarEl = document.getElementById("track-actions");
  var etaValueEl = document.getElementById("eta-value");
  var etaBasisEl = document.getElementById("eta-basis");
  var riderStateEl = document.getElementById("rider-state");
  var riderIdTextEl = document.getElementById("rider-id-text");
  var timelineEl = document.getElementById("status-timeline");
  var plotBoundsEl = document.getElementById("plot-bounds");
  var plotNoteEl = document.getElementById("plot-note");
  var supportForm = document.getElementById("support-form");
  var supportQuestion = document.getElementById("support-question");
  var supportSubmit = document.getElementById("support-submit");
  var supportError = document.getElementById("support-error");
  var supportAnswer = document.getElementById("support-answer");
  var supportAnswerText = document.getElementById("support-answer-text");
  var supportAnswerMeta = document.getElementById("support-answer-meta");

  var STEPS = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];
  var BASIS_LABELS = {
    with_rider: "Basis: with assigned rider",
    after_pickup: "Basis: after pickup",
    estimate_without_rider: "Basis: estimate without rider",
  };

  var coordsState = {
    restaurant: null,
    drop: null,
    rider: null,
  };
  var activeController = null;
  var reconnectTimer = null;
  var retryDelay = 1000;
  var stopped = false;

  function setConnection(state) {
    connectionLine.className = "conn-line";
    if (state === "live") {
      connectionLine.textContent = "Connection: live";
      connectionLine.classList.add("conn-live");
    } else if (state === "reconnecting") {
      connectionLine.textContent = "Connection: reconnecting";
      connectionLine.classList.add("conn-warn");
    } else if (state === "stopped") {
      connectionLine.textContent = "Connection: stopped";
      connectionLine.classList.add("conn-stop");
    } else {
      connectionLine.textContent = "Connection: connecting";
    }
  }

  function showFatalError(message, showSignIn) {
    stopped = true;
    setConnection("stopped");
    summaryEl.classList.add("hidden");
    workspaceEl.classList.add("hidden");
    supportPanel.classList.add("hidden");
    alertBox.classList.remove("hidden");
    alertText.textContent = message;
    if (showSignIn) {
      signInLink.classList.remove("hidden");
    } else {
      signInLink.classList.add("hidden");
    }
  }

  function renderTimeline(status) {
    timelineEl.textContent = "";
    if (status === "CANCELLED") {
      var cancelledLi = document.createElement("li");
      cancelledLi.className = "step-current";
      cancelledLi.appendChild(app.makeEl("span", "mono", "CANCELLED"));
      cancelledLi.appendChild(app.makeEl("span", "tag tag-alert", "Stopped"));
      timelineEl.appendChild(cancelledLi);
      return;
    }

    var activeIndex = STEPS.indexOf(status);
    for (var i = 0; i < STEPS.length; i += 1) {
      var step = STEPS[i];
      var li = document.createElement("li");
      var markerText = "Pending";
      var markerClass = "small muted";
      if (i < activeIndex) {
        li.className = "step-done";
        markerText = "Completed";
        markerClass = "small status-ok";
      } else if (i === activeIndex) {
        li.className = "step-current";
        markerText = "Current";
        markerClass = "tag tag-alert";
      }
      li.appendChild(app.makeEl("span", "mono", step));
      li.appendChild(app.makeEl("span", markerClass, markerText));
      timelineEl.appendChild(li);
    }
  }

  function renderEta(eta, status) {
    if (status === "CANCELLED") {
      etaValueEl.textContent = "Cancelled";
      etaBasisEl.textContent = "No estimate for cancelled orders";
      return;
    }
    if (status === "DELIVERED") {
      etaValueEl.textContent = "Delivered";
      etaBasisEl.textContent = "Order complete";
      return;
    }
    if (!eta || typeof eta.minutes !== "number") {
      etaValueEl.textContent = "Unavailable";
      etaBasisEl.textContent = "";
      return;
    }
    etaValueEl.textContent = "Estimated " + eta.minutes + " min";
    etaBasisEl.textContent = BASIS_LABELS[eta.basis] || ("Basis: " + String(eta.basis || "unknown"));
  }

  function renderRider(status, riderId, riderOnline) {
    if (status === "CANCELLED") {
      riderStateEl.textContent = "Order cancelled";
      riderIdTextEl.textContent = riderId ? "Previous rider: " + app.shortId(riderId) : "";
      return;
    }
    if (!riderId) {
      riderStateEl.textContent = "No rider yet";
      riderIdTextEl.textContent = "Waiting for offer acceptance";
      return;
    }
    if (riderOnline === false) {
      riderStateEl.textContent = "Rider offline";
    } else {
      riderStateEl.textContent = "Rider assigned";
    }
    riderIdTextEl.textContent = "ID: " + app.shortId(riderId);
  }

  function projectPlot() {
    var points = [];
    if (coordsState.restaurant) { points.push(coordsState.restaurant); }
    if (coordsState.drop) { points.push(coordsState.drop); }
    if (coordsState.rider) { points.push(coordsState.rider); }

    if (points.length === 0) {
      plotBoundsEl.textContent = "";
      plotNoteEl.textContent = "No coordinates available for this order.";
      return;
    }

    var minLat = points[0].lat;
    var maxLat = points[0].lat;
    var minLng = points[0].lng;
    var maxLng = points[0].lng;

    for (var i = 1; i < points.length; i += 1) {
      if (points[i].lat < minLat) { minLat = points[i].lat; }
      if (points[i].lat > maxLat) { maxLat = points[i].lat; }
      if (points[i].lng < minLng) { minLng = points[i].lng; }
      if (points[i].lng > maxLng) { maxLng = points[i].lng; }
    }

    var latSpan = Math.max(maxLat - minLat, 0.004);
    var lngSpan = Math.max(maxLng - minLng, 0.004);
    plotBoundsEl.textContent = minLat.toFixed(4) + ", " + minLng.toFixed(4) + " to " + maxLat.toFixed(4) + ", " + maxLng.toFixed(4);

    function toXY(p) {
      return {
        x: Math.round(56 + ((p.lng - minLng) / lngSpan) * 368),
        y: Math.round(224 - ((p.lat - minLat) / latSpan) * 168),
      };
    }

    var routeLine = document.getElementById("route-line");
    var restMarker = document.getElementById("rest-marker");
    var dropMarker = document.getElementById("drop-marker");
    var riderMarker = document.getElementById("rider-marker");

    if (coordsState.restaurant) {
      var r = toXY(coordsState.restaurant);
      restMarker.setAttribute("transform", "translate(" + r.x + " " + r.y + ")");
      restMarker.classList.remove("hidden");
      routeLine.setAttribute("x1", String(r.x));
      routeLine.setAttribute("y1", String(r.y));
    } else {
      restMarker.classList.add("hidden");
    }

    if (coordsState.drop) {
      var d = toXY(coordsState.drop);
      dropMarker.setAttribute("transform", "translate(" + d.x + " " + d.y + ")");
      dropMarker.classList.remove("hidden");
      routeLine.setAttribute("x2", String(d.x));
      routeLine.setAttribute("y2", String(d.y));
    } else {
      dropMarker.classList.add("hidden");
    }

    if (coordsState.restaurant && coordsState.drop) {
      routeLine.classList.remove("hidden");
    } else {
      routeLine.classList.add("hidden");
    }

    if (coordsState.rider) {
      var rd = toXY(coordsState.rider);
      riderMarker.style.transform = "translate(" + rd.x + "px, " + rd.y + "px)";
      riderMarker.classList.remove("hidden");
      plotNoteEl.textContent = "Showing live rider position relative to restaurant and drop.";
    } else {
      riderMarker.classList.add("hidden");
      plotNoteEl.textContent = "No rider location reported yet.";
    }
  }

  var latestStatus = null;
  var latestRiderId = null;

  function applyStatus(status, riderId, riderOnline, paymentStatus, refundRequired) {
    latestStatus = status;
    latestRiderId = riderId;
    currentStatusEl.textContent = status;
    currentStatusEl.className = "telemetry-value " + (status === "CANCELLED" ? "status-alert" : status === "DELIVERED" ? "status-ok" : "");
    renderTimeline(status);
    renderRider(status, riderId, riderOnline);

    if (typeof paymentStatus === "string") {
      var extra = refundRequired ? " (refund required)" : "";
      paymentLineEl.textContent = "Payment: " + paymentStatus + extra;
    }

    liveEl.textContent = "Order status is now " + status;
    renderTrackActions(status, riderId, paymentStatus);
  }

  function renderTrackActions(status, riderId, paymentStatus) {
    if (!actionsBarEl) {
      return;
    }
    actionsBarEl.textContent = "";
    var user = app.getUser();
    if (!user) {
      return;
    }
    var list = [];
    if (user.role === "customer" && status === "PLACED") {
      list.push({ status: "CANCELLED", label: "Cancel order", cls: "btn btn-danger" });
    } else if (user.role === "restaurant") {
      if (status === "PLACED" && paymentStatus === "PAID") {
        list.push({ status: "ACCEPTED", label: "Accept order", cls: "btn btn-primary" });
      }
      if (status === "ACCEPTED") {
        list.push({ status: "READY", label: "Mark ready", cls: "btn btn-primary" });
      }
      if (status === "PLACED" || status === "ACCEPTED" || status === "READY") {
        list.push({ status: "CANCELLED", label: "Cancel order", cls: "btn btn-danger" });
      }
    } else if (user.role === "rider" && riderId === user.id) {
      if (status === "READY") {
        list.push({ status: "PICKED_UP", label: "Mark picked up", cls: "btn btn-primary" });
      }
      if (status === "PICKED_UP") {
        list.push({ status: "DELIVERED", label: "Mark delivered", cls: "btn btn-primary" });
      }
    } else if (user.role === "admin" && status !== "DELIVERED" && status !== "CANCELLED") {
      list.push({ status: "CANCELLED", label: "Cancel order", cls: "btn btn-danger" });
    }

    for (var i = 0; i < list.length; i += 1) {
      (function (act) {
        var btn = app.makeEl("button", act.cls, act.label);
        btn.type = "button";
        btn.addEventListener("click", async function () {
          btn.disabled = true;
          try {
            var res = await app.apiFetch("/api/orders/" + encodeURIComponent(orderId) + "/status", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ status: act.status }),
            });
            var body = await app.readJsonSafe(res);
            if (!res.ok) {
              app.toast(body && body.error && body.error.message ? body.error.message : "Status update failed.", "error");
              return;
            }
            app.toast("Order updated to " + act.status + ".", "success");
          } catch (_err) {
            app.toast("Unable to reach server.", "error");
          } finally {
            btn.disabled = false;
          }
        });
        actionsBarEl.appendChild(btn);
      })(list[i]);
    }
  }

  function handleSseEvent(eventName, payload) {
    if (eventName === "snapshot" && payload && payload.order) {
      alertBox.classList.add("hidden");
      summaryEl.classList.remove("hidden");
      workspaceEl.classList.remove("hidden");
      supportPanel.classList.remove("hidden");

      coordsState.restaurant = payload.restaurant || null;
      coordsState.drop = payload.drop || null;
      coordsState.rider = payload.rider_location
        ? { lat: payload.rider_location.lat, lng: payload.rider_location.lng }
        : null;

      applyStatus(
        payload.order.status,
        payload.order.rider_id,
        payload.rider_location ? payload.rider_location.online : null,
        payload.order.payment_status,
        payload.order.refund_required,
      );
      renderEta(payload.eta, payload.order.status);
      projectPlot();
      return;
    }

    if (eventName === "status" && payload) {
      applyStatus(
        payload.status || latestStatus,
        payload.rider_id !== undefined ? payload.rider_id : latestRiderId,
        null,
        payload.payment_status,
        payload.refund_required,
      );
      if (payload.status === "CANCELLED" || payload.status === "DELIVERED") {
        renderEta(null, payload.status);
      }
      return;
    }

    if (eventName === "location" && payload) {
      coordsState.rider = { lat: payload.lat, lng: payload.lng };
      if (payload.eta) {
        renderEta(payload.eta, latestStatus);
      }
      if (payload.rider_id) {
        renderRider(latestStatus, payload.rider_id, true);
      }
      projectPlot();
      return;
    }

    if (eventName === "eta" && payload) {
      renderEta(payload, latestStatus);
    }
  }

  async function connect() {
    if (stopped) {
      return;
    }
    if (!orderId) {
      showFatalError("Order not found.", false);
      return;
    }
    if (!app.getToken()) {
      showFatalError("Session expired. Sign in to track this order.", true);
      return;
    }

    activeController = new AbortController();
    try {
      var result = await app.streamSse("/api/orders/" + encodeURIComponent(orderId) + "/track", {
        controller: activeController,
        onOpen: function () {
          retryDelay = 1000;
          setConnection("live");
        },
        onEvent: handleSseEvent,
        onAuthError: function () {
          app.clearSession();
          showFatalError("Session expired. Please sign in again.", true);
        },
        onHttpError: function (status) {
          if (status === 401) {
            app.clearSession();
            showFatalError("Session expired. Please sign in again.", true);
          } else if (status === 403) {
            showFatalError("You do not have access to this order.", false);
          } else if (status === 404) {
            showFatalError("Order not found.", false);
          } else {
            showFatalError("Unable to load tracking data.", false);
          }
        },
      });

      if (result.terminal || stopped) {
        return;
      }
    } catch (err) {
      if (stopped || (err && err.name === "AbortError")) {
        return;
      }
    }

    setConnection("reconnecting");
    liveEl.textContent = "Connection lost. Reconnecting.";
    reconnectTimer = window.setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 10000);
  }

  window.addEventListener("beforeunload", function () {
    stopped = true;
    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer);
    }
    if (activeController) {
      activeController.abort();
    }
  });

  supportForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    supportError.classList.add("hidden");
    supportAnswer.classList.add("hidden");

    var question = supportQuestion.value.trim();
    if (!question) {
      supportError.textContent = "Enter a question about this order.";
      supportError.classList.remove("hidden");
      return;
    }

    supportSubmit.disabled = true;
    supportSubmit.textContent = "Asking...";

    try {
      var res = await app.apiFetch("/api/support/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: question, order_id: orderId }),
      });

      if (res.status === 401) {
        app.clearSession();
        showFatalError("Session expired. Please sign in again.", true);
        return;
      }

      var data = await app.readJsonSafe(res);
      if (!res.ok || !data) {
        var errMsg = data && data.error && typeof data.error.message === "string"
          ? data.error.message
          : "Unable to answer right now.";
        supportError.textContent = errMsg;
        supportError.classList.remove("hidden");
        return;
      }

      supportAnswerText.textContent = data.answer;
      supportAnswerMeta.textContent =
        "Status: " + data.status + " | Delay reason: " + data.delay_reason +
        " | Tools used: " + (Array.isArray(data.tools_used) ? data.tools_used.join(", ") : "none");
      supportAnswer.classList.remove("hidden");
    } catch (_err) {
      supportError.textContent = "Could not reach support. Try again.";
      supportError.classList.remove("hidden");
    } finally {
      supportSubmit.disabled = false;
      supportSubmit.textContent = "Ask support";
    }
  });

  connect();
})();
