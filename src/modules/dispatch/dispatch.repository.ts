import crypto from "node:crypto";
import type pg from "pg";
import { insertOrderEvent, lockOrderById } from "../orders/orders.repository.js";

export interface DispatchOrderContext {
  id: string;
  restaurant_id: string;
  status: string;
  rider_id: string | null;
  restaurant_lat: number | null;
  restaurant_lng: number | null;
}

export async function getDispatchOrderContext(
  pool: pg.Pool,
  orderId: string,
): Promise<DispatchOrderContext | null> {
  const res = await pool.query<DispatchOrderContext>(
    `SELECT o.id, o.restaurant_id, o.status, o.rider_id,
            u.lat AS restaurant_lat, u.lng AS restaurant_lng
     FROM orders o
     JOIN users u ON u.id = o.restaurant_id
     WHERE o.id = $1`,
    [orderId],
  );
  return res.rows[0] ?? null;
}

export async function getCooldownRiderIds(
  pool: pg.Pool,
  orderId: string,
): Promise<Set<string>> {
  const res = await pool.query<{ rider_id: string }>(
    `SELECT DISTINCT rider_id
     FROM offers
     WHERE order_id = $1
       AND status = 'EXPIRED'
       AND expires_at > clock_timestamp() - interval '2 minutes'`,
    [orderId],
  );
  return new Set(res.rows.map((row) => row.rider_id));
}

export async function getBatchCandidateRiderIds(
  pool: pg.Pool,
  restaurantId: string,
): Promise<Set<string>> {
  // Batching (B2): prefer riders already collecting from the same restaurant.
  const res = await pool.query<{ rider_id: string }>(
    `SELECT DISTINCT rider_id
     FROM orders
     WHERE restaurant_id = $1
       AND status = 'READY'
       AND rider_id IS NOT NULL
     UNION
     SELECT DISTINCT f.rider_id
     FROM offers f
     JOIN orders o ON o.id = f.order_id
     WHERE o.restaurant_id = $1
       AND o.status = 'READY'
       AND f.status = 'PENDING'
       AND f.expires_at > clock_timestamp()`,
    [restaurantId],
  );
  return new Set(res.rows.map((row) => row.rider_id));
}

export async function hasActivePendingOffer(
  pool: pg.Pool,
  orderId: string,
): Promise<boolean> {
  const res = await pool.query<{ id: string }>(
    `SELECT id FROM offers WHERE order_id = $1 AND status = 'PENDING'`,
    [orderId],
  );
  return (res.rowCount ?? 0) > 0;
}

export interface TryReserveOutcome {
  status: "created" | "order_unavailable" | "rider_full";
  offerId?: string;
  expiresAt?: string;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: unknown }).code === "23505"
  );
}

export async function tryCreateOfferTx(
  pool: pg.Pool,
  orderId: string,
  riderId: string,
  ttlSeconds: number,
): Promise<TryReserveOutcome> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Lock sequence in every transaction: order -> offer -> rider.
    const order = await lockOrderById(client, orderId);
    if (!order || order.status !== "READY" || order.rider_id !== null) {
      await client.query("ROLLBACK");
      return { status: "order_unavailable" };
    }

    const pending = await client.query<{ id: string }>(
      `SELECT id FROM offers WHERE order_id = $1 AND status = 'PENDING' FOR UPDATE`,
      [orderId],
    );
    if ((pending.rowCount ?? 0) > 0) {
      await client.query("ROLLBACK");
      return { status: "order_unavailable" };
    }

    const reserved = await client.query<{ user_id: string }>(
      `UPDATE riders
       SET load = load + 1
       WHERE user_id = $1 AND load < capacity
       RETURNING user_id`,
      [riderId],
    );
    if ((reserved.rowCount ?? 0) === 0) {
      await client.query("ROLLBACK");
      return { status: "rider_full" };
    }

    const offerId = crypto.randomUUID();
    const inserted = await client.query<{ id: string; expires_at: Date }>(
      `INSERT INTO offers (id, order_id, rider_id, status, expires_at)
       VALUES ($1, $2, $3, 'PENDING', clock_timestamp() + make_interval(secs => $4))
       RETURNING id, expires_at`,
      [offerId, orderId, riderId, ttlSeconds],
    );

    const offerRow = inserted.rows[0];
    if (!offerRow) {
      throw new Error("Failed to insert offer");
    }

    await insertOrderEvent(client, orderId, "OFFER_CREATED", null, {
      offer_id: offerRow.id,
      rider_id: riderId,
      expires_at: offerRow.expires_at.toISOString(),
    });

    await client.query("COMMIT");
    return {
      status: "created",
      offerId: offerRow.id,
      expiresAt: offerRow.expires_at.toISOString(),
    };
  } catch (err) {
    await client.query("ROLLBACK");
    if (isUniqueViolation(err)) {
      return { status: "order_unavailable" };
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function markOfferExpired(client: pg.PoolClient, offerId: string): Promise<void> {
  await client.query(
    `UPDATE offers
     SET status = 'EXPIRED', responded_at = clock_timestamp()
     WHERE id = $1`,
    [offerId],
  );
}

export async function findOverdueOfferIds(pool: pg.Pool): Promise<string[]> {
  const res = await pool.query<{ id: string }>(
    `SELECT id
     FROM offers
     WHERE status = 'PENDING' AND expires_at <= clock_timestamp()
     ORDER BY expires_at ASC
     LIMIT 200`,
  );
  return res.rows.map((row) => row.id);
}

export async function findUnassignedReadyOrderIds(pool: pg.Pool): Promise<string[]> {
  const res = await pool.query<{ id: string }>(
    `SELECT o.id
     FROM orders o
     WHERE o.status = 'READY'
       AND o.rider_id IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM offers f
         WHERE f.order_id = o.id AND f.status = 'PENDING'
       )
     ORDER BY o.ready_at ASC NULLS FIRST
     LIMIT 200`,
  );
  return res.rows.map((row) => row.id);
}

export interface ActiveAssignedOrderMeta {
  id: string;
  rider_id: string;
  status: string;
  prep_minutes: number;
  created_at: Date;
  accepted_at: Date | null;
  drop_lat: number | null;
  drop_lng: number | null;
  rest_lat: number | null;
  rest_lng: number | null;
}

export async function findActiveAssignedOrdersForHydration(
  pool: pg.Pool,
): Promise<ActiveAssignedOrderMeta[]> {
  const res = await pool.query<ActiveAssignedOrderMeta>(
    `SELECT o.id, o.rider_id, o.status, o.prep_minutes, o.created_at, o.accepted_at,
            o.drop_lat, o.drop_lng, u.lat AS rest_lat, u.lng AS rest_lng
     FROM orders o
     JOIN users u ON u.id = o.restaurant_id
     WHERE o.rider_id IS NOT NULL
       AND o.status IN ('READY', 'PICKED_UP')`,
  );
  return res.rows;
}
