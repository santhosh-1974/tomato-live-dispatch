import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  buildTestSignature,
  createTestContext,
  must,
  resetDatabaseAndRedis,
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

async function createOrderForPayment() {
  const actors = (
    await request(ctx.app).post("/api/eval/actors").send({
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

  const customer = must(actors.customers[0], "customer");
  const restaurant = must(actors.restaurants[0], "restaurant");

  const created = await request(ctx.app)
    .post("/api/orders")
    .set("Authorization", `Bearer ${customer.token}`)
    .set("Idempotency-Key", "pay-test-1")
    .send({
      restaurant_id: restaurant.id,
      items: [{ name: "Biryani", qty: 2, price: 20000 }],
    });

  return { orderId: created.body.id as string, total: created.body.total as number, customerToken: customer.token };
}

describe("POST /api/payments/webhook", () => {
  it("accepts valid signature once, returns duplicate:true on replay, and rejects forged/stale/wrong-amount", async () => {
    const { orderId, total, customerToken } = await createOrderForPayment();

    const wrongAmountBody = JSON.stringify({
      id: "evt_wrong_amt",
      type: "payment.succeeded",
      data: { order_id: orderId, amount: total - 1 },
    });
    const wrongAmtRes = await request(ctx.app)
      .post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("X-Signature", buildTestSignature(wrongAmountBody))
      .send(wrongAmountBody);
    expect(wrongAmtRes.status).toBe(422);

    const validBody = JSON.stringify({
      id: "evt_valid_1",
      type: "payment.succeeded",
      data: { order_id: orderId, amount: total },
    });

    // Forged signature.
    const forgedRes = await request(ctx.app)
      .post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("X-Signature", buildTestSignature(validBody, "wrong_secret"))
      .send(validBody);
    expect(forgedRes.status).toBe(401);

    // Stale timestamp (> 300 s old).
    const staleTs = Math.floor(Date.now() / 1000) - 301;
    const staleRes = await request(ctx.app)
      .post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("X-Signature", buildTestSignature(validBody, undefined, staleTs))
      .send(validBody);
    expect(staleRes.status).toBe(400);

    // Confirm order is still PENDING after invalid webhooks.
    const beforeValid = await request(ctx.app)
      .get(`/api/orders/${orderId}`)
      .set("Authorization", `Bearer ${customerToken}`);
    expect(beforeValid.body.payment_status).toBe("PENDING");

    // Valid signature passes.
    const okRes = await request(ctx.app)
      .post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("X-Signature", buildTestSignature(validBody))
      .send(validBody);
    expect(okRes.status).toBe(200);
    expect(okRes.body.payment_status).toBe("PAID");

    // Duplicate event id returns 200 { duplicate: true } and changes nothing.
    const dupRes = await request(ctx.app)
      .post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("X-Signature", buildTestSignature(validBody))
      .send(validBody);
    expect(dupRes.status).toBe(200);
    expect(dupRes.body).toEqual({ duplicate: true });

    const eventsCount = await ctx.pool.query<{ count: string }>(
      "SELECT COUNT(*) FROM payment_events WHERE order_id = $1",
      [orderId],
    );
    expect(Number(eventsCount.rows[0]?.count)).toBe(1);
  });
});
