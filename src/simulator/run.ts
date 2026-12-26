import crypto from "node:crypto";
import "dotenv/config";

interface SimActor {
  id: string;
  token: string;
}

interface SimRider extends SimActor {
  capacity: number;
  lat: number;
  lng: number;
  activeLoad: number;
  maxLoad: number;
}

interface EvalActorsResponse {
  riders: Array<{ id: string; token: string; capacity: number }>;
  restaurants: SimActor[];
  customers: SimActor[];
}

function getArg(name: string, fallback: number): number {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  if (!match) {
    return fallback;
  }
  const value = Number(match.slice(prefix.length));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx] ?? 0;
}

async function apiJson<T>(
  baseUrl: string,
  path: string,
  options: RequestInit = {},
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${path}`, options);
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, data };
}

function signWebhook(secret: string, rawBody: string): string {
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  return `t=${ts},v1=${sig}`;
}

async function main(): Promise<void> {
  const baseUrl = (process.env.SIMULATOR_BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
  const webhookSecret = process.env.PAYMENT_WEBHOOK_SECRET;
  if (!webhookSecret) {
    throw new Error("PAYMENT_WEBHOOK_SECRET must be set in environment to run simulator");
  }

  const ridersCount = getArg("riders", 100);
  const ordersCount = getArg("orders", 200);
  const windowSeconds = getArg("window", 0);
  const capacity = getArg("capacity", 2);
  const ignoreRate = Number(
    process.argv.find((a) => a.startsWith("--ignore-rate="))?.slice("--ignore-rate=".length) ??
      "0.15",
  );
  const near = { lat: 12.9716, lng: 77.5946 };

  console.log(
    `Starting simulator against ${baseUrl}: ${ridersCount} riders, ${ordersCount} orders, capacity ${capacity}, ignoreRate ${ignoreRate}`,
  );

  const actorsRes = await apiJson<EvalActorsResponse>(baseUrl, "/api/eval/actors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      riders: ridersCount,
      restaurants: 10,
      customers: 50,
      near,
      rider_capacity: capacity,
    }),
  });

  if (actorsRes.status !== 200) {
    throw new Error(`POST /api/eval/actors failed with status ${actorsRes.status}`);
  }

  const riders: SimRider[] = actorsRes.data.riders.map((r) => ({
    ...r,
    lat: near.lat + (Math.random() * 2 - 1) * 0.004,
    lng: near.lng + (Math.random() * 2 - 1) * 0.004,
    activeLoad: 0,
    maxLoad: 0,
  }));
  const restaurants = actorsRes.data.restaurants;
  const customers = actorsRes.data.customers;

  const orderAssignedTo = new Map<string, string>();
  const readyAtMs = new Map<string, number>();
  const timeToOfferMs: number[] = [];
  const seenOffers = new Set<string>();
  const ignoredOffers = new Set<string>();
  let doubleAssignments = 0;
  let capacityBreaches = 0;
  let failedOrders = 0;
  let deliveredCount = 0;
  let running = true;

  // Background loop: each rider pings every 5 seconds with small movement.
  const pingInterval = setInterval(() => {
    if (!running) {
      return;
    }
    void Promise.all(
      riders.map(async (rider) => {
        rider.lat += (Math.random() * 2 - 1) * 0.0005;
        rider.lng += (Math.random() * 2 - 1) * 0.0005;
        await fetch(`${baseUrl}/api/riders/${rider.id}/location`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${rider.token}`,
          },
          body: JSON.stringify({ lat: rider.lat, lng: rider.lng }),
        }).catch(() => undefined);
      }),
    );
  }, 5000);

  // Background loop: riders poll offers, ignore some, accept others, pick up and deliver.
  const offerLoop = (async () => {
    while (running && deliveredCount + failedOrders < ordersCount) {
      await Promise.all(
        riders.map(async (rider) => {
          const offersRes = await apiJson<{
            offers: Array<{ offer_id: string; order_id: string }>;
          }>(baseUrl, `/api/riders/${rider.id}/offers`, {
            headers: { Authorization: `Bearer ${rider.token}` },
          }).catch(() => ({ status: 0, data: { offers: [] } }));

          if (offersRes.status !== 200) {
            return;
          }

          for (const offer of offersRes.data.offers) {
            if (!seenOffers.has(offer.offer_id)) {
              seenOffers.add(offer.offer_id);
              const rAt = readyAtMs.get(offer.order_id);
              if (rAt) {
                timeToOfferMs.push(Date.now() - rAt);
              }
              if (Math.random() < ignoreRate) {
                ignoredOffers.add(offer.offer_id);
                continue;
              }
            }
            if (ignoredOffers.has(offer.offer_id)) {
              continue;
            }

            const acceptRes = await apiJson<{ status?: string }>(
              baseUrl,
              `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
              {
                method: "POST",
                headers: { Authorization: `Bearer ${rider.token}` },
              },
            ).catch(() => ({ status: 0, data: {} }));

            if (acceptRes.status !== 200) {
              continue;
            }

            const prev = orderAssignedTo.get(offer.order_id);
            if (prev && prev !== rider.id) {
              doubleAssignments += 1;
            } else {
              orderAssignedTo.set(offer.order_id, rider.id);
            }

            rider.activeLoad += 1;
            if (rider.activeLoad > rider.maxLoad) {
              rider.maxLoad = rider.activeLoad;
            }
            if (rider.activeLoad > rider.capacity) {
              capacityBreaches += 1;
            }

            await apiJson(baseUrl, `/api/orders/${offer.order_id}/status`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${rider.token}`,
              },
              body: JSON.stringify({ status: "PICKED_UP" }),
            }).catch(() => undefined);

            const delivRes = await apiJson(baseUrl, `/api/orders/${offer.order_id}/status`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${rider.token}`,
              },
              body: JSON.stringify({ status: "DELIVERED" }),
            }).catch(() => ({ status: 0, data: {} }));

            if (delivRes.status === 200) {
              rider.activeLoad = Math.max(0, rider.activeLoad - 1);
              deliveredCount += 1;
            }
          }
        }),
      );
      await sleep(750);
    }
  })();

  const pacingMs =
    windowSeconds > 0 ? Math.max(10, Math.floor((windowSeconds * 1000) / ordersCount)) : 100;

  for (let i = 0; i < ordersCount; i += 1) {
    const customer = customers[i % customers.length];
    const restaurant = restaurants[i % restaurants.length];
    if (!customer || !restaurant) {
      failedOrders += 1;
      continue;
    }

    const totalPrice = 25000 + (i % 5) * 5000;
    const createRes = await apiJson<{ id: string; total: number }>(baseUrl, "/api/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${customer.token}`,
        "Idempotency-Key": `sim-${Date.now()}-${i}-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        restaurant_id: restaurant.id,
        items: [{ name: "Meal", qty: 1, price: totalPrice }],
        drop: {
          lat: near.lat + (Math.random() * 2 - 1) * 0.008,
          lng: near.lng + (Math.random() * 2 - 1) * 0.008,
        },
      }),
    }).catch(() => ({ status: 0, data: { id: "", total: 0 } }));

    if (createRes.status !== 201 || !createRes.data.id) {
      failedOrders += 1;
      continue;
    }

    const webhookBody = JSON.stringify({
      id: `sim_evt_${createRes.data.id}`,
      type: "payment.succeeded",
      data: {
        order_id: createRes.data.id,
        amount: createRes.data.total,
      },
    });
    const payRes = await apiJson(baseUrl, "/api/payments/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Signature": signWebhook(webhookSecret, webhookBody),
      },
      body: webhookBody,
    }).catch(() => ({ status: 0, data: {} }));

    if (payRes.status !== 200) {
      failedOrders += 1;
      continue;
    }

    const acceptRes = await apiJson(baseUrl, `/api/orders/${createRes.data.id}/status`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${restaurant.token}`,
      },
      body: JSON.stringify({ status: "ACCEPTED" }),
    }).catch(() => ({ status: 0, data: {} }));

    if (acceptRes.status !== 200) {
      failedOrders += 1;
      continue;
    }

    const readyRes = await apiJson(baseUrl, `/api/orders/${createRes.data.id}/status`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${restaurant.token}`,
      },
      body: JSON.stringify({ status: "READY" }),
    }).catch(() => ({ status: 0, data: {} }));

    if (readyRes.status !== 200) {
      failedOrders += 1;
      continue;
    }

    readyAtMs.set(createRes.data.id, Date.now());
    await sleep(pacingMs);
  }

  // Wait up to 3 minutes for all deliveries to finish.
  const deadline = Date.now() + 180_000;
  while (deliveredCount + failedOrders < ordersCount && Date.now() < deadline) {
    await sleep(1000);
  }

  running = false;
  clearInterval(pingInterval);
  await offerLoop;

  const p95OfferMs = Math.round(percentile(timeToOfferMs, 95));
  const summary = {
    orders_requested: ordersCount,
    orders_delivered: deliveredCount,
    orders_failed: failedOrders,
    double_assignments: doubleAssignments,
    capacity_breaches: capacityBreaches,
    p95_time_to_offer_ms: p95OfferMs,
  };

  console.log(JSON.stringify(summary, null, 2));

  if (doubleAssignments > 0 || capacityBreaches > 0 || failedOrders > 0 || deliveredCount < ordersCount) {
    process.exit(1);
  }
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "Simulator failed";
  console.error(message);
  process.exit(1);
});
