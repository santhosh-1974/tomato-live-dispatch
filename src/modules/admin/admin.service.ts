import type pg from "pg";
import type { Redis } from "ioredis";
import { travelMinutes } from "../../shared/geo.js";
import { REDIS_KEYS } from "../../shared/redis.js";
import type { DelayReason, OrderStatus, PaymentStatus } from "../../shared/types.js";
import { classifyDelayReason } from "../support/delayReason.js";
import {
  getOfferStatsForOrders,
  getUsersCoordsByIds,
  listActiveOrdersForDelayCheck,
} from "../support/support.repository.js";
import { createManagedUser, type CreateManagedUserInput, type ManagedUserDto } from "../auth/auth.service.js";
import { listActiveOrdersWithPendingOffer } from "./admin.repository.js";

export interface DelayedOrderEntry {
  order_id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  delay_reason: Exclude<DelayReason, "NOT_DELAYED">;
  age_minutes: number;
  detail: string;
}

export async function listDelayedOrders(
  pool: pg.Pool,
  redis: Redis,
  nowMs: number = Date.now(),
): Promise<DelayedOrderEntry[]> {
  const activeOrders = await listActiveOrdersForDelayCheck(pool);
  if (activeOrders.length === 0) {
    return [];
  }

  const orderIds = activeOrders.map((o) => o.id);
  const riderIds = Array.from(
    new Set(activeOrders.map((o) => o.rider_id).filter((id): id is string => id !== null)),
  );
  const restaurantIds = Array.from(new Set(activeOrders.map((o) => o.restaurant_id)));

  const [offerStats, restCoordsMap] = await Promise.all([
    getOfferStatsForOrders(pool, orderIds),
    getUsersCoordsByIds(pool, restaurantIds),
  ]);

  const riderLastSeenMap = new Map<string, number | null>();
  if (riderIds.length > 0) {
    try {
      const pipe = redis.pipeline();
      for (const riderId of riderIds) {
        pipe.zscore(REDIS_KEYS.ridersLastSeen, riderId);
      }
      const results = await pipe.exec();
      for (let i = 0; i < riderIds.length; i += 1) {
        const riderId = riderIds[i];
        const entry = results?.[i];
        if (!riderId) {
          continue;
        }
        if (entry && entry[0] === null && entry[1] !== null) {
          const score = Number(entry[1]);
          riderLastSeenMap.set(riderId, Number.isFinite(score) ? score : null);
        } else {
          riderLastSeenMap.set(riderId, null);
        }
      }
    } catch {
      for (const riderId of riderIds) {
        riderLastSeenMap.set(riderId, null);
      }
    }
  }

  const delays: DelayedOrderEntry[] = [];
  for (const order of activeOrders) {
    const stats = offerStats.get(order.id);
    const restCoords = restCoordsMap.get(order.restaurant_id) ?? null;
    const dropCoords =
      order.drop_lat !== null && order.drop_lng !== null
        ? { lat: order.drop_lat, lng: order.drop_lng }
        : null;
    const estimatedTransitMinutes =
      restCoords && dropCoords ? travelMinutes(restCoords, dropCoords) : null;

    const evaluation = classifyDelayReason({
      status: order.status,
      paymentStatus: order.payment_status,
      riderId: order.rider_id,
      prepMinutes: order.prep_minutes,
      createdAt: order.created_at,
      acceptedAt: order.accepted_at,
      readyAt: order.ready_at,
      pickedUpAt: order.picked_up_at,
      expiredOfferCount: stats?.expired_count ?? 0,
      pendingOfferCount: stats?.pending_count ?? 0,
      offerAcceptedAt: stats?.accepted_at ?? null,
      riderLastSeenMs: order.rider_id ? (riderLastSeenMap.get(order.rider_id) ?? null) : null,
      estimatedTransitMinutes,
      nowMs,
    });

    if (evaluation.reason !== "NOT_DELAYED") {
      delays.push({
        order_id: order.id,
        status: order.status,
        payment_status: order.payment_status,
        customer_id: order.customer_id,
        restaurant_id: order.restaurant_id,
        rider_id: order.rider_id,
        delay_reason: evaluation.reason,
        age_minutes: evaluation.ageMinutes,
        detail: evaluation.detail,
      });
    }
  }

  return delays;
}

