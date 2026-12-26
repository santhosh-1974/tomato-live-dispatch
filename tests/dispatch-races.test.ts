import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dispatchOrder, expireOffer } from "../src/modules/dispatch/dispatch.service.js";
import { tryCreateOfferTx } from "../src/modules/dispatch/dispatch.repository.js";
import {
  assertRiderLoadInvariant,
  buildTestSignature,
  createTestContext,
  must,
  resetDatabaseAndRedis,
  type TestContext,
} from "./helpers.js";

const RACE_RUNS = 20;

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

async function createReadyOrder(
  customerToken: string,
  restaurantId: string,
  restaurantToken: string,
  key: string,
): Promise<string> {
  const created = await request(ctx.app)
    .post("/api/orders")
    .set("Authorization", `Bearer ${customerToken}`)
    .set("Idempotency-Key", key)
    .send({
      restaurant_id: restaurantId,
      items: [{ name: "Meal", qty: 1, price: 30000 }],
    });
  const orderId = created.body.id as string;

  const raw = JSON.stringify({
    id: `evt_${key}_${orderId}`,
    type: "payment.succeeded",
    data: { order_id: orderId, amount: 30000 },
  });
  const payRes = await request(ctx.app)
    .post("/api/payments/webhook")
    .set("Content-Type", "application/json")
    .set("X-Signature", buildTestSignature(raw))
    .send(raw);
  expect(payRes.status).toBe(200);

  await request(ctx.app)
    .post(`/api/orders/${orderId}/status`)
    .set("Authorization", `Bearer ${restaurantToken}`)
    .send({ status: "ACCEPTED" });

  await request(ctx.app)
    .post(`/api/orders/${orderId}/status`)
    .set("Authorization", `Bearer ${restaurantToken}`)
    .send({ status: "READY" });

  return orderId;
}

