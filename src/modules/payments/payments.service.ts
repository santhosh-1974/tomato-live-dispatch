import crypto from "node:crypto";
import type pg from "pg";
import { withTransaction } from "../../shared/db.js";
import { AppError } from "../../shared/errors.js";
import { serializeOrder, type OrderDto } from "../../shared/types.js";
import { insertOrderEvent, lockOrderById } from "../orders/orders.repository.js";
import { insertPaymentEventIfNew, markOrderPaid } from "./payments.repository.js";

const MAX_TIMESTAMP_SKEW_SECONDS = 300;

export interface ParsedSignature {
  timestamp: number;
  v1: string;
}

export interface PaymentWebhookPayload {
  id: string;
  type: "payment.succeeded";
  data: {
    order_id: string;
    amount: number;
  };
}

export interface PaymentHooks {
  onPaymentConfirmed?: (order: OrderDto) => Promise<void>;
}

export function parseSignatureHeader(header: string | undefined): ParsedSignature {
  if (!header) {
    throw new AppError(400, "INVALID_SIGNATURE", "Missing X-Signature header");
  }
  const parts = header.split(",").map((part) => part.trim());
  let tValue: string | undefined;
  let v1Value: string | undefined;

  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key === "t") {
      tValue = val;
    } else if (key === "v1") {
      v1Value = val;
    }
  }

  if (!tValue || !/^\d+$/.test(tValue) || !v1Value || !/^[0-9a-f]{64}$/i.test(v1Value)) {
    throw new AppError(400, "INVALID_SIGNATURE", "Malformed X-Signature header");
  }

  const timestamp = Number(tValue);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    throw new AppError(400, "INVALID_SIGNATURE", "Invalid signature timestamp");
  }

  return { timestamp, v1: v1Value.toLowerCase() };
}

export function verifyWebhookSignature(
  rawBody: Buffer,
  header: string | undefined,
  secret: string | undefined,
  nowUnixSeconds: number = Math.floor(Date.now() / 1000),
): void {
  if (!secret) {
    throw new AppError(503, "WEBHOOK_NOT_CONFIGURED", "Payment webhook secret is not configured");
  }

  const parsed = parseSignatureHeader(header);
  if (Math.abs(nowUnixSeconds - parsed.timestamp) > MAX_TIMESTAMP_SKEW_SECONDS) {
    throw new AppError(400, "STALE_WEBHOOK", "Webhook timestamp is outside the allowed 300s window");
  }

  const signedPayload = `${parsed.timestamp}.${rawBody.toString("utf8")}`;
  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(signedPayload)
    .digest("hex")
    .toLowerCase();

  const receivedBuf = Buffer.from(parsed.v1, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (receivedBuf.length !== expectedBuf.length) {
    throw new AppError(401, "INVALID_SIGNATURE", "Invalid webhook signature");
  }

  if (!crypto.timingSafeEqual(receivedBuf, expectedBuf)) {
    throw new AppError(401, "INVALID_SIGNATURE", "Invalid webhook signature");
  }
}

export type WebhookProcessResult =
  | { duplicate: true }
  | { duplicate: false; order_id: string; payment_status: "PAID" };

export async function processPaymentWebhook(
  pool: pg.Pool,
  payload: PaymentWebhookPayload,
  hooks: PaymentHooks = {},
): Promise<WebhookProcessResult> {
  const result = await withTransaction(pool, async (client) => {
    // Lock order first to match global lock ordering.
    const order = await lockOrderById(client, payload.data.order_id);
    if (!order) {
      throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    }

    const inserted = await insertPaymentEventIfNew(
      client,
      payload.id,
      order.id,
      payload.type,
      payload.data.amount,
    );
    if (!inserted) {
      return { duplicate: true as const };
    }

    if (payload.data.amount !== order.total) {
      throw new AppError(422, "AMOUNT_MISMATCH", "Payment amount does not match order total");
    }

    if (order.payment_status === "PAID") {
      throw new AppError(409, "ALREADY_PAID", "Order is already paid");
    }

    const refundRequired = order.status === "CANCELLED";
    const updated = await markOrderPaid(client, order.id, refundRequired);
    await insertOrderEvent(client, order.id, "PAYMENT_SUCCEEDED", null, {
      event_id: payload.id,
      amount: payload.data.amount,
      refund_required: updated.refund_required,
    });

    return {
      duplicate: false as const,
      order: serializeOrder(updated),
    };
  });

  if (result.duplicate) {
    return { duplicate: true };
  }

  if (hooks.onPaymentConfirmed) {
    await hooks.onPaymentConfirmed(result.order);
  }

  return {
    duplicate: false,
    order_id: result.order.id,
    payment_status: "PAID",
  };
}
