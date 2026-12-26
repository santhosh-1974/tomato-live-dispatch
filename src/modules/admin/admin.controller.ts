import { Router, type Request, type Response } from "express";
import type pg from "pg";
import type { Redis } from "ioredis";
import { requireRole } from "../../shared/jwt.js";
import { getAdminOverview, listDelayedOrders } from "./admin.service.js";

export function createAdminRouter(pool: pg.Pool, redis: Redis): Router {
  const router = Router();
  router.use(requireRole("admin"));

  router.get("/delays", async (_req: Request, res: Response) => {
    const delays = await listDelayedOrders(pool, redis);
    res.status(200).json({ delays });
  });

  router.get("/overview", async (_req: Request, res: Response) => {
    const overview = await getAdminOverview(pool, redis);
    res.status(200).json(overview);
  });

  return router;
}
