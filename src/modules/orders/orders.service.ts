import crypto from "node:crypto";
import type pg from "pg";
import { withTransaction } from "../../shared/db.js";
import { AppError } from "../../shared/errors.js";
import {
  serializeOrder,
  type AuthUser,
  type OrderDto,
  type OrderItem,
  type OrderStatus,
} from "../../shared/types.js";
import {
  attachOrderToIdempotencyKey,
  cancelPendingOfferForOrder,
  claimIdempotencyKey,
  decrementRiderLoad,
  findOrderById,
  getUserCoords,
  insertOrder,
  insertOrderEvent,
  listOrdersForActor,
  listRestaurantUsers,
  lockIdempotencyKey,
  lockOrderById,
  updateOrderStatusRow,
  type RestaurantDirectoryRow,
} from "./orders.repository.js";
import { canReadOrder, validateStatusTransition } from "./stateMachine.js";

export interface OrderHooks {
  onStatusChanged?: (order: OrderDto, previousStatus: OrderStatus | null) => Promise<void>;
  onOrderReady?: (orderId: string) => Promise<void>;
  onRiderFreed?: (riderId: string, orderId: string) => Promise<void>;
}

export interface CreateOrderInput {
  restaurant_id: string;
  items: OrderItem[];
  drop?: {
    lat: number;
    lng: number;
  };
  prep_minutes?: number;
}

