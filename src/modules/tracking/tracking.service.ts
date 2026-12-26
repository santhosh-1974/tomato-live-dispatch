import type pg from "pg";
import { Redis } from "ioredis";
import { computeEta, type Coordinates, type EtaResult } from "../../shared/geo.js";
import { REDIS_KEYS } from "../../shared/redis.js";
import type { AuthUser, OrderDto, OrderStatus } from "../../shared/types.js";
import { getOrderForActor } from "../orders/orders.service.js";
import { getOrderTimeline, getUserCoords } from "../orders/orders.repository.js";

export type TrackingEventType = "snapshot" | "status" | "location" | "eta";

export interface TrackingMessage {
  type: TrackingEventType;
  data: unknown;
}

export interface RiderLocationSnapshot {
  lat: number;
  lng: number;
  last_seen_ms: number;
  online: boolean;
}

export interface OrderSnapshotPayload {
  order: OrderDto;
  restaurant: Coordinates | null;
  drop: Coordinates | null;
  rider_location: RiderLocationSnapshot | null;
  eta: EtaResult;
  timeline: Array<{
    id: string;
    type: string;
    data: Record<string, unknown>;
    created_at: string;
  }>;
}

export class OrderEventBus {
  private readonly subscriber: Redis;
  private readonly listeners = new Map<string, Set<(rawMessage: string) => void>>();
  private initialized = false;

  constructor(redisUrl: string) {
    this.subscriber = new Redis(redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      retryStrategy: (times: number) => Math.min(times * 200, 3000),
    });
    this.subscriber.on("error", () => {
      // Errors surface through health check; avoid crashing process.
    });
  }

  private ensureBound(): void {
    if (this.initialized) {
      return;
    }
    this.initialized = true;
    this.subscriber.on("message", (channel: string, message: string) => {
      const set = this.listeners.get(channel);
      if (!set) {
        return;
      }
      for (const listener of set) {
        listener(message);
      }
    });
  }

  async subscribe(orderId: string, listener: (rawMessage: string) => void): Promise<() => Promise<void>> {
    this.ensureBound();
    const channel = REDIS_KEYS.orderChannel(orderId);
    let set = this.listeners.get(channel);
    if (!set) {
      set = new Set();
      this.listeners.set(channel, set);
      await this.subscriber.subscribe(channel);
    }
    set.add(listener);

    return async (): Promise<void> => {
      const current = this.listeners.get(channel);
      if (!current) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(channel);
        await this.subscriber.unsubscribe(channel).catch(() => {
          // Ignore unsubscribe errors during shutdown.
        });
      }
    };
  }

  async close(): Promise<void> {
    this.listeners.clear();
    await this.subscriber.quit().catch(() => {
      this.subscriber.disconnect();
    });
  }
}

export async function publishOrderEvent(
  redis: Redis,
  orderId: string,
  type: TrackingEventType,
  data: unknown,
): Promise<void> {
  const payload: TrackingMessage = { type, data };
  try {
    await redis.publish(REDIS_KEYS.orderChannel(orderId), JSON.stringify(payload));
  } catch {
    // Non-fatal: snapshot reads DB state on reconnect.
  }
}

