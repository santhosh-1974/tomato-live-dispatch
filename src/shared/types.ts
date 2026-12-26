export type UserRole = "customer" | "restaurant" | "rider" | "admin";

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "READY"
  | "PICKED_UP"
  | "DELIVERED"
  | "CANCELLED";

export type PaymentStatus = "PENDING" | "PAID";

export type OfferStatus = "PENDING" | "ACCEPTED" | "EXPIRED" | "CANCELLED";

export type DelayReason =
  | "PAYMENT_PENDING"
  | "RESTAURANT_SLOW"
  | "NO_RIDER_AVAILABLE"
  | "OFFERS_TIMING_OUT"
  | "RIDER_OFFLINE"
  | "RIDER_SLOW"
  | "NOT_DELAYED";

export interface AuthUser {
  id: string;
  role: UserRole;
}

export interface OrderItem {
  name: string;
  qty: number;
  price: number;
}

export interface OrderRow {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total: number;
  items: OrderItem[];
  drop_lat: number | null;
  drop_lng: number | null;
  prep_minutes: number;
  refund_required: boolean;
  created_at: Date;
  accepted_at: Date | null;
  ready_at: Date | null;
  picked_up_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
}

export interface OrderDto {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total: number;
  items: OrderItem[];
  drop_lat: number | null;
  drop_lng: number | null;
  prep_minutes: number;
  refund_required: boolean;
  created_at: string;
  accepted_at: string | null;
  ready_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
}

export function serializeOrder(row: OrderRow): OrderDto {
  return {
    id: row.id,
    customer_id: row.customer_id,
    restaurant_id: row.restaurant_id,
    rider_id: row.rider_id,
    status: row.status,
    payment_status: row.payment_status,
    total: row.total,
    items: row.items,
    drop_lat: row.drop_lat,
    drop_lng: row.drop_lng,
    prep_minutes: row.prep_minutes,
    refund_required: row.refund_required,
    created_at: row.created_at.toISOString(),
    accepted_at: row.accepted_at ? row.accepted_at.toISOString() : null,
    ready_at: row.ready_at ? row.ready_at.toISOString() : null,
    picked_up_at: row.picked_up_at ? row.picked_up_at.toISOString() : null,
    delivered_at: row.delivered_at ? row.delivered_at.toISOString() : null,
    cancelled_at: row.cancelled_at ? row.cancelled_at.toISOString() : null,
  };
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      rawBody?: Buffer;
    }
  }
}
