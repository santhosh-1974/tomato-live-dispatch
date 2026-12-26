import type pg from "pg";
import type { Redis } from "ioredis";
import { withTransaction } from "../../shared/db.js";
import { REDIS_KEYS } from "../../shared/redis.js";
import { decrementRiderLoad, insertOrderEvent, lockOrderById } from "../orders/orders.repository.js";
import { findOfferOrderId, lockOfferById } from "../riders/riders.repository.js";
import {
  findActiveAssignedOrdersForHydration,
  findOverdueOfferIds,
  findUnassignedReadyOrderIds,
  getBatchCandidateRiderIds,
  getCooldownRiderIds,
  getDispatchOrderContext,
  hasActivePendingOffer,
  markOfferExpired,
  tryCreateOfferTx,
} from "./dispatch.repository.js";

const OFFLINE_AFTER_MS = 60_000;
const HYDRATION_MARKER_KEY = "state:hydrated";

export interface DispatchConfig {
  radiusMeters: number;
  offerTtlSeconds: number;
}

export interface DispatchHooks {
  scheduleDispatch: (orderId: string, delayMs: number) => Promise<void>;
  scheduleExpire: (offerId: string, delayMs: number) => Promise<void>;
  onOfferCreated?: (orderId: string, expiresAt: string) => Promise<void>;
}

export type DispatchResult =
  | { outcome: "skipped" }
  | { outcome: "offered"; offerId: string; riderId: string; expiresAt: string }
  | { outcome: "retry_scheduled" };

function parseGeoSearchIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      ids.push(item);
    } else if (Array.isArray(item) && typeof item[0] === "string") {
      ids.push(item[0]);
    }
  }
  return ids;
}

export async function findEligibleRiders(
  pool: pg.Pool,
  redis: Redis,
  orderId: string,
  restaurantId: string,
  lat: number,
  lng: number,
  radiusMeters: number,
): Promise<string[]> {
  const rawGeo = await redis.geosearch(
    REDIS_KEYS.ridersGeo,
    "FROMLONLAT",
    lng,
    lat,
    "BYRADIUS",
    radiusMeters,
    "m",
    "ASC",
    "COUNT",
    50,
  );
  const nearbyIds = parseGeoSearchIds(rawGeo);
  if (nearbyIds.length === 0) {
    return [];
  }

  const nowMs = Date.now();
  const seenPipe = redis.pipeline();
  for (const riderId of nearbyIds) {
    seenPipe.zscore(REDIS_KEYS.ridersLastSeen, riderId);
  }
  const seenResults = await seenPipe.exec();

  const onlineIds: string[] = [];
  for (let i = 0; i < nearbyIds.length; i += 1) {
    const riderId = nearbyIds[i];
    const scoreEntry = seenResults?.[i];
    if (!riderId || !scoreEntry || scoreEntry[0] !== null || scoreEntry[1] === null) {
      continue;
    }
    const lastSeenMs = Number(scoreEntry[1]);
    if (Number.isFinite(lastSeenMs) && nowMs - lastSeenMs <= OFFLINE_AFTER_MS) {
      onlineIds.push(riderId);
    }
  }

  if (onlineIds.length === 0) {
    return [];
  }

  const [cooldownIds, batchedIds] = await Promise.all([
    getCooldownRiderIds(pool, orderId),
    getBatchCandidateRiderIds(pool, restaurantId),
  ]);

  const available = onlineIds.filter((id) => !cooldownIds.has(id));
  const batchedFirst = available.filter((id) => batchedIds.has(id));
  const others = available.filter((id) => !batchedIds.has(id));

  // Batching (B2): prefer riders already collecting from the same restaurant.
  return [...batchedFirst, ...others];
}

export async function dispatchOrder(
  pool: pg.Pool,
  redis: Redis,
  orderId: string,
  config: DispatchConfig,
  hooks: DispatchHooks,
): Promise<DispatchResult> {
  const ctx = await getDispatchOrderContext(pool, orderId);
  if (!ctx || ctx.status !== "READY" || ctx.rider_id !== null) {
    return { outcome: "skipped" };
  }

  if (await hasActivePendingOffer(pool, orderId)) {
    return { outcome: "skipped" };
  }

  if (ctx.restaurant_lat === null || ctx.restaurant_lng === null) {
    await hooks.scheduleDispatch(orderId, 5000);
    return { outcome: "retry_scheduled" };
  }

  const candidates = await findEligibleRiders(
    pool,
    redis,
    orderId,
    ctx.restaurant_id,
    ctx.restaurant_lat,
    ctx.restaurant_lng,
    config.radiusMeters,
  );

  for (const riderId of candidates) {
    const attempt = await tryCreateOfferTx(pool, orderId, riderId, config.offerTtlSeconds);
    if (attempt.status === "order_unavailable") {
      return { outcome: "skipped" };
    }
    if (attempt.status === "created" && attempt.offerId && attempt.expiresAt) {
      // Queue delayed expiry job and publish event strictly after COMMIT.
      await hooks.scheduleExpire(attempt.offerId, config.offerTtlSeconds * 1000);
      if (hooks.onOfferCreated) {
        await hooks.onOfferCreated(orderId, attempt.expiresAt);
      }
      return {
        outcome: "offered",
        offerId: attempt.offerId,
        riderId,
        expiresAt: attempt.expiresAt,
      };
    }
  }

  await hooks.scheduleDispatch(orderId, 5000);
  return { outcome: "retry_scheduled" };
}

