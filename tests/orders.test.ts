import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ensureAdminSeeded } from "../src/modules/auth/auth.service.js";
import { tryCreateOfferTx } from "../src/modules/dispatch/dispatch.repository.js";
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

async function seedActors() {
  const res = await request(ctx.app).post("/api/eval/actors").send({
    riders: 2,
    restaurants: 2,
    customers: 2,
    near: { lat: 12.9716, lng: 77.5946 },
    rider_capacity: 2,
  });
  return res.body as {
    riders: Array<{ id: string; token: string; capacity: number }>;
    restaurants: Array<{ id: string; token: string }>;
    customers: Array<{ id: string; token: string }>;
  };
}

async function payOrder(orderId: string, amount: number) {
  const raw = JSON.stringify({
    id: `evt_pay_${orderId}`,
    type: "payment.succeeded",
    data: { order_id: orderId, amount },
  });
  const res = await request(ctx.app)
    .post("/api/payments/webhook")
    .set("Content-Type", "application/json")
    .set("X-Signature", buildTestSignature(raw))
    .send(raw);
  expect(res.status).toBe(200);
}

describe("Orders, idempotency, state machine, and access control", () => {
  it("creates exactly 1 order for 20 parallel requests with the same Idempotency-Key", async () => {
    const actors = await seedActors();
    const customer = must(actors.customers[0], "customer");
    const restaurant = must(actors.restaurants[0], "restaurant");
    const payload = {
      restaurant_id: restaurant.id,
      items: [
        { name: "Dosa", qty: 2, price: 15000 },
        { name: "Coffee", qty: 1, price: 5000 },
      ],
      drop: { lat: 12.975, lng: 77.599 },
    };

    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        request(ctx.app)
          .post("/api/orders")
          .set("Authorization", `Bearer ${customer.token}`)
          .set("Idempotency-Key", "same-key-20x")
          .send(payload),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const replayed = responses.filter((r) => r.status === 200);
    expect(created).toHaveLength(1);
    expect(replayed).toHaveLength(19);
    const firstCreated = must(created[0], "created order response");
    for (const r of replayed) {
      expect(r.headers["idempotent-replay"]).toBe("true");
      expect(r.body.id).toBe(firstCreated.body.id);
    }
    expect(firstCreated.body.total).toBe(35000);

    const countRes = await ctx.pool.query<{ count: string }>("SELECT COUNT(*) FROM orders");
    expect(Number(countRes.rows[0]?.count)).toBe(1);

    // Same key with different body returns 422.
    const conflict = await request(ctx.app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${customer.token}`)
      .set("Idempotency-Key", "same-key-20x")
      .send({ ...payload, items: [{ name: "Idli", qty: 1, price: 9000 }] });
    expect(conflict.status).toBe(422);
    expect(conflict.body.error.code).toBe("IDEMPOTENCY_CONFLICT");

    // Missing key returns 400.
    const missing = await request(ctx.app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${customer.token}`)
      .send(payload);
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe("MISSING_IDEMPOTENCY_KEY");
  });

  it("enforces state machine transitions, ownership, refund_required, and hides order from offered rider", async () => {
    const actors = await seedActors();
    const customer = must(actors.customers[0], "customer");
    const otherCustomer = must(actors.customers[1], "other customer");
    const restaurant = must(actors.restaurants[0], "restaurant");
    const rider = must(actors.riders[0], "rider");
    await ensureAdminSeeded(ctx.pool, "admin@example.com", "AdminTestPass123!");
    const adminLogin = await request(ctx.app).post("/api/auth/login").send({
      email: "admin@example.com",
      password: "AdminTestPass123!",
    });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.body.token as string;

    const created = await request(ctx.app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${customer.token}`)
      .set("Idempotency-Key", "sm-1")
      .send({
        restaurant_id: restaurant.id,
        items: [{ name: "Meal", qty: 1, price: 25000 }],
      });
    const orderId = created.body.id as string;

    // Another customer cannot read the order.
    const otherRead = await request(ctx.app)
      .get(`/api/orders/${orderId}`)
      .set("Authorization", `Bearer ${otherCustomer.token}`);
    expect(otherRead.status).toBe(403);
    expect(otherRead.body.error.message).toBe("You do not have access to this order.");

    // Restaurant cannot accept before payment.
    const unpaidAccept = await request(ctx.app)
      .post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${restaurant.token}`)
      .send({ status: "ACCEPTED" });
    expect(unpaidAccept.status).toBe(409);
    expect(unpaidAccept.body.error.code).toBe("ILLEGAL_TRANSITION");

    // Illegal jump PLACED -> READY.
    const jumpReady = await request(ctx.app)
      .post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${restaurant.token}`)
      .send({ status: "READY" });
    expect(jumpReady.status).toBe(409);
    expect(jumpReady.body.error.code).toBe("ILLEGAL_TRANSITION");

    await payOrder(orderId, 25000);

    const accepted = await request(ctx.app)
      .post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${restaurant.token}`)
      .send({ status: "ACCEPTED" });
    expect(accepted.status).toBe(200);
    expect(accepted.body.status).toBe("ACCEPTED");

    // Customer cannot cancel once ACCEPTED.
    const custCancelLate = await request(ctx.app)
      .post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${customer.token}`)
      .send({ status: "CANCELLED" });
    expect(custCancelLate.status).toBe(403);

    const ready = await request(ctx.app)
      .post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${restaurant.token}`)
      .send({ status: "READY" });
    expect(ready.status).toBe(200);

    // Create pending offer: offered rider CANNOT read the order before accepting.
    const offerAttempt = await tryCreateOfferTx(ctx.pool, orderId, rider.id, 30);
    expect(offerAttempt.status).toBe("created");
    const offeredRead = await request(ctx.app)
      .get(`/api/orders/${orderId}`)
      .set("Authorization", `Bearer ${rider.token}`);
    expect(offeredRead.status).toBe(403);

    // Accept offer: now rider can read and progress order.
    const acceptOfferRes = await request(ctx.app)
      .post(`/api/riders/${rider.id}/offers/${offerAttempt.offerId}/accept`)
      .set("Authorization", `Bearer ${rider.token}`);
    expect(acceptOfferRes.status).toBe(200);

    const assignedRead = await request(ctx.app)
      .get(`/api/orders/${orderId}`)
      .set("Authorization", `Bearer ${rider.token}`);
    expect(assignedRead.status).toBe(200);

    // Illegal jump READY -> DELIVERED.
    const jumpDeliv = await request(ctx.app)
      .post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${rider.token}`)
      .send({ status: "DELIVERED" });
    expect(jumpDeliv.status).toBe(409);

    const picked = await request(ctx.app)
      .post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${rider.token}`)
      .send({ status: "PICKED_UP" });
    expect(picked.status).toBe(200);

    // Only admin can cancel a PICKED_UP order.
    const restCancelPicked = await request(ctx.app)
      .post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${restaurant.token}`)
      .send({ status: "CANCELLED" });
    expect(restCancelPicked.status).toBe(403);

    const adminCancelPicked = await request(ctx.app)
      .post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ status: "CANCELLED" });
    expect(adminCancelPicked.status).toBe(200);
    expect(adminCancelPicked.body.status).toBe("CANCELLED");
    expect(adminCancelPicked.body.refund_required).toBe(true);

    // Terminal state rejects further transitions.
    const afterCancel = await request(ctx.app)
      .post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ status: "CANCELLED" });
    expect(afterCancel.status).toBe(409);
    expect(afterCancel.body.error.code).toBe("ILLEGAL_TRANSITION");
  });
});