export async function getRiderLocationFromRedis(
  redis: Redis,
  riderId: string,
  nowMs: number = Date.now(),
): Promise<RiderLocationSnapshot | null> {
  try {
    const [positions, lastSeenRaw] = await Promise.all([
      redis.geopos(REDIS_KEYS.ridersGeo, riderId),
      redis.zscore(REDIS_KEYS.ridersLastSeen, riderId),
    ]);
    const pos = positions[0];
    if (!pos || pos[0] === undefined || pos[1] === undefined) {
      return null;
    }
    const lng = Number(pos[0]);
    const lat = Number(pos[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return null;
    }
    const lastSeenMs = lastSeenRaw !== null ? Number(lastSeenRaw) : 0;
    const online = Number.isFinite(lastSeenMs) && lastSeenMs > 0 && nowMs - lastSeenMs <= 60_000;
    return {
      lat,
      lng,
      last_seen_ms: lastSeenMs,
      online,
    };
  } catch {
    return null;
  }
}

export async function syncOrderMetaInRedis(
  redis: Redis,
  order: OrderDto,
  restaurantCoords?: Coordinates | null,
): Promise<void> {
  try {
    const fields: Record<string, string> = {
      status: order.status,
      prep_minutes: String(order.prep_minutes),
      created_at: order.created_at,
      accepted_at: order.accepted_at ?? "",
      drop_lat: order.drop_lat !== null ? String(order.drop_lat) : "",
      drop_lng: order.drop_lng !== null ? String(order.drop_lng) : "",
    };
    if (restaurantCoords !== undefined) {
      fields.rest_lat = restaurantCoords ? String(restaurantCoords.lat) : "";
      fields.rest_lng = restaurantCoords ? String(restaurantCoords.lng) : "";
    }

    const pipe = redis.pipeline();
    pipe.hset(REDIS_KEYS.orderMeta(order.id), fields);
    if (order.rider_id && (order.status === "READY" || order.status === "PICKED_UP")) {
      pipe.sadd(REDIS_KEYS.riderOrders(order.rider_id), order.id);
    }
    await pipe.exec();
  } catch {
    // Reconciler rehydrates metadata if Redis restarts.
  }
}

export async function removeOrderFromRiderRedis(
  redis: Redis,
  riderId: string,
  orderId: string,
): Promise<void> {
  try {
    await redis.srem(REDIS_KEYS.riderOrders(riderId), orderId);
  } catch {
    // Non-fatal.
  }
}

export async function buildOrderSnapshot(
  pool: pg.Pool,
  redis: Redis,
  orderId: string,
  actor: AuthUser,
): Promise<OrderSnapshotPayload> {
  const order = await getOrderForActor(pool, orderId, actor);
  const [restaurantRow, timelineRows, riderLoc] = await Promise.all([
    getUserCoords(pool, order.restaurant_id),
    getOrderTimeline(pool, order.id),
    order.rider_id ? getRiderLocationFromRedis(redis, order.rider_id) : Promise.resolve(null),
  ]);

  const restaurant: Coordinates | null =
    restaurantRow && restaurantRow.lat !== null && restaurantRow.lng !== null
      ? { lat: restaurantRow.lat, lng: restaurantRow.lng }
      : null;

  const drop: Coordinates | null =
    order.drop_lat !== null && order.drop_lng !== null
      ? { lat: order.drop_lat, lng: order.drop_lng }
      : null;

  const eta = computeEta({
    status: order.status,
    prepMinutes: order.prep_minutes,
    acceptedAt: order.accepted_at ? new Date(order.accepted_at) : null,
    createdAt: new Date(order.created_at),
    restaurantCoords: restaurant,
    dropCoords: drop,
    riderCoords: riderLoc ? { lat: riderLoc.lat, lng: riderLoc.lng } : null,
  });

  return {
    order,
    restaurant,
    drop,
    rider_location: riderLoc,
    eta,
    timeline: timelineRows.map((row) => ({
      id: row.id,
      type: row.type,
      data: row.data,
      created_at: row.created_at.toISOString(),
    })),
  };
}

export async function publishOrderStatusWithEta(
  pool: pg.Pool,
  redis: Redis,
  order: OrderDto,
  previousStatus: OrderStatus | null,
): Promise<void> {
  const restaurantRow = await getUserCoords(pool, order.restaurant_id);
  const restaurantCoords: Coordinates | null =
    restaurantRow && restaurantRow.lat !== null && restaurantRow.lng !== null
      ? { lat: restaurantRow.lat, lng: restaurantRow.lng }
      : null;

  await syncOrderMetaInRedis(redis, order, restaurantCoords);

  const riderLoc = order.rider_id ? await getRiderLocationFromRedis(redis, order.rider_id) : null;
  const dropCoords: Coordinates | null =
    order.drop_lat !== null && order.drop_lng !== null
      ? { lat: order.drop_lat, lng: order.drop_lng }
      : null;

  const eta = computeEta({
    status: order.status,
    prepMinutes: order.prep_minutes,
    acceptedAt: order.accepted_at ? new Date(order.accepted_at) : null,
    createdAt: new Date(order.created_at),
    restaurantCoords,
    dropCoords,
    riderCoords: riderLoc ? { lat: riderLoc.lat, lng: riderLoc.lng } : null,
  });

  await Promise.all([
    publishOrderEvent(redis, order.id, "status", {
      order_id: order.id,
      previous_status: previousStatus,
      status: order.status,
      payment_status: order.payment_status,
      rider_id: order.rider_id,
      refund_required: order.refund_required,
    }),
    publishOrderEvent(redis, order.id, "eta", eta),
  ]);
}