export async function expireOffer(
  pool: pg.Pool,
  offerId: string,
  hooks: Pick<DispatchHooks, "scheduleDispatch">,
): Promise<boolean> {
  const ref = await findOfferOrderId(pool, offerId);
  if (!ref) {
    return false;
  }

  const expiredOrderId = await withTransaction(pool, async (client) => {
    // Lock sequence in every transaction: order -> offer -> rider.
    const order = await lockOrderById(client, ref.order_id);
    if (!order) {
      return null;
    }

    const offer = await lockOfferById(client, offerId);
    if (!offer || offer.status !== "PENDING" || offer.is_valid) {
      return null;
    }

    await markOfferExpired(client, offer.id);

    await decrementRiderLoad(client, offer.rider_id);
    await insertOrderEvent(client, order.id, "OFFER_EXPIRED", null, {
      offer_id: offer.id,
      rider_id: offer.rider_id,
    });

    return order.status === "READY" && order.rider_id === null ? order.id : null;
  });

  if (expiredOrderId) {
    await hooks.scheduleDispatch(expiredOrderId, 0);
    return true;
  }

  return false;
}

export async function sweepOfflineRiders(redis: Redis, nowMs: number = Date.now()): Promise<number> {
  const cutoff = nowMs - OFFLINE_AFTER_MS;
  const staleRiderIds = await redis.zrangebyscore(REDIS_KEYS.ridersLastSeen, "-inf", String(cutoff));
  if (staleRiderIds.length === 0) {
    return 0;
  }

  const pipe = redis.pipeline();
  pipe.zrem(REDIS_KEYS.ridersLastSeen, ...staleRiderIds);
  pipe.zrem(REDIS_KEYS.ridersGeo, ...staleRiderIds);
  await pipe.exec();
  return staleRiderIds.length;
}

export async function hydrateRedisTrackingStateIfNeeded(
  pool: pg.Pool,
  redis: Redis,
): Promise<void> {
  const exists = await redis.exists(HYDRATION_MARKER_KEY);
  if (exists === 1) {
    return;
  }

  const activeOrders = await findActiveAssignedOrdersForHydration(pool);
  const pipe = redis.pipeline();
  for (const row of activeOrders) {
    pipe.sadd(REDIS_KEYS.riderOrders(row.rider_id), row.id);
    pipe.hset(REDIS_KEYS.orderMeta(row.id), {
      status: row.status,
      prep_minutes: String(row.prep_minutes),
      created_at: row.created_at.toISOString(),
      accepted_at: row.accepted_at ? row.accepted_at.toISOString() : "",
      rest_lat: row.rest_lat !== null ? String(row.rest_lat) : "",
      rest_lng: row.rest_lng !== null ? String(row.rest_lng) : "",
      drop_lat: row.drop_lat !== null ? String(row.drop_lat) : "",
      drop_lng: row.drop_lng !== null ? String(row.drop_lng) : "",
    });
  }
  pipe.set(HYDRATION_MARKER_KEY, "1");
  await pipe.exec();
}

export async function runReconcileTick(
  pool: pg.Pool,
  redis: Redis,
  hooks: Pick<DispatchHooks, "scheduleDispatch">,
): Promise<{ expired: number; queued: number; swept: number }> {
  await hydrateRedisTrackingStateIfNeeded(pool, redis);

  const overdueOfferIds = await findOverdueOfferIds(pool);
  let expired = 0;
  for (const offerId of overdueOfferIds) {
    const didExpire = await expireOffer(pool, offerId, hooks);
    if (didExpire) {
      expired += 1;
    }
  }

  const readyOrderIds = await findUnassignedReadyOrderIds(pool);
  for (const orderId of readyOrderIds) {
    await hooks.scheduleDispatch(orderId, 0);
  }

  const swept = await sweepOfflineRiders(redis);
  return { expired, queued: readyOrderIds.length, swept };
}
