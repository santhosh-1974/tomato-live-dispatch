import { Router, type Request, type RequestHandler, type Response } from "express";
import type pg from "pg";
import { z } from "zod";
import { loginUser, registerUser } from "./auth.service.js";

const registerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128),
  role: z.enum(["customer", "restaurant", "rider"]),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  capacity: z.number().int().min(1).max(20).optional(),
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

  return router;
}
