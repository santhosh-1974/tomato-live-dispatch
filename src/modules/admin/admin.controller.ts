import { Router, type Request, type Response } from "express";
import type pg from "pg";
import type { Redis } from "ioredis";
import { z } from "zod";
import { requireRole } from "../../shared/jwt.js";
import { createAdminUser, getAdminOverview, listDelayedOrders } from "./admin.service.js";

const createUserSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128),
  role: z.enum(["rider", "restaurant"]),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  capacity: z.number().int().min(1).max(20).optional(),
});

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

  router.post("/users", async (req: Request, res: Response) => {
    const input = createUserSchema.parse(req.body);
    const user = await createAdminUser(pool, input);
    res.status(201).json({ user });
  });

  return router;
}
