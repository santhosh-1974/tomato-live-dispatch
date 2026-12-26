import crypto from "node:crypto";
import type pg from "pg";
import type { Redis } from "ioredis";
import { withTransaction } from "../../shared/db.js";
import { signToken } from "../../shared/jwt.js";
import { REDIS_KEYS } from "../../shared/redis.js";
import { insertRider, insertUser } from "../auth/auth.repository.js";

export interface EvalActorsInput {
  riders: number;
  restaurants: number;
  customers: number;
  near: {
    lat: number;
    lng: number;
  };
  rider_capacity: number;
}

export interface EvalActorsResponse {
  riders: Array<{ id: string; token: string; capacity: number }>;
  restaurants: Array<{ id: string; token: string }>;
  customers: Array<{ id: string; token: string }>;
}

function jitterCoord(center: number, radiusDeg: number): number {
  return center + (Math.random() * 2 - 1) * radiusDeg;
}

export async function createEvalActors(
  pool: pg.Pool,
  redis: Redis,
  jwtSecret: string,
  input: EvalActorsInput,
): Promise<EvalActorsResponse> {
  const radiusDeg = 0.004; // ~450 m around near
  const ridersWithCoords: Array<{ id: string; capacity: number; lat: number; lng: number }> = [];
  const restaurants: Array<{ id: string }> = [];
  const customers: Array<{ id: string }> = [];

  await withTransaction(pool, async (client) => {
    for (let i = 0; i < input.riders; i += 1) {
      const id = crypto.randomUUID();
      const lat = jitterCoord(input.near.lat, radiusDeg);
      const lng = jitterCoord(input.near.lng, radiusDeg);
      await insertUser(client, {
        id,
        role: "rider",
        name: `Eval Rider ${i + 1}`,
        email: null,
        passwordHash: null,
        lat,
        lng,
      });
      await insertRider(client, id, input.rider_capacity);
      ridersWithCoords.push({ id, capacity: input.rider_capacity, lat, lng });
    }

    for (let i = 0; i < input.restaurants; i += 1) {
      const id = crypto.randomUUID();
      const lat = jitterCoord(input.near.lat, radiusDeg);
      const lng = jitterCoord(input.near.lng, radiusDeg);
      await insertUser(client, {
        id,
        role: "restaurant",
        name: `Eval Restaurant ${i + 1}`,
        email: null,
        passwordHash: null,
        lat,
        lng,
      });
      restaurants.push({ id });
    }

    for (let i = 0; i < input.customers; i += 1) {
      const id = crypto.randomUUID();
      const lat = jitterCoord(input.near.lat, radiusDeg);
      const lng = jitterCoord(input.near.lng, radiusDeg);
      await insertUser(client, {
        id,
        role: "customer",
        name: `Eval Customer ${i + 1}`,
        email: null,
        passwordHash: null,
        lat,
        lng,
      });
      customers.push({ id });
    }
  });

  // Publish online rider locations to Redis only after the DB transaction commits.
  if (ridersWithCoords.length > 0) {
    const nowMs = Date.now();
    const pipeline = redis.pipeline();
    for (const rider of ridersWithCoords) {
      pipeline.geoadd(REDIS_KEYS.ridersGeo, rider.lng, rider.lat, rider.id);
      pipeline.zadd(REDIS_KEYS.ridersLastSeen, String(nowMs), rider.id);
    }
    await pipeline.exec();
  }

  return {
    riders: ridersWithCoords.map((r) => ({
      id: r.id,
      token: signToken({ id: r.id, role: "rider" }, jwtSecret),
      capacity: r.capacity,
    })),
    restaurants: restaurants.map((r) => ({
      id: r.id,
      token: signToken({ id: r.id, role: "restaurant" }, jwtSecret),
    })),
    customers: customers.map((c) => ({
      id: c.id,
      token: signToken({ id: c.id, role: "customer" }, jwtSecret),
    })),
  };
}
