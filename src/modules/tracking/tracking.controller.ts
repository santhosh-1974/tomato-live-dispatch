import { Router, type Request, type Response } from "express";
import type pg from "pg";
import type { Redis } from "ioredis";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import { createAuthMiddleware } from "../../shared/jwt.js";
import {
  buildOrderSnapshot,
  type OrderEventBus,
  type TrackingMessage,
} from "./tracking.service.js";

const uuidParamSchema = z.string().uuid();
const HEARTBEAT_INTERVAL_MS = 15_000;

function writeSseEvent(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function createTrackingRouter(
  pool: pg.Pool,
  redis: Redis,
  eventBus: OrderEventBus,
  jwtSecret: string,
): Router {
  const router = Router();
  const sseAuth = createAuthMiddleware(jwtSecret, true);

  router.get("/:id/track", sseAuth, async (req: Request, res: Response) => {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication token is required");
    }

    const orderId = uuidParamSchema.parse(req.params.id);
    // Authorization and ownership check happens before opening the SSE stream.
    const snapshot = await buildOrderSnapshot(pool, redis, orderId, req.user);

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    writeSseEvent(res, "snapshot", snapshot);

    let closed = false;
    let heartbeatTimer: NodeJS.Timeout | null = null;
    let unsubscribe: (() => Promise<void>) | null = null;

    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (unsubscribe) {
        const unsub = unsubscribe;
        unsubscribe = null;
        void unsub();
      }
    };

    req.on("close", cleanup);
    res.on("close", cleanup);

    const sub = await eventBus.subscribe(orderId, (rawMessage: string) => {
      if (closed || res.writableEnded) {
        return;
      }
      try {
        const parsed = JSON.parse(rawMessage) as TrackingMessage;
        writeSseEvent(res, parsed.type, parsed.data);
      } catch {
        // Ignore malformed pub/sub message.
      }
    });

    if (closed || res.writableEnded) {
      await sub();
      return;
    }
    unsubscribe = sub;

    heartbeatTimer = setInterval(() => {
      if (closed || res.writableEnded) {
        return;
      }
      writeSseEvent(res, "heartbeat", { ts: new Date().toISOString() });
    }, HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref();
  });

  return router;
}
