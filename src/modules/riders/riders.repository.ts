import type pg from "pg";
import type { OfferStatus } from "../../shared/types.js";

export interface OfferRow {
  id: string;
  order_id: string;
  rider_id: string;
  status: OfferStatus;
  created_at: Date;
  expires_at: Date;
  responded_at: Date | null;
  is_valid?: boolean;
}

export async function findPendingOffersForRider(
  db: pg.Pool | pg.PoolClient,
  riderId: string,
): Promise<Array<{ offer_id: string; order_id: string }>> {
  const res = await db.query<{ offer_id: string; order_id: string }>(
    `SELECT id AS offer_id, order_id
     FROM offers
     WHERE rider_id = $1
       AND status = 'PENDING'
       AND expires_at > clock_timestamp()
     ORDER BY created_at ASC`,
    [riderId],
  );
  return res.rows;
}

export async function findOfferOrderId(
  db: pg.Pool | pg.PoolClient,
  offerId: string,
): Promise<{ id: string; order_id: string; rider_id: string } | null> {
  const res = await db.query<{ id: string; order_id: string; rider_id: string }>(
    `SELECT id, order_id, rider_id
     FROM offers
     WHERE id = $1`,
    [offerId],
  );
  return res.rows[0] ?? null;
}

export async function lockOfferById(
  client: pg.PoolClient,
  offerId: string,
): Promise<OfferRow | null> {
  const res = await client.query<OfferRow>(
    `SELECT id, order_id, rider_id, status, created_at, expires_at, responded_at,
            (expires_at > clock_timestamp()) AS is_valid
     FROM offers
     WHERE id = $1
     FOR UPDATE`,
    [offerId],
  );
  return res.rows[0] ?? null;
}

export async function markOfferAccepted(
  client: pg.PoolClient,
  offerId: string,
  riderId: string,
): Promise<boolean> {
  const res = await client.query<{ id: string }>(
    `UPDATE offers
     SET status = 'ACCEPTED', responded_at = clock_timestamp()
     WHERE id = $1
       AND status = 'PENDING'
       AND rider_id = $2
       AND expires_at > clock_timestamp()
     RETURNING id`,
    [offerId, riderId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function assignOrderToRider(
  client: pg.PoolClient,
  orderId: string,
  riderId: string,
): Promise<boolean> {
  const res = await client.query<{ id: string }>(
    `UPDATE orders
     SET rider_id = $2
     WHERE id = $1
       AND status = 'READY'
       AND rider_id IS NULL
     RETURNING id`,
    [orderId, riderId],
  );
  return (res.rowCount ?? 0) > 0;
}
