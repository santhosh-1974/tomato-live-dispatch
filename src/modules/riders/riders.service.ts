import type pg from "pg";
import type { Redis } from "ioredis";
import { withTransaction } from "../../shared/db.js";
import { AppError } from "../../shared/errors.js";
import { computeEta } from "../../shared/geo.js";
import { REDIS_KEYS } from "../../shared/redis.js";
import { serializeOrder, type OrderDto } from "../../shared/types.js";
import { getUserCoords, insertOrderEvent, lockOrderById } from "../orders/orders.repository.js";
import {
  assignOrderToRider,
  findOfferOrderId,
  findPendingOffersForRider,
  lockOfferById,
  markOfferAccepted,
} from "./riders.repository.js";

export interface RiderHooks {
  onOrderAssigned?: (order: OrderDto, restaurantLat: number | null, restaurantLng: number | null) => Promise<void>;
  onLocationUpdated?: (
    orderId: string,
    payload: {
      rider_id: string;
      lat: number;
      lng: number;
      ts: string;
      eta: { minutes: number; basis: "with_rider" | "after_pickup" | "estimate_without_rider" };
    },
  ) => Promise<void>;
}

function parseOptionalNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") {
    return null;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

export async function recordRiderLocation(
  redis: Redis,
  riderId: string,
  lat: number,
  lng: number,
  hooks: RiderHooks = {},
): Promise<void> {
  const nowMs = Date.now();
  const pipeline = redis.pipeline();
  pipeline.geoadd(REDIS_KEYS.ridersGeo, lng, lat, riderId);
  pipeline.zadd(REDIS_KEYS.ridersLastSeen, String(nowMs), riderId);
  pipeline.smembers(REDIS_KEYS.riderOrders(riderId));
  const results = await pipeline.exec();

  const membersEntry = results?.[2];
  const orderIds =
    membersEntry && membersEntry[0] === null && Array.isArray(membersEntry[1])
      ? (membersEntry[1] as string[])
      : [];

  if (orderIds.length === 0 || !hooks.onLocationUpdated) {
    return;
  }

  const metaPipe = redis.pipeline();
  for (const orderId of orderIds) {
    metaPipe.hgetall(REDIS_KEYS.orderMeta(orderId));
  }
  const metaResults = await metaPipe.exec();
  const ts = new Date(nowMs).toISOString();

  for (let i = 0; i < orderIds.length; i += 1) {
    const orderId = orderIds[i];
    if (!orderId) {
      continue;
    }
    const metaEntry = metaResults?.[i];
    const meta =
      metaEntry && metaEntry[0] === null && typeof metaEntry[1] === "object" && metaEntry[1] !== null
        ? (metaEntry[1] as Record<string, string>)
        : {};

    const status = meta.status ?? "READY";
    const prepMinutes = parseOptionalNumber(meta.prep_minutes) ?? 15;
    const createdAt = meta.created_at ? new Date(meta.created_at) : new Date(nowMs);
    const acceptedAt = meta.accepted_at ? new Date(meta.accepted_at) : null;
    const restLat = parseOptionalNumber(meta.rest_lat);
    const restLng = parseOptionalNumber(meta.rest_lng);
    const dropLat = parseOptionalNumber(meta.drop_lat);
    const dropLng = parseOptionalNumber(meta.drop_lng);

    const eta = computeEta({
      status,
      prepMinutes,
      acceptedAt,
      createdAt,
      restaurantCoords:
        restLat !== null && restLng !== null ? { lat: restLat, lng: restLng } : null,
      dropCoords: dropLat !== null && dropLng !== null ? { lat: dropLat, lng: dropLng } : null,
      riderCoords: { lat, lng },
      now: new Date(nowMs),
    });

    await hooks.onLocationUpdated(orderId, {
      rider_id: riderId,
      lat,
      lng,
      ts,
      eta,
    });
  }
}

export async function getRiderOffers(
  pool: pg.Pool,
  riderId: string,
): Promise<Array<{ offer_id: string; order_id: string }>> {
  return findPendingOffersForRider(pool, riderId);
}

export interface AcceptOfferResult {
  offer_id: string;
  order_id: string;
  status: "ACCEPTED";
  rider_id: string;
  repeat: boolean;
}

export async function acceptOffer(
  pool: pg.Pool,
  riderId: string,
  offerId: string,
  hooks: RiderHooks = {},
): Promise<AcceptOfferResult> {
  const offerRef = await findOfferOrderId(pool, offerId);
  if (!offerRef) {
    throw new AppError(404, "OFFER_NOT_FOUND", "Offer not found");
  }
  if (offerRef.rider_id !== riderId) {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this offer");
  }

  const txResult = await withTransaction(pool, async (client) => {
    // Lock sequence in every transaction: order -> offer -> rider.
    const order = await lockOrderById(client, offerRef.order_id);
    if (!order) {
      throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    }

    const offer = await lockOfferById(client, offerId);
    if (!offer) {
      throw new AppError(404, "OFFER_NOT_FOUND", "Offer not found");
    }
    if (offer.rider_id !== riderId) {
      throw new AppError(403, "FORBIDDEN", "You do not have access to this offer");
    }

    // Repeat accept by the same rider returns 200 idempotently.
    if (offer.status === "ACCEPTED" && order.rider_id === riderId) {
      return {
        offer_id: offer.id,
        order_id: order.id,
        status: "ACCEPTED" as const,
        rider_id: riderId,
        repeat: true,
        order: serializeOrder(order),
        restaurantLat: null,
        restaurantLng: null,
      };
    }

    if (offer.status === "EXPIRED" || (offer.status === "PENDING" && !offer.is_valid)) {
      throw new AppError(409, "OFFER_EXPIRED", "Offer has expired");
    }

    if (offer.status !== "PENDING") {
      throw new AppError(409, "OFFER_CONFLICT", `Offer is no longer pending (${offer.status})`);
    }

    if (order.status !== "READY" || order.rider_id !== null) {
      throw new AppError(409, "ORDER_NOT_AVAILABLE", "Order is no longer available for assignment");
    }

    const offerUpdated = await markOfferAccepted(client, offer.id, riderId);
    if (!offerUpdated) {
      throw new AppError(409, "OFFER_EXPIRED", "Offer has expired");
    }

    const orderAssigned = await assignOrderToRider(client, order.id, riderId);
    if (!orderAssigned) {
      throw new AppError(409, "ORDER_NOT_AVAILABLE", "Order is no longer available for assignment");
    }

    await insertOrderEvent(client, order.id, "OFFER_ACCEPTED", riderId, {
      offer_id: offer.id,
    });

    const restaurant = await getUserCoords(client, order.restaurant_id);
    const assignedOrder: OrderDto = serializeOrder({
      ...order,
      rider_id: riderId,
    });

    return {
      offer_id: offer.id,
      order_id: order.id,
      status: "ACCEPTED" as const,
      rider_id: riderId,
      repeat: false,
      order: assignedOrder,
      restaurantLat: restaurant?.lat ?? null,
      restaurantLng: restaurant?.lng ?? null,
    };
  });

  if (!txResult.repeat && hooks.onOrderAssigned) {
    await hooks.onOrderAssigned(txResult.order, txResult.restaurantLat, txResult.restaurantLng);
  }

  return {
    offer_id: txResult.offer_id,
    order_id: txResult.order_id,
    status: txResult.status,
    rider_id: txResult.rider_id,
    repeat: txResult.repeat,
  };
}
