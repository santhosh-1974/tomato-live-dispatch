import type pg from "pg";
import type { OrderItem, OrderRow, OrderStatus, UserRole } from "../../shared/types.js";

export const ORDER_COLUMNS = `
  id, customer_id, restaurant_id, rider_id, status, payment_status, total,
  items, drop_lat, drop_lng, prep_minutes, refund_required,
  created_at, accepted_at, ready_at, picked_up_at, delivered_at, cancelled_at
`;

export interface InsertOrderInput {
  id: string;
  customerId: string;
  restaurantId: string;
  total: number;
  items: OrderItem[];
  dropLat: number | null;
  dropLng: number | null;
  prepMinutes: number;
}

export async function findOrderById(
  db: pg.Pool | pg.PoolClient,
  orderId: string,
): Promise<OrderRow | null> {
  const result = await db.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1`,
    [orderId],
  );
  return result.rows[0] ?? null;
}

export async function lockOrderById(
  client: pg.PoolClient,
  orderId: string,
): Promise<OrderRow | null> {
  const result = await client.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  return result.rows[0] ?? null;
}

export async function listOrdersForActor(
  db: pg.Pool | pg.PoolClient,
  actorId: string,
  role: UserRole,
  limit = 50,
): Promise<OrderRow[]> {
  if (role === "admin") {
    const res = await db.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM orders ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );
    return res.rows;
  }
  if (role === "customer") {
    const res = await db.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [actorId, limit],
    );
    return res.rows;
  }
  if (role === "restaurant") {
    const res = await db.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM orders WHERE restaurant_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [actorId, limit],
    );
    return res.rows;
  }
  const res = await db.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM orders WHERE rider_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [actorId, limit],
  );
  return res.rows;
}

export async function claimIdempotencyKey(
  client: pg.PoolClient,
  customerId: string,
  key: string,
  requestHash: string,
): Promise<boolean> {
  const res = await client.query<{ customer_id: string }>(
    `INSERT INTO idempotency_keys (customer_id, key, request_hash)
     VALUES ($1, $2, $3)
     ON CONFLICT (customer_id, key) DO NOTHING
     RETURNING customer_id`,
    [customerId, key, requestHash],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function lockIdempotencyKey(
  client: pg.PoolClient,
  customerId: string,
  key: string,
): Promise<{ request_hash: string; order_id: string | null } | null> {
  const res = await client.query<{ request_hash: string; order_id: string | null }>(
    `SELECT request_hash, order_id
     FROM idempotency_keys
     WHERE customer_id = $1 AND key = $2
     FOR UPDATE`,
    [customerId, key],
  );
  return res.rows[0] ?? null;
}

export async function attachOrderToIdempotencyKey(
  client: pg.PoolClient,
  customerId: string,
  key: string,
  orderId: string,
): Promise<void> {
  await client.query(
    `UPDATE idempotency_keys
     SET order_id = $3
     WHERE customer_id = $1 AND key = $2`,
    [customerId, key, orderId],
  );
}

export async function insertOrder(client: pg.PoolClient, input: InsertOrderInput): Promise<OrderRow> {
  const res = await client.query<OrderRow>(
    `INSERT INTO orders (
       id, customer_id, restaurant_id, status, payment_status,
       total, items, drop_lat, drop_lng, prep_minutes
     )
     VALUES ($1, $2, $3, 'PLACED', 'PENDING', $4, $5::jsonb, $6, $7, $8)
     RETURNING ${ORDER_COLUMNS}`,
    [
      input.id,
      input.customerId,
      input.restaurantId,
      input.total,
      JSON.stringify(input.items),
      input.dropLat,
      input.dropLng,
      input.prepMinutes,
    ],
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error("Failed to insert order");
  }
  return row;
}

export async function updateOrderStatusRow(
  client: pg.PoolClient,
  orderId: string,
  nextStatus: OrderStatus,
  refundRequired: boolean,
): Promise<OrderRow> {
  let timestampClause = "";
  if (nextStatus === "ACCEPTED") {
    timestampClause = ", accepted_at = clock_timestamp()";
  } else if (nextStatus === "READY") {
    timestampClause = ", ready_at = clock_timestamp()";
  } else if (nextStatus === "PICKED_UP") {
    timestampClause = ", picked_up_at = clock_timestamp()";
  } else if (nextStatus === "DELIVERED") {
    timestampClause = ", delivered_at = clock_timestamp()";
  } else if (nextStatus === "CANCELLED") {
    timestampClause = ", cancelled_at = clock_timestamp()";
  }

  const res = await client.query<OrderRow>(
    `UPDATE orders
     SET status = $2,
         refund_required = CASE WHEN $3 THEN true ELSE refund_required END
         ${timestampClause}
     WHERE id = $1
     RETURNING ${ORDER_COLUMNS}`,
    [orderId, nextStatus, refundRequired],
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error("Failed to update order status");
  }
  return row;
}

export async function cancelPendingOfferForOrder(
  client: pg.PoolClient,
  orderId: string,
): Promise<{ id: string; rider_id: string } | null> {
  const locked = await client.query<{ id: string; rider_id: string }>(
    `SELECT id, rider_id
     FROM offers
     WHERE order_id = $1 AND status = 'PENDING'
     FOR UPDATE`,
    [orderId],
  );
  const offer = locked.rows[0];
  if (!offer) {
    return null;
  }
  await client.query(
    `UPDATE offers
     SET status = 'CANCELLED', responded_at = clock_timestamp()
     WHERE id = $1`,
    [offer.id],
  );
  return offer;
}

export async function decrementRiderLoad(
  client: pg.PoolClient,
  riderId: string,
): Promise<void> {
  const res = await client.query<{ user_id: string }>(
    `UPDATE riders
     SET load = load - 1
     WHERE user_id = $1 AND load > 0
     RETURNING user_id`,
    [riderId],
  );
  if ((res.rowCount ?? 0) === 0) {
    throw new Error(`Rider capacity underflow prevented for rider ${riderId}`);
  }
}

export async function insertOrderEvent(
  client: pg.PoolClient,
  orderId: string,
  type: string,
  actorId: string | null,
  data: Record<string, unknown> = {},
): Promise<void> {
  await client.query(
    `INSERT INTO order_events (order_id, type, actor_id, data)
     VALUES ($1, $2, $3, $4::jsonb)`,
    [orderId, type, actorId, JSON.stringify(data)],
  );
}

export interface OrderEventRow {
  id: string;
  order_id: string;
  type: string;
  actor_id: string | null;
  data: Record<string, unknown>;
  created_at: Date;
}

export async function getOrderTimeline(
  db: pg.Pool | pg.PoolClient,
  orderId: string,
): Promise<OrderEventRow[]> {
  const res = await db.query<OrderEventRow>(
    `SELECT id, order_id, type, actor_id, data, created_at
     FROM order_events
     WHERE order_id = $1
     ORDER BY id ASC`,
    [orderId],
  );
  return res.rows;
}

export async function getLatestOrderForCustomer(
  db: pg.Pool | pg.PoolClient,
  customerId: string,
): Promise<OrderRow | null> {
  const res = await db.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS}
     FROM orders
     WHERE customer_id = $1
     ORDER BY created_at DESC
     LIMIT 1`,
    [customerId],
  );
  return res.rows[0] ?? null;
}

export async function getUserCoords(
  db: pg.Pool | pg.PoolClient,
  userId: string,
): Promise<{ lat: number | null; lng: number | null; role: string } | null> {
  const res = await db.query<{ lat: number | null; lng: number | null; role: string }>(
    `SELECT lat, lng, role FROM users WHERE id = $1`,
    [userId],
  );
  return res.rows[0] ?? null;
}

export interface RestaurantDirectoryRow {
  id: string;
  name: string;
  lat: number | null;
  lng: number | null;
}

export async function listRestaurantUsers(
  db: pg.Pool | pg.PoolClient,
  limit = 100,
): Promise<RestaurantDirectoryRow[]> {
  const res = await db.query<RestaurantDirectoryRow>(
    `SELECT id, name, lat, lng
     FROM users
     WHERE role = 'restaurant'
     ORDER BY name ASC, created_at ASC
     LIMIT $1`,
    [limit],
  );
  return res.rows;
}
