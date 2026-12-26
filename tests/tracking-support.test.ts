import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { classifyDelayReason } from "../src/modules/support/delayReason.js";
import { computeEta } from "../src/shared/geo.js";
import { signToken } from "../src/shared/jwt.js";
import {
  createTestContext,
  must,
  resetDatabaseAndRedis,
  TEST_JWT_SECRET,
  type TestContext,
} from "./helpers.js";

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});

beforeEach(async () => {
  await resetDatabaseAndRedis(ctx.pool, ctx.redis);
});

afterAll(async () => {
  await ctx.cleanup();
});

describe("Tracking SSE, ETA, Support AI, and Admin delays", () => {
  it("computes ETA formulas for without-rider, with-rider, and after-pickup", () => {
    const rest = { lat: 12.97, lng: 77.59 };
    const drop = { lat: 12.99, lng: 77.61 };
    const rider = { lat: 12.975, lng: 77.595 };
    const now = new Date();

    const withoutRider = computeEta({
      status: "PLACED",
      prepMinutes: 10,
      acceptedAt: null,
      createdAt: now,
      restaurantCoords: rest,
      dropCoords: drop,
      riderCoords: null,
      now,
    });
    expect(withoutRider.basis).toBe("estimate_without_rider");
    expect(withoutRider.minutes).toBeGreaterThan(10);

    const withRider = computeEta({
      status: "READY",
      prepMinutes: 0,
      acceptedAt: now,
      createdAt: now,
      restaurantCoords: rest,
      dropCoords: drop,
      riderCoords: rider,
      now,
    });
    expect(withRider.basis).toBe("with_rider");

    const afterPickup = computeEta({
      status: "PICKED_UP",
      prepMinutes: 0,
      acceptedAt: now,
      createdAt: now,
      restaurantCoords: rest,
      dropCoords: drop,
      riderCoords: rider,
      now,
    });
    expect(afterPickup.basis).toBe("after_pickup");
  });

  it("streams SSE snapshot and blocks unauthorized user with 403", async () => {
    const actors = (
      await request(ctx.app).post("/api/eval/actors").send({
        riders: 1,
        restaurants: 1,
        customers: 2,
        near: { lat: 12.97, lng: 77.59 },
        rider_capacity: 2,
      })
    ).body as {
      restaurants: Array<{ id: string; token: string }>;
      customers: Array<{ id: string; token: string }>;
    };

    const owner = must(actors.customers[0], "owner");
    const intruder = must(actors.customers[1], "intruder");
    const restaurant = must(actors.restaurants[0], "restaurant");
    const created = await request(ctx.app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${owner.token}`)
      .set("Idempotency-Key", "sse-1")
      .send({
        restaurant_id: restaurant.id,
        items: [{ name: "Curry", qty: 1, price: 22000 }],
      });
    const orderId = created.body.id as string;

    const forbidden = await request(ctx.app)
      .get(`/api/orders/${orderId}/track`)
      .set("Authorization", `Bearer ${intruder.token}`);
    expect(forbidden.status).toBe(403);

    const server = http.createServer(ctx.app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const received = await new Promise<string>((resolve, reject) => {
        const req = http.get(
          `http://127.0.0.1:${port}/api/orders/${orderId}/track?access_token=${encodeURIComponent(owner.token)}`,
          (res) => {
            expect(res.statusCode).toBe(200);
            expect(res.headers["content-type"]).toContain("text/event-stream");
            let buf = "";
            res.on("data", (chunk: Buffer) => {
              buf += chunk.toString("utf8");
              if (buf.includes("event: snapshot") && buf.includes("\n\n")) {
                req.destroy();
                resolve(buf);
              }
            });
          },
        );
        req.on("error", reject);
      });
      expect(received).toContain("event: snapshot");
      expect(received).toContain(orderId);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("falls back to template when mocked LLM invents a conflicting status, and covers delay reasons", async () => {
    const hallucinatingFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "Your order has been DELIVERED!" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const llmCtx = await createTestContext({
      llmConfig: {
        baseUrl: "https://example.invalid/v1",
        apiKey: "dummy_test_key",
        model: "test-model",
      },
      fetchFn: hallucinatingFetch,
    });

    try {
      const actors = (
        await request(llmCtx.app).post("/api/eval/actors").send({
          riders: 1,
          restaurants: 1,
          customers: 1,
          near: { lat: 12.97, lng: 77.59 },
          rider_capacity: 2,
        })
      ).body as {
        restaurants: Array<{ id: string; token: string }>;
        customers: Array<{ id: string; token: string }>;
      };

      const cust = must(actors.customers[0], "customer");
      const restaurant = must(actors.restaurants[0], "restaurant");
      const created = await request(llmCtx.app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${cust.token}`)
        .set("Idempotency-Key", "sup-1")
        .send({
          restaurant_id: restaurant.id,
          items: [{ name: "Roll", qty: 1, price: 18000 }],
        });
      const orderId = created.body.id as string;

      // Backdate order so PAYMENT_PENDING delay reason fires.
      await llmCtx.pool.query(
        "UPDATE orders SET created_at = clock_timestamp() - interval '10 minutes' WHERE id = $1",
        [orderId],
      );

      const askRes = await request(llmCtx.app)
        .post("/api/support/ask")
        .set("Authorization", `Bearer ${cust.token}`)
        .send({ question: "Where is my order?", order_id: orderId });

      expect(askRes.status).toBe(200);
      expect(askRes.body.status).toBe("PLACED");
      expect(askRes.body.delay_reason).toBe("PAYMENT_PENDING");
      expect(askRes.body.tools_used).toEqual([
        "get_order",
        "get_order_timeline",
        "get_rider_location",
        "get_delay_reason",
      ]);
      // Hallucinated DELIVERED must be rejected and replaced with template answer.
      expect(askRes.body.answer).toContain("PLACED");
      expect(askRes.body.answer).not.toContain("DELIVERED");

      const adminToken = signToken(
        { id: "00000000-0000-0000-0000-000000000009", role: "admin" },
        TEST_JWT_SECRET,
      );
      const delaysRes = await request(llmCtx.app)
        .get("/api/admin/delays")
        .set("Authorization", `Bearer ${adminToken}`);
      expect(delaysRes.status).toBe(200);
      expect(delaysRes.body.delays).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            order_id: orderId,
            delay_reason: "PAYMENT_PENDING",
          }),
        ]),
      );

      // Verify remaining rule-based delay classifications directly.
      const base = new Date(Date.now() - 30 * 60_000);
      const nowMs = Date.now();
      expect(
        classifyDelayReason({
          status: "ACCEPTED",
          paymentStatus: "PAID",
          riderId: null,
          prepMinutes: 10,
          createdAt: base,
          acceptedAt: base,
          readyAt: null,
          pickedUpAt: null,
          expiredOfferCount: 0,
          pendingOfferCount: 0,
          offerAcceptedAt: null,
          riderLastSeenMs: null,
          estimatedTransitMinutes: 10,
          nowMs,
        }).reason,
      ).toBe("RESTAURANT_SLOW");

      expect(
        classifyDelayReason({
          status: "READY",
          paymentStatus: "PAID",
          riderId: null,
          prepMinutes: 10,
          createdAt: base,
          acceptedAt: base,
          readyAt: base,
          pickedUpAt: null,
          expiredOfferCount: 0,
          pendingOfferCount: 0,
          offerAcceptedAt: null,
          riderLastSeenMs: null,
          estimatedTransitMinutes: 10,
          nowMs,
        }).reason,
      ).toBe("NO_RIDER_AVAILABLE");

      expect(
        classifyDelayReason({
          status: "READY",
          paymentStatus: "PAID",
          riderId: null,
          prepMinutes: 10,
          createdAt: base,
          acceptedAt: base,
          readyAt: base,
          pickedUpAt: null,
          expiredOfferCount: 2,
          pendingOfferCount: 0,
          offerAcceptedAt: null,
          riderLastSeenMs: null,
          estimatedTransitMinutes: 10,
          nowMs,
        }).reason,
      ).toBe("OFFERS_TIMING_OUT");

      expect(
        classifyDelayReason({
          status: "PICKED_UP",
          paymentStatus: "PAID",
          riderId: "rider-1",
          prepMinutes: 10,
          createdAt: base,
          acceptedAt: base,
          readyAt: base,
          pickedUpAt: base,
          expiredOfferCount: 0,
          pendingOfferCount: 0,
          offerAcceptedAt: base,
          riderLastSeenMs: nowMs - 120_000,
          estimatedTransitMinutes: 10,
          nowMs,
        }).reason,
      ).toBe("RIDER_OFFLINE");

      expect(
        classifyDelayReason({
          status: "PICKED_UP",
          paymentStatus: "PAID",
          riderId: "rider-1",
          prepMinutes: 10,
          createdAt: base,
          acceptedAt: base,
          readyAt: base,
          pickedUpAt: base,
          expiredOfferCount: 0,
          pendingOfferCount: 0,
          offerAcceptedAt: base,
          riderLastSeenMs: nowMs,
          estimatedTransitMinutes: 10,
          nowMs,
        }).reason,
      ).toBe("RIDER_SLOW");
    } finally {
      await llmCtx.cleanup();
    }
  });
});