describe("Dispatch and concurrency race tests (20 runs)", () => {
  it(`passes all 6 invariants across ${RACE_RUNS} consecutive runs`, async () => {
    const noopHooks = {
      scheduleDispatch: async () => undefined,
      scheduleExpire: async () => undefined,
    };

    for (let run = 0; run < RACE_RUNS; run += 1) {
      await resetDatabaseAndRedis(ctx.pool, ctx.redis);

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

      const riderA = must(actors.riders[0], "riderA");
      const riderB = must(actors.riders[1], "riderB");
      const rest = must(actors.restaurants[0], "restaurant");
      const cust = must(actors.customers[0], "customer");

      // 1. Two workers dispatch one order simultaneously -> exactly one pending offer.
      const order1 = await createReadyOrder(cust.token, rest.id, rest.token, `r${run}-o1`);
      await Promise.all([
        dispatchOrder(ctx.pool, ctx.redis, order1, { radiusMeters: 5000, offerTtlSeconds: 30 }, noopHooks),
        dispatchOrder(ctx.pool, ctx.redis, order1, { radiusMeters: 5000, offerTtlSeconds: 30 }, noopHooks),
      ]);
      const pendingCount = await ctx.pool.query<{ count: string }>(
        "SELECT COUNT(*) FROM offers WHERE order_id = $1 AND status = 'PENDING'",
        [order1],
      );
      expect(Number(pendingCount.rows[0]?.count)).toBe(1);
      await assertRiderLoadInvariant(ctx.pool);

      const offerRow = await ctx.pool.query<{ id: string; rider_id: string }>(
        "SELECT id, rider_id FROM offers WHERE order_id = $1 AND status = 'PENDING'",
        [order1],
      );
      const pendingRow = must(offerRow.rows[0], "pending offer row");
      const offer1Id = pendingRow.id;
      const offer1Rider = pendingRow.rider_id === riderA.id ? riderA : riderB;
      const otherRider = offer1Rider.id === riderA.id ? riderB : riderA;

      // Another rider cannot accept this offer.
      const wrongRiderAccept = await request(ctx.app)
        .post(`/api/riders/${otherRider.id}/offers/${offer1Id}/accept`)
        .set("Authorization", `Bearer ${otherRider.token}`);
      expect(wrongRiderAccept.status).toBe(403);

      // 2. 50 parallel accepts of one offer -> one effective assignment (repeat by same rider returns 200).
      const acceptResponses = await Promise.all(
        Array.from({ length: 50 }, () =>
          request(ctx.app)
            .post(`/api/riders/${offer1Rider.id}/offers/${offer1Id}/accept`)
            .set("Authorization", `Bearer ${offer1Rider.token}`),
        ),
      );
      for (const res of acceptResponses) {
        expect(res.status).toBe(200);
      }
      const orderCheck = await ctx.pool.query<{ rider_id: string }>(
        "SELECT rider_id FROM orders WHERE id = $1",
        [order1],
      );
      expect(orderCheck.rows[0]?.rider_id).toBe(offer1Rider.id);
      const acceptEvents = await ctx.pool.query<{ count: string }>(
        "SELECT COUNT(*) FROM order_events WHERE order_id = $1 AND type = 'OFFER_ACCEPTED'",
        [order1],
      );
      expect(Number(acceptEvents.rows[0]?.count)).toBe(1);
      await assertRiderLoadInvariant(ctx.pool);

      // 3. Accept after expiry, before expiry job runs -> 409 OFFER_EXPIRED.
      const order2 = await createReadyOrder(cust.token, rest.id, rest.token, `r${run}-o2`);
      const expOffer = await tryCreateOfferTx(ctx.pool, order2, riderA.id, 30);
      expect(expOffer.status).toBe("created");
      await ctx.pool.query(
        "UPDATE offers SET expires_at = clock_timestamp() - interval '5 seconds' WHERE id = $1",
        [expOffer.offerId],
      );
      const lateAccept = await request(ctx.app)
        .post(`/api/riders/${riderA.id}/offers/${expOffer.offerId}/accept`)
        .set("Authorization", `Bearer ${riderA.token}`);
      expect(lateAccept.status).toBe(409);
      expect(lateAccept.body.error.code).toBe("OFFER_EXPIRED");
      const expOfferId = must(expOffer.offerId, "expired offer id");
      const didExpire = await expireOffer(ctx.pool, expOfferId, noopHooks);
      expect(didExpire).toBe(true);
      await assertRiderLoadInvariant(ctx.pool);

      // 4. Cancel racing accept -> no capacity leak.
      const order3 = await createReadyOrder(cust.token, rest.id, rest.token, `r${run}-o3`);
      const raceOffer = await tryCreateOfferTx(ctx.pool, order3, riderB.id, 30);
      expect(raceOffer.status).toBe("created");
      await Promise.all([
        request(ctx.app)
          .post(`/api/orders/${order3}/status`)
          .set("Authorization", `Bearer ${rest.token}`)
          .send({ status: "CANCELLED" }),
        request(ctx.app)
          .post(`/api/riders/${riderB.id}/offers/${raceOffer.offerId}/accept`)
          .set("Authorization", `Bearer ${riderB.token}`),
      ]);
      await assertRiderLoadInvariant(ctx.pool);

      // 5. 10 ready orders, 1 rider with capacity 2 -> load never exceeds 2.
      await resetDatabaseAndRedis(ctx.pool, ctx.redis);
      const singleActors = (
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
      const soloRider = must(singleActors.riders[0], "solo rider");
      const soloRest = must(singleActors.restaurants[0], "solo restaurant");
      const soloCust = must(singleActors.customers[0], "solo customer");

      const orderIds: string[] = [];
      for (let i = 0; i < 10; i += 1) {
        orderIds.push(await createReadyOrder(soloCust.token, soloRest.id, soloRest.token, `r${run}-cap-${i}`));
      }

      await Promise.all(
        orderIds.map((id) =>
          dispatchOrder(ctx.pool, ctx.redis, id, { radiusMeters: 5000, offerTtlSeconds: 30 }, noopHooks),
        ),
      );

      const loadRes = await ctx.pool.query<{ load: number; capacity: number }>(
        "SELECT load, capacity FROM riders WHERE user_id = $1",
        [soloRider.id],
      );
      expect(loadRes.rows[0]?.load).toBeLessThanOrEqual(2);
      await assertRiderLoadInvariant(ctx.pool);
    }
  }, 180_000);
});
