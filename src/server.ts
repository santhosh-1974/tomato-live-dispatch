import { createApp } from "./app.js";
import { ensureAdminSeeded } from "./modules/auth/auth.service.js";
import { createDispatchRuntime } from "./modules/dispatch/dispatch.worker.js";
import { OrderEventBus, publishOrderEvent } from "./modules/tracking/tracking.service.js";
import { loadConfig } from "./shared/config.js";
import { checkPostgres, createPool } from "./shared/db.js";
import { checkRedis, createRedisClient } from "./shared/redis.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.DATABASE_URL);
  const redis = createRedisClient(config.REDIS_URL);
  const eventBus = new OrderEventBus(config.REDIS_URL);

  redis.on("error", () => {
    // Health endpoint reports Redis degradation without crashing or leaking URLs.
  });

  await ensureAdminSeeded(pool, config.ADMIN_EMAIL, config.ADMIN_PASSWORD);

  const dispatch = createDispatchRuntime(
    pool,
    redis,
    config.REDIS_URL,
    {
      radiusMeters: config.DISPATCH_RADIUS_M,
      offerTtlSeconds: config.OFFER_TTL_SECONDS,
    },
    async (orderId, expiresAt) => {
      await publishOrderEvent(redis, orderId, "status", {
        order_id: orderId,
        status: "READY",
        offer_pending: true,
        offer_expires_at: expiresAt,
      });
    },
  );
  dispatch.startReconciler();

  const app = createApp({
    pool,
    redis,
    eventBus,
    jwtSecret: config.JWT_SECRET,
    paymentWebhookSecret: config.PAYMENT_WEBHOOK_SECRET,
    enableEval: config.ENABLE_EVAL,
    llmConfig: {
      baseUrl: config.LLM_BASE_URL,
      apiKey: config.LLM_API_KEY,
      model: config.LLM_MODEL,
    },
    checkPostgres: () => checkPostgres(pool),
    checkRedis: () => checkRedis(redis),
    onOrderReady: async (orderId) => {
      await dispatch.hooks.scheduleDispatch(orderId, 0);
    },
  });

  const server = app.listen(config.PORT, () => {
    console.log(`Tomato Live listening on port ${config.PORT}`);
  });

  const shutdown = async (): Promise<void> => {
    server.close();
    await dispatch.close();
    await eventBus.close();
    await Promise.allSettled([pool.end(), redis.quit()]);
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "Startup failed";
  console.error(message);
  process.exit(1);
});
