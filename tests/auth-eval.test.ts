import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { REDIS_KEYS } from "../src/shared/redis.js";
import {
  createTestContext,
  resetDatabaseAndRedis,
  type TestContext,
} from "./helpers.js";

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext({ enableEval: true });
});

beforeEach(async () => {
  await resetDatabaseAndRedis(ctx.pool, ctx.redis);
});

afterAll(async () => {
  await ctx.cleanup();
});

describe("Auth, roles, and eval actors", () => {
  it("registers and logs in a customer, blocks admin self-registration, enforces 403 on wrong role", async () => {
    const adminAttempt = await request(ctx.app).post("/api/auth/register").send({
      name: "Bad",
      email: "bad@example.com",
      password: "strongpassword123",
      role: "admin",
    });
    expect(adminAttempt.status).toBe(400);
    expect(adminAttempt.body.error.code).toBe("VALIDATION_ERROR");

    const reg = await request(ctx.app).post("/api/auth/register").send({
      name: "Asha",
      email: "asha@example.com",
      password: "strongpassword123",
      role: "customer",
    });
    expect(reg.status).toBe(201);
    expect(typeof reg.body.token).toBe("string");

    const login = await request(ctx.app).post("/api/auth/login").send({
      email: "asha@example.com",
      password: "strongpassword123",
    });
    expect(login.status).toBe(200);
    expect(typeof login.body.token).toBe("string");

    const badPass = await request(ctx.app).post("/api/auth/login").send({
      email: "asha@example.com",
      password: "wrongpassword",
    });
    expect(badPass.status).toBe(401);
    expect(badPass.body.error).toMatchObject({ code: "INVALID_CREDENTIALS" });

    // Customer cannot read admin delays.
    const adminDelays = await request(ctx.app)
      .get("/api/admin/delays")
      .set("Authorization", `Bearer ${login.body.token}`);
    expect(adminDelays.status).toBe(403);
    expect(adminDelays.body.error.code).toBe("FORBIDDEN");

    // Customer cannot send rider location.
    const riderLoc = await request(ctx.app)
      .post(`/api/riders/${login.body.user.id}/location`)
      .set("Authorization", `Bearer ${login.body.token}`)
      .send({ lat: 12.97, lng: 77.59 });
    expect(riderLoc.status).toBe(403);
    expect(riderLoc.body.error.code).toBe("FORBIDDEN");
  });

  it("returns exact eval actors response shape with no extra fields and puts riders online", async () => {
    const res = await request(ctx.app).post("/api/eval/actors").send({
      riders: 2,
      restaurants: 1,
      customers: 1,
      near: { lat: 12.9716, lng: 77.5946 },
      rider_capacity: 3,
    });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["customers", "restaurants", "riders"]);
    expect(res.body.riders).toHaveLength(2);
    expect(res.body.restaurants).toHaveLength(1);
    expect(res.body.customers).toHaveLength(1);

    for (const rider of res.body.riders as Array<{ id: string; token: string; capacity: number }>) {
      expect(Object.keys(rider).sort()).toEqual(["capacity", "id", "token"]);
      expect(rider.capacity).toBe(3);
      const pos = await ctx.redis.geopos(REDIS_KEYS.ridersGeo, rider.id);
      expect(pos[0]).not.toBeNull();
      const score = await ctx.redis.zscore(REDIS_KEYS.ridersLastSeen, rider.id);
      expect(score).not.toBeNull();
    }
    for (const rest of res.body.restaurants as Array<{ id: string; token: string }>) {
      expect(Object.keys(rest).sort()).toEqual(["id", "token"]);
    }
    for (const cust of res.body.customers as Array<{ id: string; token: string }>) {
      expect(Object.keys(cust).sort()).toEqual(["id", "token"]);
    }
  });

  it("returns 404 for /api/eval/actors when ENABLE_EVAL=false", async () => {
    const disabledCtx = await createTestContext({ enableEval: false });
    try {
      const res = await request(disabledCtx.app).post("/api/eval/actors").send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.97, lng: 77.59 },
        rider_capacity: 2,
      });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    } finally {
      await disabledCtx.cleanup();
    }
  });
});
