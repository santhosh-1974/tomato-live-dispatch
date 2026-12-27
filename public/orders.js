(function () {
  "use strict";

  var app = window.TomatoApp;
  var authView = document.getElementById("orders-auth-view");
  var authRoot = document.getElementById("orders-auth-root");
  var dashboardView = document.getElementById("orders-dashboard-view");
  var riderPanel = document.getElementById("rider-panel");
  var riderOffersBody = document.getElementById("rider-offers-body");
  var riderOffersEmpty = document.getElementById("rider-offers-empty");
  var riderOffersRefresh = document.getElementById("rider-offers-refresh");
  var riderPingForm = document.getElementById("rider-ping-form");
  var riderLatInput = document.getElementById("rider-lat");
  var riderLngInput = document.getElementById("rider-lng");

  var headingContext = document.getElementById("orders-context");
  var newOrderBtn = document.getElementById("new-order-btn");
  var refreshBtn = document.getElementById("orders-refresh");
  var refreshIcon = document.getElementById("orders-refresh-icon");
  var kpiTotal = document.getElementById("kpi-total");
  var kpiActive = document.getElementById("kpi-active");
  var kpiCompleted = document.getElementById("kpi-completed");
  var kpiSpent = document.getElementById("kpi-spent");
  var searchInput = document.getElementById("orders-search");
  var filterRow = document.getElementById("orders-filter-row");
  var liveEl = document.getElementById("orders-live");
  var skeletonEl = document.getElementById("orders-skeleton");
  var alertBox = document.getElementById("orders-alert");
  var alertText = document.getElementById("orders-alert-text");
  var retryBtn = document.getElementById("orders-retry-btn");
  var emptyState = document.getElementById("orders-empty");
  var emptyTitle = document.getElementById("orders-empty-title");
  var emptyText = document.getElementById("orders-empty-text");
  var emptyCta = document.getElementById("orders-empty-cta");
  var tableWrap = document.getElementById("orders-table-wrap");
  var tbody = document.getElementById("orders-tbody");

  // Create order modal
  var createModal = document.getElementById("create-order-modal");
  var createClose = document.getElementById("create-order-close");
  var createCancel = document.getElementById("create-order-cancel");
  var createForm = document.getElementById("create-order-form");
  var restSelect = document.getElementById("order-restaurant");
  var itemsContainer = document.getElementById("order-items-list");
  var addItemBtn = document.getElementById("add-item-btn");
  var dropLatInput = document.getElementById("order-drop-lat");
  var dropLngInput = document.getElementById("order-drop-lng");
  var prepMinutesInput = document.getElementById("order-prep-minutes");
  var totalPreviewEl = document.getElementById("order-total-preview");
  var createErrorEl = document.getElementById("create-order-error");
  var createSubmitBtn = document.getElementById("create-order-submit");

  // Order details drawer
  var detailDrawer = document.getElementById("order-detail-drawer");
  var detailClose = document.getElementById("detail-close");
  var detailTitle = document.getElementById("detail-title");
  var detailBody = document.getElementById("detail-body");
  var detailFooter = document.getElementById("detail-footer");

  var STATUS_FILTERS = ["ALL", "PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"];
  var ACTIVE_STATUSES = { PLACED: true, ACCEPTED: true, READY: true, PICKED_UP: true };
  var TIMELINE_STEPS = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];

  var allOrders = [];
  var restaurants = [];
  var currentFilter = "ALL";
  var searchQuery = "";
  var draftIdempotencyKey = null;
  var authMounted = false;
  var riderPollTimer = null;

  function showAuthScreen() {
    if (riderPollTimer) {
      window.clearInterval(riderPollTimer);
      riderPollTimer = null;
    }
    dashboardView.classList.add("hidden");
    authView.classList.remove("hidden");
    if (!authMounted && window.TomatoAuth) {
      authMounted = true;
      window.TomatoAuth.mountAuth(authRoot, {
        onSuccess: function () {
          showDashboard();
        },
      });
    }
  }

  function roleActionsForOrder(order, user) {
    if (!user) {
      return [];
    }
    var list = [];
    if (user.role === "customer" && order.status === "PLACED") {
      list.push({ status: "CANCELLED", label: "Cancel order", cls: "btn btn-danger" });
    }
    if (user.role === "restaurant") {
      if (order.status === "PLACED" && order.payment_status === "PAID") {
        list.push({ status: "ACCEPTED", label: "Accept order", cls: "btn btn-primary" });
      }
      if (order.status === "ACCEPTED") {
        list.push({ status: "READY", label: "Mark ready", cls: "btn btn-primary" });
      }
      if (order.status === "PLACED" || order.status === "ACCEPTED" || order.status === "READY") {
        list.push({ status: "CANCELLED", label: "Cancel order", cls: "btn btn-danger" });
      }
    }
    if (user.role === "rider" && order.rider_id === user.id) {
      if (order.status === "READY") {
        list.push({ status: "PICKED_UP", label: "Mark picked up", cls: "btn btn-primary" });
      }
      if (order.status === "PICKED_UP") {
        list.push({ status: "DELIVERED", label: "Mark delivered", cls: "btn btn-primary" });
      }
    }
    if (user.role === "admin" && ACTIVE_STATUSES[order.status]) {
      list.push({ status: "CANCELLED", label: "Cancel order", cls: "btn btn-danger" });
    }
    return list;
  }

  function updateKpis(orders) {
    var total = orders.length;
    var active = 0;
    var completed = 0;
    var spentPaise = 0;

    for (var i = 0; i < orders.length; i += 1) {
      var o = orders[i];
      if (ACTIVE_STATUSES[o.status]) {
        active += 1;
      }
      if (o.status === "DELIVERED") {
        completed += 1;
      }
      if (o.status !== "CANCELLED") {
        spentPaise += typeof o.total === "number" ? o.total : 0;
      }
    }

    kpiTotal.textContent = String(total);
    kpiActive.textContent = String(active);
    kpiCompleted.textContent = String(completed);
    kpiSpent.textContent = app.formatRupees(spentPaise);
  }

  function renderFilterTabs(orders) {
    var counts = { ALL: orders.length };
    for (var i = 0; i < orders.length; i += 1) {
      var st = orders[i].status;
      counts[st] = (counts[st] || 0) + 1;
    }

    filterRow.textContent = "";
    for (var j = 0; j < STATUS_FILTERS.length; j += 1) {
      var key = STATUS_FILTERS[j];
      var count = counts[key] || 0;
      var label = key === "ALL" ? "All (" + count + ")" : key + " (" + count + ")";
      var btn = app.makeEl("button", "tab-btn", label);
      btn.type = "button";
      btn.setAttribute("data-status", key);
      btn.setAttribute("aria-pressed", key === currentFilter ? "true" : "false");
      btn.addEventListener("click", function (ev) {
        currentFilter = ev.currentTarget.getAttribute("data-status") || "ALL";
        renderFilterTabs(allOrders);
        renderOrdersTable();
      });
      filterRow.appendChild(btn);
    }
  }

  function matchesSearch(order, q) {
    if (!q) {
      return true;
    }
    var needle = q.toLowerCase();
    if (String(order.id).toLowerCase().indexOf(needle) !== -1) {
      return true;
    }
    if (String(order.status).toLowerCase().indexOf(needle) !== -1) {
      return true;
    }
    if (Array.isArray(order.items)) {
      for (var i = 0; i < order.items.length; i += 1) {
        if (String(order.items[i].name || "").toLowerCase().indexOf(needle) !== -1) {
          return true;
        }
      }
    }
    return false;
  }

  function renderOrdersTable() {
    var user = app.getUser();
    var filtered = [];
    for (var i = 0; i < allOrders.length; i += 1) {
      var o = allOrders[i];
      if (currentFilter !== "ALL" && o.status !== currentFilter) {
        continue;
      }
      if (!matchesSearch(o, searchQuery)) {
        continue;
      }
      filtered.push(o);
    }

    tbody.textContent = "";
    if (allOrders.length === 0) {
      tableWrap.classList.add("hidden");
      emptyState.classList.remove("hidden");
      emptyTitle.textContent = "You have no orders yet";
      if (user && user.role === "customer") {
        emptyText.textContent = "Select a restaurant, add items, and place your first order to watch dispatch and live tracking.";
        emptyCta.classList.remove("hidden");
      } else {
        emptyText.textContent = "Orders assigned to your account will appear here automatically.";
        emptyCta.classList.add("hidden");
      }
      return;
    }

    if (filtered.length === 0) {
      tableWrap.classList.add("hidden");
      emptyState.classList.remove("hidden");
      emptyTitle.textContent = "No matching orders";
      emptyText.textContent = "Clear the search or switch status filter to see other orders.";
      emptyCta.classList.add("hidden");
      return;
    }

    emptyState.classList.add("hidden");
    tableWrap.classList.remove("hidden");

    for (var k = 0; k < filtered.length; k += 1) {
      (function (order) {
        var tr = document.createElement("tr");
        tr.className = "row-clickable";

        var tdId = app.makeEl("td", "mono nowrap", app.shortId(order.id));
        tdId.setAttribute("data-label", "Order ID");

        var tdItems = document.createElement("td");
        tdItems.setAttribute("data-label", "Items");
        var itemSummary = "No items";
        if (Array.isArray(order.items) && order.items.length > 0) {
          itemSummary = order.items[0].name + (order.items.length > 1 ? " +" + (order.items.length - 1) : "");
        }
        tdItems.textContent = itemSummary;

        var tdStatus = document.createElement("td");
        tdStatus.setAttribute("data-label", "Status");
        tdStatus.appendChild(app.makeEl("span", app.statusToneClass(order.status), order.status));

        var tdPayment = document.createElement("td");
        tdPayment.setAttribute("data-label", "Payment");
        tdPayment.appendChild(app.makeEl("span", app.statusToneClass(order.payment_status), order.payment_status));

        var tdTotal = app.makeEl("td", "mono nowrap align-right", app.formatRupees(order.total));
        tdTotal.setAttribute("data-label", "Total");

        var tdTime = app.makeEl("td", "small nowrap num", app.formatTime(order.created_at));
        tdTime.setAttribute("data-label", "Placed");

        var tdAction = document.createElement("td");
        tdAction.className = "align-right";
        tdAction.setAttribute("data-label", "Action");
        var detailsBtn = app.makeEl("button", "table-link", "Details");
        detailsBtn.type = "button";
        detailsBtn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          void openOrderDrawer(order.id);
        });
        tdAction.appendChild(detailsBtn);

        tr.addEventListener("click", function () {
          void openOrderDrawer(order.id);
        });

        tr.appendChild(tdId);
        tr.appendChild(tdItems);
        tr.appendChild(tdStatus);
        tr.appendChild(tdPayment);
        tr.appendChild(tdTotal);
        tr.appendChild(tdTime);
        tr.appendChild(tdAction);
        tbody.appendChild(tr);
      })(filtered[k]);
    }
  }

  function closeDrawer() {
    detailDrawer.classList.add("hidden");
  }

  function renderOrderDrawer(order) {
    var user = app.getUser();
    detailTitle.textContent = "Order " + app.shortId(order.id);
    detailBody.textContent = "";
    detailFooter.textContent = "";

    var statusRow = app.makeEl("div", "telemetry-strip");
    var c1 = app.makeEl("div", "telemetry-cell");
    c1.appendChild(app.makeEl("p", "telemetry-label", "Status"));
    c1.appendChild(app.makeEl("p", "telemetry-value", order.status));
    var c2 = app.makeEl("div", "telemetry-cell");
    c2.appendChild(app.makeEl("p", "telemetry-label", "Payment"));
    c2.appendChild(app.makeEl("p", "telemetry-value", order.payment_status));
    var c3 = app.makeEl("div", "telemetry-cell");
    c3.appendChild(app.makeEl("p", "telemetry-label", "Total"));
    c3.appendChild(app.makeEl("p", "telemetry-value mono", app.formatRupees(order.total)));
    statusRow.appendChild(c1);
    statusRow.appendChild(c2);
    statusRow.appendChild(c3);
    detailBody.appendChild(statusRow);

    if (order.payment_status === "PENDING" && order.status === "PLACED") {
      var payNote = app.makeEl(
        "div",
        "alert alert-warning section-gap",
        "Payment confirmation arrives via the signed webhook endpoint (POST /api/payments/webhook). Browser clients do not hold the webhook secret.",
      );
      detailBody.appendChild(payNote);
    }

    if (order.refund_required) {
      detailBody.appendChild(
        app.makeEl("div", "alert alert-warning section-gap", "This paid order was cancelled and is flagged for refund."),
      );
    }

    var itemsHeading = app.makeEl("h3", "section-gap", "Order items");
    detailBody.appendChild(itemsHeading);
    var tableWrapEl = app.makeEl("div", "table-wrap");
    var tbl = app.makeEl("table", "data-table");
    var thead = document.createElement("thead");
    var hr = document.createElement("tr");
    hr.appendChild(app.makeEl("th", "", "Item"));
    hr.appendChild(app.makeEl("th", "align-right", "Qty"));
    hr.appendChild(app.makeEl("th", "align-right", "Price"));
    thead.appendChild(hr);
    tbl.appendChild(thead);
    var tb = document.createElement("tbody");
    var items = Array.isArray(order.items) ? order.items : [];
    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      var row = document.createElement("tr");
      row.appendChild(app.makeEl("td", "", item.name));
      row.appendChild(app.makeEl("td", "mono align-right", String(item.qty)));
      row.appendChild(app.makeEl("td", "mono align-right", app.formatRupees(item.price * item.qty)));
      tb.appendChild(row);
    }
    tbl.appendChild(tb);
    tableWrapEl.appendChild(tbl);
    detailBody.appendChild(tableWrapEl);

    detailBody.appendChild(app.makeEl("h3", "section-gap", "Timeline"));
    var tl = app.makeEl("ol", "timeline");
    if (order.status === "CANCELLED") {
      var cLi = document.createElement("li");
      cLi.className = "step-current";
      cLi.appendChild(app.makeEl("span", "mono", "CANCELLED"));
      cLi.appendChild(app.makeEl("span", "small", app.formatTime(order.cancelled_at)));
      tl.appendChild(cLi);
    } else {
      var idx = TIMELINE_STEPS.indexOf(order.status);
      var tsMap = {
        PLACED: order.created_at,
        ACCEPTED: order.accepted_at,
        READY: order.ready_at,
        PICKED_UP: order.picked_up_at,
        DELIVERED: order.delivered_at,
      };
      for (var t = 0; t < TIMELINE_STEPS.length; t += 1) {
        var st = TIMELINE_STEPS[t];
        var li = document.createElement("li");
        if (t < idx) {
          li.className = "step-done";
        } else if (t === idx) {
          li.className = "step-current";
        }
        li.appendChild(app.makeEl("span", "mono", st));
        li.appendChild(app.makeEl("span", "small", tsMap[st] ? app.formatTime(tsMap[st]) : "Pending"));
        tl.appendChild(li);
      }
    }
    detailBody.appendChild(tl);

    var spec = app.makeEl("dl", "spec-list section-gap");
    var fields = [
      ["Order ID", order.id],
      ["Rider ID", order.rider_id || "No rider assigned yet"],
      ["Prep mins", String(order.prep_minutes) + " min"],
    ];
    for (var f = 0; f < fields.length; f += 1) {
      var sRow = app.makeEl("div", "spec-row");
      sRow.appendChild(app.makeEl("dt", "", fields[f][0]));
      sRow.appendChild(app.makeEl("dd", "mono", fields[f][1]));
      spec.appendChild(sRow);
    }
    detailBody.appendChild(spec);

    var actions = roleActionsForOrder(order, user);
    for (var a = 0; a < actions.length; a += 1) {
      (function (act) {
        var btn = app.makeEl("button", act.cls, act.label);
        btn.type = "button";
        btn.addEventListener("click", async function () {
          btn.disabled = true;
          try {
            var res = await app.apiFetch("/api/orders/" + encodeURIComponent(order.id) + "/status", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ status: act.status }),
            });
            var body = await app.readJsonSafe(res);
            if (res.status === 401) {
              app.clearSession();
              closeDrawer();
              showAuthScreen();
              return;
            }
            if (!res.ok) {
              var msg = body && body.error && body.error.message ? body.error.message : "Action failed.";
              app.toast(msg, "error");
              return;
            }
            app.toast("Order updated to " + act.status + ".", "success");
            renderOrderDrawer(body);
            await loadOrders();
          } catch (_err) {
            app.toast("Could not reach the server.", "error");
          } finally {
            btn.disabled = false;
          }
        });
        detailFooter.appendChild(btn);
      })(actions[a]);
    }

    var trackLink = app.makeEl("a", "btn btn-primary", "Open live tracking");
    trackLink.setAttribute("href", "/orders/" + encodeURIComponent(order.id));
    detailFooter.appendChild(trackLink);
  }

  async function openOrderDrawer(orderId) {
    detailTitle.textContent = "Order " + app.shortId(orderId);
    detailBody.textContent = "";
    detailBody.appendChild(app.makeEl("p", "muted", "Loading order details..."));
    detailFooter.textContent = "";
    detailDrawer.classList.remove("hidden");

    try {
      var res = await app.apiFetch("/api/orders/" + encodeURIComponent(orderId), { method: "GET" });
      if (res.status === 401) {
        app.clearSession();
        closeDrawer();
        showAuthScreen();
        return;
      }
      var data = await app.readJsonSafe(res);
      if (!res.ok || !data) {
        var msg = data && data.error && data.error.message ? data.error.message : "Could not load order.";
        detailBody.textContent = "";
        detailBody.appendChild(app.makeEl("div", "alert alert-error", msg));
        return;
      }
      renderOrderDrawer(data);
    } catch (_err) {
      detailBody.textContent = "";
      detailBody.appendChild(app.makeEl("div", "alert alert-error", "Unable to reach the server."));
    }
  }

  // Create order helpers
  function updateCreateTotal() {
    var rows = itemsContainer.querySelectorAll(".item-row");
    var totalPaise = 0;
    for (var i = 0; i < rows.length; i += 1) {
      var qty = Number(rows[i].querySelector(".item-qty").value);
      var rupees = Number(rows[i].querySelector(".item-price").value);
      if (Number.isFinite(qty) && qty > 0 && Number.isFinite(rupees) && rupees > 0) {
        totalPaise += Math.round(qty) * Math.round(rupees * 100);
      }
    }
    totalPreviewEl.textContent = app.formatRupees(totalPaise);
  }

  var itemRowCounter = 0;

  function addOrderItemRow(defaultName, defaultQty, defaultPriceRs) {
    itemRowCounter += 1;
    var rowId = String(itemRowCounter);
    var row = app.makeEl("div", "item-row");

    var fName = app.makeEl("div", "");
    var lName = app.makeEl("label", "", "Item name");
    lName.setAttribute("for", "order-item-name-" + rowId);
    var iName = document.createElement("input");
    iName.id = "order-item-name-" + rowId;
    iName.type = "text";
    iName.className = "item-name";
    iName.value = defaultName || "";
    iName.required = true;
    fName.appendChild(lName);
    fName.appendChild(iName);

    var fQty = app.makeEl("div", "");
    var lQty = app.makeEl("label", "", "Qty");
    lQty.setAttribute("for", "order-item-qty-" + rowId);
    var iQty = document.createElement("input");
    iQty.id = "order-item-qty-" + rowId;
    iQty.type = "number";
    iQty.min = "1";
    iQty.max = "100";
    iQty.step = "1";
    iQty.className = "item-qty";
    iQty.value = String(defaultQty || 1);
    iQty.required = true;
    fQty.appendChild(lQty);
    fQty.appendChild(iQty);

    var fPrice = app.makeEl("div", "");
    var lPrice = app.makeEl("label", "", "Unit Rs");
    lPrice.setAttribute("for", "order-item-price-" + rowId);
    var iPrice = document.createElement("input");
    iPrice.id = "order-item-price-" + rowId;
    iPrice.type = "number";
    iPrice.min = "1";
    iPrice.step = "0.01";
    iPrice.className = "item-price";
    iPrice.value = String(defaultPriceRs || 150);
    iPrice.required = true;
    fPrice.appendChild(lPrice);
    fPrice.appendChild(iPrice);

    var removeBtn = app.makeEl("button", "icon-btn");
    removeBtn.type = "button";
    removeBtn.setAttribute("aria-label", "Remove item");
    removeBtn.appendChild(app.icons.close("icon-sm"));
    removeBtn.addEventListener("click", function () {
      if (itemsContainer.querySelectorAll(".item-row").length > 1) {
        itemsContainer.removeChild(row);
        updateCreateTotal();
      }
    });

    iQty.addEventListener("input", updateCreateTotal);
    iPrice.addEventListener("input", updateCreateTotal);

    row.appendChild(fName);
    row.appendChild(fQty);
    row.appendChild(fPrice);
    row.appendChild(removeBtn);
    itemsContainer.appendChild(row);
    updateCreateTotal();
  }

  async function loadRestaurants() {
    restSelect.textContent = "";
    try {
      var res = await app.apiFetch("/api/restaurants", { method: "GET" });
      if (!res.ok) {
        var opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "Unable to load restaurants";
        restSelect.appendChild(opt);
        return;
      }
      var data = await app.readJsonSafe(res);
      restaurants = data && Array.isArray(data.restaurants) ? data.restaurants : [];
      if (restaurants.length === 0) {
        var emptyOpt = document.createElement("option");
        emptyOpt.value = "";
        emptyOpt.textContent = "No restaurants seeded yet";
        restSelect.appendChild(emptyOpt);
        return;
      }
      for (var i = 0; i < restaurants.length; i += 1) {
        var r = restaurants[i];
        var optEl = document.createElement("option");
        optEl.value = r.id;
        optEl.textContent = r.name + (r.lat !== null && r.lng !== null ? " (" + r.lat.toFixed(4) + ", " + r.lng.toFixed(4) + ")" : "");
        restSelect.appendChild(optEl);
      }
    } catch (_err) {
      var errOpt = document.createElement("option");
      errOpt.value = "";
      errOpt.textContent = "Could not reach server";
      restSelect.appendChild(errOpt);
    }
  }

  function openCreateModal() {
    createErrorEl.classList.add("hidden");
    draftIdempotencyKey = app.generateUuid();
    itemsContainer.textContent = "";
    addOrderItemRow("Masala Dosa", 1, 150);
    createModal.classList.remove("hidden");
    void loadRestaurants();
  }

  function closeCreateModal() {
    createModal.classList.add("hidden");
  }

  // Rider offers panel
  async function loadRiderOffers() {
    var user = app.getUser();
    if (!user || user.role !== "rider") {
      return;
    }
    try {
      var res = await app.apiFetch("/api/riders/" + encodeURIComponent(user.id) + "/offers", { method: "GET" });
      if (res.status === 401) {
        app.clearSession();
        showAuthScreen();
        return;
      }
      var data = await app.readJsonSafe(res);
      var offers = data && Array.isArray(data.offers) ? data.offers : [];
      riderOffersBody.textContent = "";
      if (offers.length === 0) {
        riderOffersEmpty.classList.remove("hidden");
        return;
      }
      riderOffersEmpty.classList.add("hidden");
      for (var i = 0; i < offers.length; i += 1) {
        (function (offer) {
          var tr = document.createElement("tr");
          tr.appendChild(app.makeEl("td", "mono", app.shortId(offer.offer_id)));
          tr.appendChild(app.makeEl("td", "mono", app.shortId(offer.order_id)));
          var tdBtn = document.createElement("td");
          tdBtn.className = "align-right";
          var acceptBtn = app.makeEl("button", "btn btn-primary", "Accept offer");
          acceptBtn.type = "button";
          acceptBtn.addEventListener("click", async function () {
            acceptBtn.disabled = true;
            try {
              var accRes = await app.apiFetch(
                "/api/riders/" + encodeURIComponent(user.id) + "/offers/" + encodeURIComponent(offer.offer_id) + "/accept",
                { method: "POST" },
              );
              var accBody = await app.readJsonSafe(accRes);
              if (!accRes.ok) {
                var msg = accBody && accBody.error && accBody.error.message ? accBody.error.message : "Could not accept offer.";
                app.toast(msg, "error");
                return;
              }
              app.toast("Offer accepted. Order assigned to you.", "success");
              await loadRiderOffers();
              await loadOrders();
            } catch (_err) {
              app.toast("Network error while accepting offer.", "error");
            } finally {
              acceptBtn.disabled = false;
            }
          });
          tdBtn.appendChild(acceptBtn);
          tr.appendChild(tdBtn);
          riderOffersBody.appendChild(tr);
        })(offers[i]);
      }
    } catch (_err) {
      // Non-fatal background refresh error.
    }
  }

  async function loadOrders() {
    var token = app.getToken();
    if (!token) {
      showAuthScreen();
      return;
    }

    refreshBtn.disabled = true;
    refreshIcon.classList.add("is-spinning");
    alertBox.classList.add("hidden");
    emptyState.classList.add("hidden");
    tableWrap.classList.add("hidden");
    skeletonEl.classList.remove("hidden");

    try {
      var res = await app.apiFetch("/api/orders", { method: "GET" });
      if (res.status === 401) {
        app.clearSession();
        app.toast("Session expired. Please sign in again.", "warning");
        showAuthScreen();
        return;
      }
      if (!res.ok) {
        var errBody = await app.readJsonSafe(res);
        var msg = errBody && errBody.error && errBody.error.message ? errBody.error.message : "Could not load orders.";
        alertText.textContent = msg;
        alertBox.classList.remove("hidden");
        return;
      }
      var data = await app.readJsonSafe(res);
      allOrders = data && Array.isArray(data.orders) ? data.orders : [];
      updateKpis(allOrders);
      renderFilterTabs(allOrders);
      renderOrdersTable();
      liveEl.textContent = "Loaded " + allOrders.length + " orders.";
    } catch (_err) {
      alertText.textContent = "Could not reach the server. Try again.";
      alertBox.classList.remove("hidden");
      app.toast("Failed to refresh orders.", "error");
    } finally {
      skeletonEl.classList.add("hidden");
      refreshBtn.disabled = false;
      refreshIcon.classList.remove("is-spinning");
    }
  }

  function showDashboard() {
    var user = app.getUser();
    authView.classList.add("hidden");
    dashboardView.classList.remove("hidden");

    if (user && user.role) {
      headingContext.textContent = "Signed in as " + user.role + (user.email ? " (" + user.email + ")" : "") + ".";
    }
    if (user && user.role === "customer") {
      newOrderBtn.classList.remove("hidden");
    } else {
      newOrderBtn.classList.add("hidden");
    }
    if (user && user.role === "rider") {
      riderPanel.classList.remove("hidden");
      void loadRiderOffers();
      if (!riderPollTimer) {
        riderPollTimer = window.setInterval(loadRiderOffers, 5000);
      }
    } else {
      riderPanel.classList.add("hidden");
      if (riderPollTimer) {
        window.clearInterval(riderPollTimer);
        riderPollTimer = null;
      }
    }

    void loadOrders();
  }

  // Event bindings
  refreshBtn.addEventListener("click", loadOrders);
  retryBtn.addEventListener("click", loadOrders);
  newOrderBtn.addEventListener("click", openCreateModal);
  emptyCta.addEventListener("click", openCreateModal);
  createClose.addEventListener("click", closeCreateModal);
  createCancel.addEventListener("click", closeCreateModal);
  detailClose.addEventListener("click", closeDrawer);
  addItemBtn.addEventListener("click", function () {
    addOrderItemRow("", 1, 100);
  });

  searchInput.addEventListener("input", function () {
    searchQuery = searchInput.value.trim();
    renderOrdersTable();
  });

  createModal.addEventListener("click", function (ev) {
    if (ev.target === createModal) {
      closeCreateModal();
    }
  });
  detailDrawer.addEventListener("click", function (ev) {
    if (ev.target === detailDrawer) {
      closeDrawer();
    }
  });
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") {
      closeCreateModal();
      closeDrawer();
    }
  });

  createForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    createErrorEl.classList.add("hidden");

    var restaurantId = restSelect.value;
    if (!restaurantId) {
      createErrorEl.textContent = "Select a restaurant before placing an order.";
      createErrorEl.classList.remove("hidden");
      return;
    }

    var rows = itemsContainer.querySelectorAll(".item-row");
    var items = [];
    for (var i = 0; i < rows.length; i += 1) {
      var name = rows[i].querySelector(".item-name").value.trim();
      var qty = Math.round(Number(rows[i].querySelector(".item-qty").value));
      var rupees = Number(rows[i].querySelector(".item-price").value);
      var pricePaise = Math.round(rupees * 100);
      if (!name || !Number.isFinite(qty) || qty < 1 || !Number.isFinite(pricePaise) || pricePaise < 1) {
        createErrorEl.textContent = "Each item needs a name, positive integer quantity, and positive price.";
        createErrorEl.classList.remove("hidden");
        return;
      }
      items.push({ name: name, qty: qty, price: pricePaise });
    }

    var payload = {
      restaurant_id: restaurantId,
      items: items,
    };
    var dLat = dropLatInput.value.trim();
    var dLng = dropLngInput.value.trim();
    if (dLat !== "" || dLng !== "") {
      var latNum = Number(dLat);
      var lngNum = Number(dLng);
      if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) {
        createErrorEl.textContent = "Enter both drop latitude and longitude, or leave both blank.";
        createErrorEl.classList.remove("hidden");
        return;
      }
      payload.drop = { lat: latNum, lng: lngNum };
    }
    var prepVal = prepMinutesInput.value.trim();
    if (prepVal !== "") {
      var prepNum = Math.round(Number(prepVal));
      if (Number.isFinite(prepNum) && prepNum >= 0 && prepNum <= 180) {
        payload.prep_minutes = prepNum;
      }
    }

    createSubmitBtn.disabled = true;
    createSubmitBtn.textContent = "Placing order...";

    try {
      var res = await app.apiFetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": draftIdempotencyKey || app.generateUuid(),
        },
        body: JSON.stringify(payload),
      });
      var data = await app.readJsonSafe(res);
      if (res.status === 401) {
        app.clearSession();
        closeCreateModal();
        showAuthScreen();
        return;
      }
      if (!res.ok || !data) {
        var msg = data && data.error && data.error.message ? data.error.message : "Could not place order.";
        createErrorEl.textContent = msg;
        createErrorEl.classList.remove("hidden");
        return;
      }
      var replayed = res.headers.get("Idempotent-Replay") === "true";
      app.toast(replayed ? "Returned existing order (idempotent replay)." : "Order placed successfully.", "success");
      closeCreateModal();
      await loadOrders();
      await openOrderDrawer(data.id);
    } catch (_err) {
      createErrorEl.textContent = "Unable to reach the server. Try again to safely retry with the same key.";
      createErrorEl.classList.remove("hidden");
    } finally {
      createSubmitBtn.disabled = false;
      createSubmitBtn.textContent = "Place order";
    }
  });

  riderOffersRefresh.addEventListener("click", loadRiderOffers);

  riderPingForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    var user = app.getUser();
    if (!user || user.role !== "rider") {
      return;
    }
    var lat = Number(riderLatInput.value);
    var lng = Number(riderLngInput.value);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      app.toast("Enter valid latitude and longitude.", "error");
      return;
    }
    try {
      var res = await app.apiFetch("/api/riders/" + encodeURIComponent(user.id) + "/location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: lat, lng: lng }),
      });
      if (res.status === 204) {
        app.toast("Location updated in Redis GEO.", "success");
      } else {
        var err = await app.readJsonSafe(res);
        app.toast(err && err.error && err.error.message ? err.error.message : "Location update failed.", "error");
      }
    } catch (_err) {
      app.toast("Network error updating location.", "error");
    }
  });

  window.addEventListener("beforeunload", function () {
    if (riderPollTimer) {
      window.clearInterval(riderPollTimer);
    }
  });

  if (app.getToken()) {
    showDashboard();
  } else {
    showAuthScreen();
  }
})();
