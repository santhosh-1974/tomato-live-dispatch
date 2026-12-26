import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createTestContext, TEST_JWT_SECRET, TEST_WEBHOOK_SECRET, type TestContext } from "./helpers.js";

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});

afterAll(async () => {
  await ctx.cleanup();
});

describe("GET /health", () => {
  it("returns 200 when Postgres and Redis are reachable", async () => {
    const response = await request(ctx.app).get("/health");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "ok",
      checks: {
        postgres: "ok",
        redis: "ok",
      },
    });
  });

  it("returns 503 when a dependency check fails", async () => {
    const degradedApp = createApp({
      pool: ctx.pool,
      redis: ctx.redis,
      eventBus: ctx.eventBus,
      jwtSecret: TEST_JWT_SECRET,
      paymentWebhookSecret: TEST_WEBHOOK_SECRET,
      enableEval: false,
      llmConfig: {},
      checkPostgres: async () => true,
      checkRedis: async () => false,
    });

    const response = await request(degradedApp).get("/health");
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: "degraded",
      checks: {
        postgres: "ok",
        redis: "error",
      },
    });
  });
});
