import { Router, type Request, type Response } from "express";
import type pg from "pg";
import type { Redis } from "ioredis";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import { createEvalActors } from "./actors.service.js";

const evalActorsSchema = z.object({
  riders: z.number().int().min(0).max(500),
  restaurants: z.number().int().min(0).max(200),
  customers: z.number().int().min(0).max(500),
  near: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  rider_capacity: z.number().int().min(1).max(20).default(2),
});

export function createActorsRouter(
  pool: pg.Pool,
  redis: Redis,
  jwtSecret: string,
  enableEval: boolean,
): Router {
  const router = Router();

  router.post("/actors", async (req: Request, res: Response) => {
    if (!enableEval) {
      throw new AppError(404, "NOT_FOUND", "Route not found");
    }
    const input = evalActorsSchema.parse(req.body);
    const result = await createEvalActors(pool, redis, jwtSecret, input);
    res.status(200).json(result);
  });

  return router;
}
