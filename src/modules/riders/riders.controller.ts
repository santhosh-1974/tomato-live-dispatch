import { Router, type Request, type Response } from "express";
import type pg from "pg";
import type { Redis } from "ioredis";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import { requireRole } from "../../shared/jwt.js";
import {
  acceptOffer,
  getRiderOffers,
  recordRiderLocation,
  type RiderHooks,
} from "./riders.service.js";

const uuidParamSchema = z.string().uuid();

const locationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

function assertSelfRider(req: Request): string {
  if (!req.user) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication token is required");
  }
  const riderId = uuidParamSchema.parse(req.params.id);
  if (req.user.id !== riderId) {
    throw new AppError(403, "FORBIDDEN", "You can only act on your own rider account");
  }
  return riderId;
}

export function createRidersRouter(
  pool: pg.Pool,
  redis: Redis,
  hooks: RiderHooks = {},
): Router {
  const router = Router();
  router.use(requireRole("rider"));

  router.post("/:id/location", async (req: Request, res: Response) => {
    const riderId = assertSelfRider(req);
    const body = locationSchema.parse(req.body);
    await recordRiderLocation(redis, riderId, body.lat, body.lng, hooks);
    res.status(204).send();
  });

  router.get("/:id/offers", async (req: Request, res: Response) => {
    const riderId = assertSelfRider(req);
    const offers = await getRiderOffers(pool, riderId);
    res.status(200).json({ offers });
  });

  router.post("/:id/offers/:offerId/accept", async (req: Request, res: Response) => {
    const riderId = assertSelfRider(req);
    const offerId = uuidParamSchema.parse(req.params.offerId);
    const result = await acceptOffer(pool, riderId, offerId, hooks);
    res.status(200).json({
      offer_id: result.offer_id,
      order_id: result.order_id,
      status: result.status,
      rider_id: result.rider_id,
    });
  });

  return router;
}
