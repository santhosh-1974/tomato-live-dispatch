import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { Redis } from "ioredis";
import { AppError } from "./errors.js";
import { REDIS_KEYS } from "./redis.js";

const INCR_WITH_EXPIRE_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
return current
`;

export interface RateLimitOptions {
  bucket: string;
  limit: number;
  windowSeconds: number;
  keyFn: (req: Request) => string;
}

export function createRateLimiter(redis: Redis, options: RateLimitOptions): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const actor = options.keyFn(req);
    const nowSeconds = Math.floor(Date.now() / 1000);
    const windowSlot = Math.floor(nowSeconds / options.windowSeconds);
    const key = REDIS_KEYS.rateLimit(options.bucket, actor, windowSlot);

    try {
      const rawCount = await redis.eval(
        INCR_WITH_EXPIRE_LUA,
        1,
        key,
        String(options.windowSeconds + 1),
      );
      const count = typeof rawCount === "number" ? rawCount : Number(rawCount);
      if (count > options.limit) {
        const retryAfter = options.windowSeconds - (nowSeconds % options.windowSeconds);
        res.setHeader("Retry-After", String(Math.max(retryAfter, 1)));
        next(new AppError(429, "RATE_LIMITED", "Too many requests. Please try again later."));
        return;
      }
      next();
    } catch {
      // Fail open on transient Redis outage so core API remains reachable.
      next();
    }
  };
}
