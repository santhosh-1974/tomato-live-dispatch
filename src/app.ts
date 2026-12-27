import express, { type Express } from "express";
import type pg from "pg";
import type { Redis } from "ioredis";
import { createDocsRouter } from "./docs/docs.controller.js";
import { createActorsRouter } from "./modules/actors/actors.controller.js";
import { createAdminRouter } from "./modules/admin/admin.controller.js";
import { createAuthRouter } from "./modules/auth/auth.controller.js";
import { createOrdersRouter, createRestaurantsRouter } from "./modules/orders/orders.controller.js";
import type { OrderHooks } from "./modules/orders/orders.service.js";
import { createPaymentsRouter } from "./modules/payments/payments.controller.js";
import type { PaymentHooks } from "./modules/payments/payments.service.js";
import { createRidersRouter } from "./modules/riders/riders.controller.js";
import type { RiderHooks } from "./modules/riders/riders.service.js";
import { createSupportRouter } from "./modules/support/support.controller.js";
import type { LlmConfig } from "./modules/support/support.service.js";
import { createTrackingRouter } from "./modules/tracking/tracking.controller.js";
import {
  publishOrderEvent,
  publishOrderStatusWithEta,
  removeOrderFromRiderRedis,
  syncOrderMetaInRedis,
  type OrderEventBus,
} from "./modules/tracking/tracking.service.js";
import { errorHandler, notFoundHandler } from "./shared/http.js";
import { createAuthMiddleware, extractActorKey } from "./shared/jwt.js";
import { createRateLimiter } from "./shared/rateLimit.js";
import { createWebRouter, sendPublicFile } from "./web/web.controller.js";

export interface AppDependencies {
  pool: pg.Pool;
  redis: Redis;
  eventBus: OrderEventBus;
  jwtSecret: string;
  paymentWebhookSecret: string | undefined;
  enableEval: boolean;
  llmConfig: LlmConfig;
  checkPostgres: () => Promise<boolean>;
  checkRedis: () => Promise<boolean>;
  onOrderReady?: (orderId: string) => Promise<void>;
  fetchFn?: typeof fetch;
  rateLimits?: {
    apiLimit: number;
    apiWindowSeconds: number;
    loginLimit: number;
    loginWindowSeconds: number;
  };
}

export function createApp(deps: AppDependencies): Express {
  const app = express();
  app.disable("x-powered-by");

  const limits = deps.rateLimits ?? {
    apiLimit: 300,
    apiWindowSeconds: 60,
    loginLimit: 10,
    loginWindowSeconds: 60,
  };

  // Raw body middleware ONLY for webhook HMAC verification, before express.json().
  app.use(
    "/api/payments/webhook",
    express.raw({ type: "application/json", limit: "1mb" }),
  );
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", async (_req, res) => {
    const [postgresOk, redisOk] = await Promise.all([
      deps.checkPostgres(),
      deps.checkRedis(),
    ]);
    const ok = postgresOk && redisOk;
    res.status(ok ? 200 : 503).json({
      status: ok ? "ok" : "degraded",
      checks: {
        postgres: postgresOk ? "ok" : "error",
        redis: redisOk ? "ok" : "error",
      },
    });
  });

  app.use("/docs", createDocsRouter());

  const loginRateLimiter = createRateLimiter(deps.redis, {
    bucket: "login",
    limit: limits.loginLimit,
    windowSeconds: limits.loginWindowSeconds,
    keyFn: (req) => {
      const body = req.body as { email?: unknown } | undefined;
      if (body && typeof body.email === "string" && body.email.trim().length > 0) {
        return `email:${body.email.trim().toLowerCase()}`;
      }
      return `ip:${req.ip ?? "unknown"}`;
    },
  });

  const actorRateLimiter = createRateLimiter(deps.redis, {
    bucket: "api",
    limit: limits.apiLimit,
    windowSeconds: limits.apiWindowSeconds,
    keyFn: (req) => extractActorKey(req, deps.jwtSecret),
  });

  const paymentHooks: PaymentHooks = {
    onPaymentConfirmed: async (order) => {
      await publishOrderStatusWithEta(deps.pool, deps.redis, order, order.status);
    },
  };

  const orderHooks: OrderHooks = {
    onStatusChanged: async (order, previousStatus) => {
      await publishOrderStatusWithEta(deps.pool, deps.redis, order, previousStatus);
    },
    onOrderReady: deps.onOrderReady,
    onRiderFreed: async (riderId, orderId) => {
      await removeOrderFromRiderRedis(deps.redis, riderId, orderId);
    },
  };

  const riderHooks: RiderHooks = {
    onOrderAssigned: async (order, restLat, restLng) => {
      await syncOrderMetaInRedis(
        deps.redis,
        order,
        restLat !== null && restLng !== null ? { lat: restLat, lng: restLng } : null,
      );
      await publishOrderStatusWithEta(deps.pool, deps.redis, order, order.status);
    },
    onLocationUpdated: async (orderId, payload) => {
      await Promise.all([
        publishOrderEvent(deps.redis, orderId, "location", {
          rider_id: payload.rider_id,
          lat: payload.lat,
          lng: payload.lng,
          ts: payload.ts,
          eta: payload.eta,
        }),
        publishOrderEvent(deps.redis, orderId, "eta", payload.eta),
      ]);
    },
  };

  const apiAuth = createAuthMiddleware(deps.jwtSecret, false);

  app.use(
    "/api/payments",
    createPaymentsRouter(deps.pool, deps.paymentWebhookSecret, paymentHooks),
  );
  app.use(
    "/api/eval",
    createActorsRouter(deps.pool, deps.redis, deps.jwtSecret, deps.enableEval),
  );
  app.use(
    "/api/auth",
    createAuthRouter(deps.pool, deps.jwtSecret, loginRateLimiter),
  );

  // Tracking SSE accepts Authorization header or ?access_token=.
  // Mount actorRateLimiter once so non-SSE /api/orders routes are not charged twice.
  app.use(
    "/api/orders",
    actorRateLimiter,
    createTrackingRouter(deps.pool, deps.redis, deps.eventBus, deps.jwtSecret),
  );
  app.use("/api/orders", apiAuth, createOrdersRouter(deps.pool, orderHooks));
  app.use("/api/restaurants", actorRateLimiter, apiAuth, createRestaurantsRouter(deps.pool));
  app.use("/api/riders", actorRateLimiter, apiAuth, createRidersRouter(deps.pool, deps.redis, riderHooks));
  app.use(
    "/api/support",
    actorRateLimiter,
    apiAuth,
    createSupportRouter(deps.pool, deps.redis, deps.llmConfig, deps.fetchFn),
  );
  app.use("/api/admin", actorRateLimiter, apiAuth, createAdminRouter(deps.pool, deps.redis));

  // Web client served from /public by the same process.
  app.use("/", createWebRouter());

  app.use((req, res, next) => {
    if (
      req.method === "GET" &&
      !req.path.startsWith("/api/") &&
      req.path !== "/api" &&
      req.accepts("html")
    ) {
      sendPublicFile(res, "404.html", 404);
      return;
    }
    next();
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
