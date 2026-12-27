import { Router, type Request, type RequestHandler, type Response } from "express";
import type pg from "pg";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import { createAuthMiddleware } from "../../shared/jwt.js";
import { getCurrentUser, loginUser, registerUser } from "./auth.service.js";

const registerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(128),
});

export function createAuthRouter(
  pool: pg.Pool,
  jwtSecret: string,
  loginRateLimiter: RequestHandler,
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(jwtSecret, false);

  router.post("/register", async (req: Request, res: Response) => {
    const input = registerSchema.parse(req.body);
    const result = await registerUser(pool, jwtSecret, input);
    res.status(201).json(result);
  });

  router.post("/login", loginRateLimiter, async (req: Request, res: Response) => {
    const input = loginSchema.parse(req.body);
    const result = await loginUser(pool, jwtSecret, input.email, input.password);
    res.status(200).json(result);
  });

  router.get("/me", requireAuth, async (req: Request, res: Response) => {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication token is required");
    }
    const user = await getCurrentUser(pool, req.user.id);
    res.status(200).json({ user });
  });

  return router;
}
