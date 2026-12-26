import type pg from "pg";
import type { OrderRow } from "../../shared/types.js";
import { ORDER_COLUMNS } from "../orders/orders.repository.js";

export interface OfferDelayStats {
  order_id: string;
  expired_count: number;
  pending_count: number;
  accepted_at: Date | null;
}

export async function getOfferStatsForOrders(
  pool: pg.Pool,
  orderIds: string[],
): Promise<Map<string, OfferDelayStats>> {
  if (orderIds.length === 0) {
    return new Map();
  }

  const res = await pool.query<{
    order_id: string;
    expired_count: string;
    pending_count: string;
    accepted_at: Date | null;
  }>(
    `SELECT order_id,
            COUNT(*) FILTER (WHERE status = 'EXPIRED') AS expired_count,
            COUNT(*) FILTER (WHERE status = 'PENDING') AS pending_count,
            MAX(responded_at) FILTER (WHERE status = 'ACCEPTED') AS accepted_at
     FROM offers
     WHERE order_id = ANY($1::uuid[])
     GROUP BY order_id`,
    [orderIds],
  );

  const map = new Map<string, OfferDelayStats>();
  for (const row of res.rows) {
    map.set(row.order_id, {
      order_id: row.order_id,
      expired_count: Number(row.expired_count),
      pending_count: Number(row.pending_count),
      accepted_at: row.accepted_at,
    });
  }
  return map;
}

export async function listActiveOrdersForDelayCheck(pool: pg.Pool): Promise<OrderRow[]> {
  const res = await pool.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS}
     FROM orders
     WHERE status NOT IN ('DELIVERED', 'CANCELLED')
     ORDER BY created_at ASC
     LIMIT 500`,
  );
  return res.rows;
}

export async function getUsersCoordsByIds(
  pool: pg.Pool,
  userIds: string[],
): Promise<Map<string, { lat: number; lng: number }>> {
  const map = new Map<string, { lat: number; lng: number }>();
  if (userIds.length === 0) {
    return map;
  }
  const res = await pool.query<{ id: string; lat: number | null; lng: number | null }>(
    `SELECT id, lat, lng FROM users WHERE id = ANY($1::uuid[])`,
    [userIds],
  );
  for (const row of res.rows) {
    if (row.lat !== null && row.lng !== null) {
      map.set(row.id, { lat: row.lat, lng: row.lng });
    }
  }
  return map;
}

export async function findCustomerOrder(
  pool: pg.Pool,
  orderId: string,
  customerId: string,
): Promise<{ found: boolean; owned: boolean; order: OrderRow | null }> {
  const res = await pool.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1`,
    [orderId],
  );
  const row = res.rows[0];
  if (!row) {
    return { found: false, owned: false, order: null };
  }
  if (row.customer_id !== customerId) {
    return { found: true, owned: false, order: null };
  }
  return { found: true, owned: true, order: row };
}
