import { Router, type Request, type Response } from "express";
import type pg from "pg";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import { requireRole } from "../../shared/jwt.js";
import {
  createOrder,
  getOrderForActor,
  listOrders,
  listRestaurants,
  transitionOrderStatus,
  type OrderHooks,
} from "./orders.service.js";

const uuidParamSchema = z.string().uuid();

const createOrderSchema = z.object({
  restaurant_id: z.string().uuid(),
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        qty: z.number().int().positive().max(100),
        price: z.number().int().positive().max(10_000_000),
      }),
    )
    .min(1)
    .max(100),
  drop: z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    })
    .optional(),
  prep_minutes: z.number().int().min(0).max(180).optional(),
});

const statusBodySchema = z.object({
  status: z.enum(["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"]),
});

export function createOrdersRouter(pool: pg.Pool, hooks: OrderHooks): Router {
  const router = Router();

  router.get("/", async (req: Request, res: Response) => {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication token is required");
    }
    const orders = await listOrders(pool, req.user);
    res.status(200).json({ orders });
  });

  router.post("/", requireRole("customer"), async (req: Request, res: Response) => {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication token is required");
    }
    const idempotencyKey = req.header("Idempotency-Key")?.trim();
    if (!idempotencyKey) {
      throw new AppError(400, "MISSING_IDEMPOTENCY_KEY", "Idempotency-Key header is required");
    }
    if (idempotencyKey.length > 255) {
      throw new AppError(400, "VALIDATION_ERROR", "Idempotency-Key is too long");
    }

    const input = createOrderSchema.parse(req.body);
    const result = await createOrder(pool, req.user, idempotencyKey, input, hooks);
    if (result.replay) {
      res.setHeader("Idempotent-Replay", "true");
      res.status(200).json(result.order);
      return;
    }
    res.status(201).json(result.order);
  });

  router.get("/:id", async (req: Request, res: Response) => {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication token is required");
    }
    const orderId = uuidParamSchema.parse(req.params.id);
    const order = await getOrderForActor(pool, orderId, req.user);
    res.status(200).json(order);
  });

  router.post("/:id/status", async (req: Request, res: Response) => {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication token is required");
    }
    const orderId = uuidParamSchema.parse(req.params.id);
    const body = statusBodySchema.parse(req.body);
    const updated = await transitionOrderStatus(pool, orderId, body.status, req.user, hooks);
    res.status(200).json(updated);
  });

  return router;
}

export function createRestaurantsRouter(pool: pg.Pool): Router {
  const router = Router();

  router.get("/", async (_req: Request, res: Response) => {
    const restaurants = await listRestaurants(pool);
    res.status(200).json({ restaurants });
  });

  return router;
}
