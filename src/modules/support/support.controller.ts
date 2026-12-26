import { Router, type Request, type Response } from "express";
import type pg from "pg";
import type { Redis } from "ioredis";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import { requireRole } from "../../shared/jwt.js";
import { askSupport, type LlmConfig } from "./support.service.js";

const askSchema = z.object({
  question: z.string().trim().min(1).max(1000),
  order_id: z.string().uuid().optional(),
});

export function createSupportRouter(
  pool: pg.Pool,
  redis: Redis,
  llmConfig: LlmConfig,
  fetchFn: typeof fetch = fetch,
): Router {
  const router = Router();
  router.use(requireRole("customer"));

  router.post("/ask", async (req: Request, res: Response) => {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication token is required");
    }
    const body = askSchema.parse(req.body);
    const result = await askSupport(
      pool,
      redis,
      req.user.id,
      body.question,
      body.order_id,
      llmConfig,
      fetchFn,
    );
    res.status(200).json(result);
  });

  return router;
}
