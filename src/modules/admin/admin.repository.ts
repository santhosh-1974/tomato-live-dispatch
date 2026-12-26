import type pg from "pg";
import type { OrderStatus, PaymentStatus } from "../../shared/types.js";

export interface ActiveOrderOverviewRow {
  id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  created_at: Date;
  ready_at: Date | null;
  pending_offer_id: string | null;
  pending_offer_rider_id: string | null;
  pending_offer_expires_at: Date | null;
}

export async function listActiveOrdersWithPendingOffer(
  pool: pg.Pool,
): Promise<ActiveOrderOverviewRow[]> {
  const res = await pool.query<ActiveOrderOverviewRow>(
    `SELECT o.id,
            o.status,
            o.payment_status,
            o.customer_id,
            o.restaurant_id,
            o.rider_id,
            o.created_at,
            o.ready_at,
            f.id AS pending_offer_id,
            f.rider_id AS pending_offer_rider_id,
            f.expires_at AS pending_offer_expires_at
     FROM orders o
     LEFT JOIN offers f
       ON f.order_id = o.id
      AND f.status = 'PENDING'
     WHERE o.status NOT IN ('DELIVERED', 'CANCELLED')
     ORDER BY o.created_at ASC
     LIMIT 500`,
  );
  return res.rows;
}
