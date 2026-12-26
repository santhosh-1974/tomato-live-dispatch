import type pg from "pg";
import type { OrderRow } from "../../shared/types.js";
import { ORDER_COLUMNS } from "../orders/orders.repository.js";

export async function insertPaymentEventIfNew(
  client: pg.PoolClient,
  eventId: string,
  orderId: string,
  type: string,
  amount: number,
): Promise<boolean> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO payment_events (id, order_id, type, amount)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING
     RETURNING id`,
    [eventId, orderId, type, amount],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function markOrderPaid(
  client: pg.PoolClient,
  orderId: string,
  refundRequired: boolean,
): Promise<OrderRow> {
  const res = await client.query<OrderRow>(
    `UPDATE orders
     SET payment_status = 'PAID',
         refund_required = CASE WHEN $2 THEN true ELSE refund_required END
     WHERE id = $1
     RETURNING ${ORDER_COLUMNS}`,
    [orderId, refundRequired],
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error("Failed to mark order paid");
  }
  return row;
}
