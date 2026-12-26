import crypto from "node:crypto";
import type { Express } from "express";
import type pg from "pg";
import type { Redis } from "ioredis";
import { createApp } from "../src/app.js";
import { runMigrations } from "../src/db/migrate.js";
import { OrderEventBus } from "../src/modules/tracking/tracking.service.js";
import type { LlmConfig } from "../src/modules/support/support.service.js";
import { loadConfig } from "../src/shared/config.js";
import { checkPostgres, createPool } from "../src/shared/db.js";
import { checkRedis, createRedisClient } from "../src/shared/redis.js";

// Test-only dummy secrets; never use deployment secrets in tests.
export const TEST_JWT_SECRET = "test_only_jwt_secret_not_for_production_12345";
export const TEST_WEBHOOK_SECRET = "test_only_dummy_webhook_secret_not_real";

export function must<T>(value: T | null | undefined, label = "expected value"): T {
  if (value === null || value === undefined) {
    throw new Error(`Missing ${label}`);
  }
  return value;
}

export interface TestContext {
  pool: pg.Pool;
  redis: Redis;
  eventBus: OrderEventBus;
  app: Express;
  cleanup: () => Promise<void>;
}

export function buildTestSignature(
  rawBody: string,
  secret: string = TEST_WEBHOOK_SECRET,
  timestamp: number = Math.floor(Date.now() / 1000),
): string {
  const sig = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  return `t=${timestamp},v1=${sig}`;
}

export async function resetDatabaseAndRedis(pool: pg.Pool, redis: Redis): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      order_events,
      payment_events,
      idempotency_keys,
      offers,
      orders,
      riders,
      users
    RESTART IDENTITY CASCADE
  `);
  await redis.flushdb();
}

export async function assertRiderLoadInvariant(pool: pg.Pool): Promise<void> {
  const res = await pool.query<{
    user_id: string;
    load: number;
    capacity: number;
    expected_load: string;
  }>(`
    SELECT r.user_id,
           r.load,
           r.capacity,
           (
             (SELECT COUNT(*) FROM offers f WHERE f.rider_id = r.user_id AND f.status = 'PENDING')
             +
             (SELECT COUNT(*) FROM orders o WHERE o.rider_id = r.user_id AND o.status IN ('READY', 'PICKED_UP'))
           ) AS expected_load
    FROM riders r
  `);

  for (const row of res.rows) {
    const expected = Number(row.expected_load);
    if (row.load < 0 || row.load > row.capacity) {
      throw new Error(
        `Capacity breach for rider ${row.user_id}: load=${row.load}, capacity=${row.capacity}`,
      );
    }
    if (row.load !== expected) {
      throw new Error(
        `Rider load invariant violated for ${row.user_id}: load=${row.load}, expected=${expected}`,
      );
    }
  }
}

export async function createTestContext(options?: {
  enableEval?: boolean;
  llmConfig?: LlmConfig;
  fetchFn?: typeof fetch;
  onOrderReady?: (orderId: string) => Promise<void>;
  rateLimits?: {
    apiLimit: number;
    apiWindowSeconds: number;
    loginLimit: number;
    loginWindowSeconds: number;
  };
}): Promise<TestContext> {
  const config = loadConfig({
    ...process.env,
    JWT_SECRET: TEST_JWT_SECRET,
  });
  const pool = createPool(config.DATABASE_URL);
  const redis = createRedisClient(config.REDIS_URL);
  redis.on("error", () => undefined);
  const eventBus = new OrderEventBus(config.REDIS_URL);

  await runMigrations(pool);
  await resetDatabaseAndRedis(pool, redis);

  const app = createApp({
    pool,
    redis,
    eventBus,
    jwtSecret: TEST_JWT_SECRET,
    paymentWebhookSecret: TEST_WEBHOOK_SECRET,
    enableEval: options?.enableEval ?? true,
    llmConfig: options?.llmConfig ?? {},
    checkPostgres: () => checkPostgres(pool),
    checkRedis: () => checkRedis(redis),
    onOrderReady: options?.onOrderReady,
    fetchFn: options?.fetchFn,
    rateLimits: options?.rateLimits,
  });

  const cleanup = async (): Promise<void> => {
    await eventBus.close();
    await Promise.allSettled([pool.end(), redis.quit()]);
  };

  return { pool, redis, eventBus, app, cleanup };
}
