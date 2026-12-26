import type { DelayReason, OrderStatus, PaymentStatus } from "../../shared/types.js";

export interface DelayEvaluationInput {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  riderId: string | null;
  prepMinutes: number;
  createdAt: Date;
  acceptedAt: Date | null;
  readyAt: Date | null;
  pickedUpAt: Date | null;
  expiredOfferCount: number;
  pendingOfferCount: number;
  offerAcceptedAt: Date | null;
  riderLastSeenMs: number | null;
  estimatedTransitMinutes: number | null;
  nowMs?: number;
}

export interface DelayEvaluationResult {
  reason: DelayReason;
  detail: string;
  ageMinutes: number;
}

export function classifyDelayReason(input: DelayEvaluationInput): DelayEvaluationResult {
  const nowMs = input.nowMs ?? Date.now();
  const ageMinutes = Math.max(0, Math.round((nowMs - input.createdAt.getTime()) / 60000));

  if (input.status === "DELIVERED") {
    return { reason: "NOT_DELAYED", detail: "Order has been delivered.", ageMinutes };
  }
  if (input.status === "CANCELLED") {
    return { reason: "NOT_DELAYED", detail: "Order was cancelled.", ageMinutes };
  }

  if (input.status === "PLACED" && input.paymentStatus === "PENDING") {
    const minutesSinceCreated = (nowMs - input.createdAt.getTime()) / 60000;
    if (minutesSinceCreated >= 2) {
      return {
        reason: "PAYMENT_PENDING",
        detail: `Payment is still pending after ${Math.floor(minutesSinceCreated)} minutes.`,
        ageMinutes,
      };
    }
    return { reason: "NOT_DELAYED", detail: "Waiting for payment confirmation.", ageMinutes };
  }

  if (input.status === "PLACED" && input.paymentStatus === "PAID") {
    const minutesSinceCreated = (nowMs - input.createdAt.getTime()) / 60000;
    if (minutesSinceCreated >= 5) {
      return {
        reason: "RESTAURANT_SLOW",
        detail: `Paid order has not been accepted by the restaurant after ${Math.floor(minutesSinceCreated)} minutes.`,
        ageMinutes,
      };
    }
    return { reason: "NOT_DELAYED", detail: "Waiting for the restaurant to accept.", ageMinutes };
  }

  if (input.status === "ACCEPTED") {
    const startMs = (input.acceptedAt ?? input.createdAt).getTime();
    const minutesSinceAccept = (nowMs - startMs) / 60000;
    if (minutesSinceAccept > input.prepMinutes + 5) {
      return {
        reason: "RESTAURANT_SLOW",
        detail: `Preparation has exceeded ${input.prepMinutes} minutes by ${Math.floor(minutesSinceAccept - input.prepMinutes)} minutes.`,
        ageMinutes,
      };
    }
    return { reason: "NOT_DELAYED", detail: "Restaurant is preparing the order.", ageMinutes };
  }

  if (input.status === "READY" && !input.riderId) {
    if (input.expiredOfferCount > 0) {
      return {
        reason: "OFFERS_TIMING_OUT",
        detail: `${input.expiredOfferCount} rider offer(s) expired without acceptance.`,
        ageMinutes,
      };
    }
    const readyMs = (input.readyAt ?? input.createdAt).getTime();
    const secondsWaiting = (nowMs - readyMs) / 1000;
    if (input.pendingOfferCount === 0 && secondsWaiting >= 30) {
      return {
        reason: "NO_RIDER_AVAILABLE",
        detail: `No eligible rider is available after ${Math.floor(secondsWaiting)} seconds.`,
        ageMinutes,
      };
    }
    return { reason: "NOT_DELAYED", detail: "Finding a nearby rider.", ageMinutes };
  }

  if (input.riderId && (input.status === "READY" || input.status === "PICKED_UP")) {
    const riderOffline =
      input.riderLastSeenMs === null || nowMs - input.riderLastSeenMs > 60_000;
    if (riderOffline) {
      return {
        reason: "RIDER_OFFLINE",
        detail: "Assigned rider has not sent a location update in over 60 seconds.",
        ageMinutes,
      };
    }

    if (input.status === "READY") {
      const assignedMs = (input.offerAcceptedAt ?? input.readyAt ?? input.createdAt).getTime();
      const minutesToPickup = (nowMs - assignedMs) / 60000;
      if (minutesToPickup >= 10) {
        return {
          reason: "RIDER_SLOW",
          detail: `Assigned rider has not picked up the order after ${Math.floor(minutesToPickup)} minutes.`,
          ageMinutes,
        };
      }
      return { reason: "NOT_DELAYED", detail: "Assigned rider is heading to the restaurant.", ageMinutes };
    }

    if (input.status === "PICKED_UP") {
      const pickupMs = (input.pickedUpAt ?? input.readyAt ?? input.createdAt).getTime();
      const minutesSincePickup = (nowMs - pickupMs) / 60000;
      const expected = Math.max(input.estimatedTransitMinutes ?? 10, 5);
      if (minutesSincePickup > expected + 10) {
        return {
          reason: "RIDER_SLOW",
          detail: `Delivery transit has exceeded expected time by ${Math.floor(minutesSincePickup - expected)} minutes.`,
          ageMinutes,
        };
      }
      return { reason: "NOT_DELAYED", detail: "Order is on the way to the drop location.", ageMinutes };
    }
  }

  return { reason: "NOT_DELAYED", detail: "Order is progressing normally.", ageMinutes };
}