export interface AdminOverviewOrder {
  order_id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  rider_id: string | null;
  pending_offer: {
    offer_id: string;
    rider_id: string;
    expires_at: string;
  } | null;
  delay_reason: DelayReason;
  delay_detail: string;
  age_minutes: number;
  created_at: string;
}

export interface OnlineRiderPoint {
  id: string;
  lat: number;
  lng: number;
  last_seen_ms: number;
}

export interface AdminOverviewResponse {
  server_time: string;
  active_orders: AdminOverviewOrder[];
  online_riders: OnlineRiderPoint[];
}

const OFFLINE_AFTER_MS = 60_000;

async function listOnlineRidersFromRedis(
  redis: Redis,
  nowMs: number,
): Promise<OnlineRiderPoint[]> {
  try {
    const minScore = String(nowMs - OFFLINE_AFTER_MS);
    const rawEntries = await redis.zrangebyscore(
      REDIS_KEYS.ridersLastSeen,
      minScore,
      "+inf",
      "WITHSCORES",
    );

    const seen: Array<{ id: string; lastSeenMs: number }> = [];
    for (let i = 0; i + 1 < rawEntries.length; i += 2) {
      const id = rawEntries[i];
      const scoreRaw = rawEntries[i + 1];
      if (!id || !scoreRaw) {
        continue;
      }
      const lastSeenMs = Number(scoreRaw);
      if (Number.isFinite(lastSeenMs)) {
        seen.push({ id, lastSeenMs });
      }
    }

    if (seen.length === 0) {
      return [];
    }

    const ids = seen.map((entry) => entry.id);
    const positions = await redis.geopos(REDIS_KEYS.ridersGeo, ...ids);
    const points: OnlineRiderPoint[] = [];

    for (let i = 0; i < seen.length; i += 1) {
      const entry = seen[i];
      const pos = positions[i];
      if (!entry || !pos || pos[0] === undefined || pos[1] === undefined) {
        continue;
      }
      const lng = Number(pos[0]);
      const lat = Number(pos[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        continue;
      }
      points.push({
        id: entry.id,
        lat,
        lng,
        last_seen_ms: entry.lastSeenMs,
      });
    }

    return points;
  } catch {
    return [];
  }
}

export async function getAdminOverview(
  pool: pg.Pool,
  redis: Redis,
  nowMs: number = Date.now(),
): Promise<AdminOverviewResponse> {
  const [rows, delays, onlineRiders] = await Promise.all([
    listActiveOrdersWithPendingOffer(pool),
    listDelayedOrders(pool, redis, nowMs),
    listOnlineRidersFromRedis(redis, nowMs),
  ]);

  const delayMap = new Map<string, DelayedOrderEntry>();
  for (const delay of delays) {
    delayMap.set(delay.order_id, delay);
  }

  const activeOrders: AdminOverviewOrder[] = rows.map((row) => {
    const delay = delayMap.get(row.id);
    const ageMinutes = Math.max(0, Math.round((nowMs - row.created_at.getTime()) / 60000));
    return {
      order_id: row.id,
      status: row.status,
      payment_status: row.payment_status,
      rider_id: row.rider_id,
      pending_offer:
        row.pending_offer_id && row.pending_offer_rider_id && row.pending_offer_expires_at
          ? {
              offer_id: row.pending_offer_id,
              rider_id: row.pending_offer_rider_id,
              expires_at: row.pending_offer_expires_at.toISOString(),
            }
          : null,
      delay_reason: delay ? delay.delay_reason : "NOT_DELAYED",
      delay_detail: delay ? delay.detail : "",
      age_minutes: delay ? delay.age_minutes : ageMinutes,
      created_at: row.created_at.toISOString(),
    };
  });

  return {
    server_time: new Date(nowMs).toISOString(),
    active_orders: activeOrders,
    online_riders: onlineRiders,
  };
}

export async function createAdminUser(
  pool: pg.Pool,
  input: CreateManagedUserInput,
): Promise<ManagedUserDto> {
  return createManagedUser(pool, input);
}