function hashOrderRequest(input: CreateOrderInput): string {
  const canonical = JSON.stringify({
    restaurant_id: input.restaurant_id,
    items: input.items.map((item) => ({
      name: item.name,
      qty: item.qty,
      price: item.price,
    })),
    drop: input.drop ? { lat: input.drop.lat, lng: input.drop.lng } : null,
    prep_minutes: input.prep_minutes ?? 15,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function computeTotalPaise(items: OrderItem[]): number {
  let total = 0;
  for (const item of items) {
    const line = item.qty * item.price;
    if (!Number.isSafeInteger(line) || line <= 0) {
      throw new AppError(400, "VALIDATION_ERROR", "Order item total must be a positive integer");
    }
    total += line;
    if (!Number.isSafeInteger(total)) {
      throw new AppError(400, "VALIDATION_ERROR", "Order total exceeds safe integer range");
    }
  }
  return total;
}

export async function createOrder(
  pool: pg.Pool,
  actor: AuthUser,
  idempotencyKey: string,
  input: CreateOrderInput,
  hooks: OrderHooks = {},
): Promise<{ order: OrderDto; replay: boolean }> {
  const requestHash = hashOrderRequest(input);
  const total = computeTotalPaise(input.items);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const outcome = await withTransaction(pool, async (client) => {
      const won = await claimIdempotencyKey(client, actor.id, idempotencyKey, requestHash);
      if (!won) {
        const existingKey = await lockIdempotencyKey(client, actor.id, idempotencyKey);
        if (!existingKey) {
          return { retry: true as const };
        }
        if (existingKey.request_hash !== requestHash) {
          throw new AppError(
            422,
            "IDEMPOTENCY_CONFLICT",
            "Idempotency-Key was already used with a different request body",
          );
        }
        if (!existingKey.order_id) {
          return { retry: true as const };
        }
        const existingOrder = await findOrderById(client, existingKey.order_id);
        if (!existingOrder) {
          throw new AppError(404, "ORDER_NOT_FOUND", "Original order for this key was not found");
        }
        return {
          retry: false as const,
          replay: true,
          order: serializeOrder(existingOrder),
        };
      }

      const restaurant = await getUserCoords(client, input.restaurant_id);
      if (!restaurant || restaurant.role !== "restaurant") {
        throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant not found");
      }

      let dropLat = input.drop?.lat ?? null;
      let dropLng = input.drop?.lng ?? null;
      if (dropLat === null || dropLng === null) {
        const customer = await getUserCoords(client, actor.id);
        dropLat = customer?.lat ?? null;
        dropLng = customer?.lng ?? null;
      }

      const orderRow = await insertOrder(client, {
        id: crypto.randomUUID(),
        customerId: actor.id,
        restaurantId: input.restaurant_id,
        total,
        items: input.items,
        dropLat,
        dropLng,
        prepMinutes: input.prep_minutes ?? 15,
      });

      await attachOrderToIdempotencyKey(client, actor.id, idempotencyKey, orderRow.id);
      await insertOrderEvent(client, orderRow.id, "ORDER_PLACED", actor.id, {
        total,
      });

      return {
        retry: false as const,
        replay: false,
        order: serializeOrder(orderRow),
      };
    });

    if (outcome.retry) {
      continue;
    }

    if (!outcome.replay && hooks.onStatusChanged) {
      await hooks.onStatusChanged(outcome.order, null);
    }

    return { order: outcome.order, replay: outcome.replay };
  }

  throw new AppError(409, "IDEMPOTENCY_CONFLICT", "Concurrent order creation conflicted; please retry");
}

export async function getOrderForActor(
  pool: pg.Pool,
  orderId: string,
  actor: AuthUser,
): Promise<OrderDto> {
  const order = await findOrderById(pool, orderId);
  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
  }
  if (!canReadOrder(order, actor)) {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this order.");
  }
  return serializeOrder(order);
}

export async function listOrders(
  pool: pg.Pool,
  actor: AuthUser,
): Promise<OrderDto[]> {
  const rows = await listOrdersForActor(pool, actor.id, actor.role, 50);
  return rows.map(serializeOrder);
}

export async function listRestaurants(pool: pg.Pool): Promise<RestaurantDirectoryRow[]> {
  return listRestaurantUsers(pool, 100);
}

export async function transitionOrderStatus(
  pool: pg.Pool,
  orderId: string,
  nextStatus: OrderStatus,
  actor: AuthUser,
  hooks: OrderHooks = {},
): Promise<OrderDto> {
  const txResult = await withTransaction(pool, async (client) => {
    // Lock sequence in every transaction: order -> offer -> rider.
    const order = await lockOrderById(client, orderId);
    if (!order) {
      throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    }

    const decision = validateStatusTransition(order, nextStatus, actor);
    const previousStatus = order.status;
    let freedRiderId: string | null = null;
    let cancelledOfferId: string | null = null;

    if (decision.freesOfferOrRider) {
      const cancelledOffer = await cancelPendingOfferForOrder(client, order.id);
      if (cancelledOffer) {
        cancelledOfferId = cancelledOffer.id;
        freedRiderId = cancelledOffer.rider_id;
      } else if (order.rider_id) {
        freedRiderId = order.rider_id;
      }
    } else if (decision.freesAssignedRider && order.rider_id) {
      freedRiderId = order.rider_id;
    }

    const updated = await updateOrderStatusRow(
      client,
      order.id,
      decision.nextStatus,
      decision.setsRefundRequired,
    );

    if (freedRiderId) {
      await decrementRiderLoad(client, freedRiderId);
    }

    await insertOrderEvent(client, order.id, `ORDER_${decision.nextStatus}`, actor.id, {
      from: previousStatus,
      to: decision.nextStatus,
      refund_required: updated.refund_required,
      ...(cancelledOfferId ? { cancelled_offer_id: cancelledOfferId } : {}),
    });

    return {
      order: serializeOrder(updated),
      previousStatus,
      releasedAssignedRiderId:
        order.rider_id && (decision.freesAssignedRider || decision.freesOfferOrRider)
          ? order.rider_id
          : null,
    };
  });

  // Side effects run strictly after COMMIT.
  if (txResult.releasedAssignedRiderId && hooks.onRiderFreed) {
    await hooks.onRiderFreed(txResult.releasedAssignedRiderId, txResult.order.id);
  }
  if (hooks.onStatusChanged) {
    await hooks.onStatusChanged(txResult.order, txResult.previousStatus);
  }
  if (txResult.order.status === "READY" && hooks.onOrderReady) {
    await hooks.onOrderReady(txResult.order.id);
  }

  return txResult.order;
}
