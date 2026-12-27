import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dispatchOrder } from "../src/modules/dispatch/dispatch.service.js";
import { ensureAdminSeeded } from "../src/modules/auth/auth.service.js";
import {
  assertRiderLoadInvariant,
  buildTestSignature,
  createTestContext,
  must,
  resetDatabaseAndRedis,
  type TestContext,
} from "./helpers.js";

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext({
    rateLimits: {
      apiLimit: 100,
      apiWindowSeconds: 60,
      loginLimit: 2,
      loginWindowSeconds: 60,
    },
  });
});

beforeEach(async () => {
  await resetDatabaseAndRedis(ctx.pool, ctx.redis);
});

afterAll(async () => {
  await ctx.cleanup();
});

describe("OpenAPI, web pages, rate limiting, and batching", () => {
  it("serves OpenAPI spec matching real routes and web pages free of UI bans", async () => {
    const specRes = await request(ctx.app).get("/docs/openapi.json");
    expect(specRes.status).toBe(200);
    expect(specRes.body.paths["/api/orders"]).toBeDefined();
    expect(specRes.body.paths["/api/payments/webhook"]).toBeDefined();
    expect(specRes.body.paths["/api/eval/actors"]).toBeDefined();
    expect(specRes.body.paths["/api/support/ask"]).toBeDefined();
    expect(specRes.body.paths["/api/admin/delays"]).toBeDefined();
    expect(specRes.body.paths["/api/admin/overview"]).toBeDefined();
    expect(specRes.body.paths["/api/admin/users"]).toBeDefined();
    expect(specRes.body.paths["/api/auth/me"]).toBeDefined();
    expect(specRes.body.paths["/api/restaurants"]).toBeDefined();

    const titles = new Set<string>();
    const pages = [
      "/",
      "/signin",
      "/orders",
      "/orders/00000000-0000-0000-0000-000000000001",
      "/ops",
      "/privacy",
      "/terms",
      "/docs",
    ];
    for (const page of pages) {
      const res = await request(ctx.app).get(page);
      expect(res.status).toBe(200);
      expect(res.text).not.toContain("\u2014"); // no em dashes
      expect(res.text).not.toContain("linear-gradient");
      expect(res.text).not.toContain("localStorage");
      expect(res.text.toLowerCase()).not.toContain("placeholder");
      expect(res.text).toContain('href="/favicon.svg"');
      expect(res.text).toContain('href="/privacy"');
      expect(res.text).toContain('href="/terms"');
      const titleMatch = res.text.match(/<title>([^<]+)<\/title>/);
      expect(titleMatch?.[1]).toBeTruthy();
      if (titleMatch?.[1]) {
        titles.add(titleMatch[1]);
      }
    }
    expect(titles.size).toBe(pages.length);

    for (const asset of [
      "/styles.css",
      "/theme.js",
      "/app.js",
      "/auth.js",
      "/signin.js",
      "/orders.js",
      "/track.js",
      "/ops.js",
      "/favicon.svg",
    ]) {
      const assetRes = await request(ctx.app).get(asset);
      expect(assetRes.status).toBe(200);
    }

    const html404 = await request(ctx.app)
      .get("/does-not-exist")
      .set("Accept", "text/html");
    expect(html404.status).toBe(404);
    expect(html404.text).toContain("Page not found");
    expect(html404.text).toContain('href="/privacy"');

    const api404 = await request(ctx.app)
      .get("/api/does-not-exist")
      .set("Accept", "text/html");
    expect(api404.status).toBe(404);
    expect(api404.body.error.code).toBe("NOT_FOUND");
  });

  it("enforces admin role on GET /api/admin/overview and returns real active orders and online riders", async () => {
    const actors = (
      await request(ctx.app).post("/api/eval/actors").send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2,
      })
    ).body as {
      riders: Array<{ id: string; token: string; capacity: number }>;
      restaurants: Array<{ id: string; token: string }>;
      customers: Array<{ id: string; token: string }>;
    };
    const customer = must(actors.customers[0], "customer");
    const restaurant = must(actors.restaurants[0], "restaurant");
    const rider = must(actors.riders[0], "rider");

    const forbidden = await request(ctx.app)
      .get("/api/admin/overview")
      .set("Authorization", `Bearer ${customer.token}`);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe("FORBIDDEN");

    const created = await request(ctx.app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${customer.token}`)
      .set("Idempotency-Key", "ops-overview-1")
      .send({
        restaurant_id: restaurant.id,
        items: [{ name: "Idli", qty: 2, price: 8000 }],
      });
    const orderId = created.body.id as string;

    await ensureAdminSeeded(ctx.pool, "ops-admin@example.com", "AdminTestPass123!");
    const adminLogin = await request(ctx.app).post("/api/auth/login").send({
      email: "ops-admin@example.com",
      password: "AdminTestPass123!",
    });
    const adminToken = adminLogin.body.token as string;

    const overviewRes = await request(ctx.app)
      .get("/api/admin/overview")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(overviewRes.status).toBe(200);
    expect(typeof overviewRes.body.server_time).toBe("string");
    expect(overviewRes.body.active_orders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          order_id: orderId,
          status: "PLACED",
          delay_reason: "NOT_DELAYED",
        }),
      ]),
    );
    expect(overviewRes.body.online_riders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: rider.id }),
      ]),
    );
  });

  it("rate limits login per actor with 429 shared error format", async () => {
    const payload = { email: "user@example.com", password: "wrongpassword" };
    const r1 = await request(ctx.app).post("/api/auth/login").send(payload);
    const r2 = await request(ctx.app).post("/api/auth/login").send(payload);
    const r3 = await request(ctx.app).post("/api/auth/login").send(payload);
    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(429);
    expect(r3.body.error.code).toBe("RATE_LIMITED");
  });

  it("serves GET /api/auth/me and GET /api/restaurants with auth and safe fields", async () => {
    const meUnauth = await request(ctx.app).get("/api/auth/me");
    expect(meUnauth.status).toBe(401);
    const restUnauth = await request(ctx.app).get("/api/restaurants");
    expect(restUnauth.status).toBe(401);

    const actors = (
      await request(ctx.app).post("/api/eval/actors").send({
        riders: 0,
        restaurants: 2,
        customers: 1,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2,
      })
    ).body as {
      restaurants: Array<{ id: string; token: string }>;
      customers: Array<{ id: string; token: string }>;
    };
    const customer = must(actors.customers[0], "customer");
    const restaurant = must(actors.restaurants[0], "restaurant");

    const meRes = await request(ctx.app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${customer.token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user).toEqual(
      expect.objectContaining({
        id: customer.id,
        role: "customer",
      }),
    );
    expect(meRes.body.user.password_hash).toBeUndefined();

    const restRes = await request(ctx.app)
      .get("/api/restaurants")
      .set("Authorization", `Bearer ${customer.token}`);
    expect(restRes.status).toBe(200);
    expect(Array.isArray(restRes.body.restaurants)).toBe(true);
    expect(restRes.body.restaurants.length).toBe(2);
    expect(restRes.body.restaurants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: restaurant.id,
          name: expect.any(String),
          lat: expect.any(Number),
          lng: expect.any(Number),
        }),
      ]),
    );
    for (const r of restRes.body.restaurants as Array<Record<string, unknown>>) {
      expect(r.email).toBeUndefined();
      expect(r.password_hash).toBeUndefined();
    }
  });

  it("charges only one rate-limit token per /api/orders request", async () => {
    const tightCtx = await createTestContext({
      rateLimits: {
        apiLimit: 2,
        apiWindowSeconds: 60,
        loginLimit: 5,
        loginWindowSeconds: 60,
      },
    });
    try {
      const actors = (
        await request(tightCtx.app).post("/api/eval/actors").send({
          riders: 0,
          restaurants: 0,
          customers: 1,
          near: { lat: 12.9716, lng: 77.5946 },
          rider_capacity: 2,
        })
      ).body as { customers: Array<{ id: string; token: string }> };
      const customer = must(actors.customers[0], "customer");

      const first = await request(tightCtx.app)
        .get("/api/orders")
        .set("Authorization", `Bearer ${customer.token}`);
      const second = await request(tightCtx.app)
        .get("/api/orders")
        .set("Authorization", `Bearer ${customer.token}`);
      const third = await request(tightCtx.app)
        .get("/api/orders")
        .set("Authorization", `Bearer ${customer.token}`);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(third.status).toBe(429);
      expect(third.body.error.code).toBe("RATE_LIMITED");
    } finally {
      await tightCtx.cleanup();
    }
  });

  it("prefers a rider already collecting from the same restaurant (B2 batching)", async () => {
    const actors = (
      await request(ctx.app).post("/api/eval/actors").send({
        riders: 2,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2,
      })
    ).body as {
      riders: Array<{ id: string; token: string; capacity: number }>;
      restaurants: Array<{ id: string; token: string }>;
      customers: Array<{ id: string; token: string }>;
    };

    const rest = must(actors.restaurants[0], "restaurant");
    const cust = must(actors.customers[0], "customer");
    const closerRider = must(actors.riders[0], "closer rider");
    const batchedRider = must(actors.riders[1], "batched rider");

    // Position closerRider slightly closer to restaurant than batchedRider.
    const restRow = await ctx.pool.query<{ lat: number; lng: number }>(
      "SELECT lat, lng FROM users WHERE id = $1",
      [rest.id],
    );
    const restCoords = must(restRow.rows[0], "restaurant row");
    const restLat = restCoords.lat;
    const restLng = restCoords.lng;

    await request(ctx.app)
      .post(`/api/riders/${closerRider.id}/location`)
      .set("Authorization", `Bearer ${closerRider.token}`)
      .send({ lat: restLat + 0.0005, lng: restLng });
    await request(ctx.app)
      .post(`/api/riders/${batchedRider.id}/location`)
      .set("Authorization", `Bearer ${batchedRider.token}`)
      .send({ lat: restLat + 0.003, lng: restLng });

    const makeReady = async (key: string): Promise<string> => {
      const c = await request(ctx.app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${cust.token}`)
        .set("Idempotency-Key", key)
        .send({
          restaurant_id: rest.id,
          items: [{ name: "Thali", qty: 1, price: 25000 }],
        });
      const orderId = c.body.id as string;
      const raw = JSON.stringify({
        id: `evt_${key}`,
        type: "payment.succeeded",
        data: { order_id: orderId, amount: 25000 },
      });
      await request(ctx.app)
        .post("/api/payments/webhook")
        .set("Content-Type", "application/json")
        .set("X-Signature", buildTestSignature(raw))
        .send(raw);
      await request(ctx.app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${rest.token}`)
        .send({ status: "ACCEPTED" });
      await request(ctx.app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${rest.token}`)
        .send({ status: "READY" });
      return orderId;
    };

    const order1 = await makeReady("batch-1");
    // Assign order1 to batchedRider.
    await ctx.pool.query("UPDATE orders SET rider_id = $2 WHERE id = $1", [order1, batchedRider.id]);
    await ctx.pool.query("UPDATE riders SET load = 1 WHERE user_id = $1", [batchedRider.id]);

    const order2 = await makeReady("batch-2");
    const result = await dispatchOrder(
      ctx.pool,
      ctx.redis,
      order2,
      { radiusMeters: 5000, offerTtlSeconds: 30 },
      {
        scheduleDispatch: async () => undefined,
        scheduleExpire: async () => undefined,
      },
    );

    expect(result.outcome).toBe("offered");
    if (result.outcome === "offered") {
      expect(result.riderId).toBe(batchedRider.id);
    }
    await assertRiderLoadInvariant(ctx.pool);
  });
});
