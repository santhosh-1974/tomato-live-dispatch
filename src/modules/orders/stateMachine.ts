import { AppError } from "../../shared/errors.js";
import type { OrderStatus, PaymentStatus, UserRole } from "../../shared/types.js";

export interface TransitionOrderState {
  status: OrderStatus;
  payment_status: PaymentStatus;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
}

export interface TransitionActor {
  id: string;
  role: UserRole;
}

export interface TransitionResult {
  nextStatus: OrderStatus;
  setsRefundRequired: boolean;
  freesOfferOrRider: boolean;
  freesAssignedRider: boolean;
}

export function canReadOrder(order: TransitionOrderState, actor: TransitionActor): boolean {
  if (actor.role === "admin") {
    return true;
  }
  if (actor.role === "customer") {
    return order.customer_id === actor.id;
  }
  if (actor.role === "restaurant") {
    return order.restaurant_id === actor.id;
  }
  if (actor.role === "rider") {
    // An offered rider cannot read the order until assigned.
    return order.rider_id === actor.id;
  }
  return false;
}

export function validateStatusTransition(
  order: TransitionOrderState,
  nextStatus: OrderStatus,
  actor: TransitionActor,
): TransitionResult {
  // Enforce order ownership before transition checks.
  if (actor.role === "customer" && order.customer_id !== actor.id) {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this order.");
  }
  if (actor.role === "restaurant" && order.restaurant_id !== actor.id) {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this order.");
  }
  if (actor.role === "rider" && order.rider_id !== actor.id) {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this order.");
  }

  const from = order.status;

  if (nextStatus === "ACCEPTED") {
    if (actor.role !== "restaurant") {
      throw new AppError(403, "FORBIDDEN", "Only the restaurant can accept an order");
    }
    if (from !== "PLACED") {
      throw new AppError(409, "ILLEGAL_TRANSITION", `Order cannot move from ${from} to ACCEPTED`);
    }
    if (order.payment_status !== "PAID") {
      throw new AppError(409, "ILLEGAL_TRANSITION", "Order must be PAID before acceptance");
    }
    return {
      nextStatus: "ACCEPTED",
      setsRefundRequired: false,
      freesOfferOrRider: false,
      freesAssignedRider: false,
    };
  }

  if (nextStatus === "READY") {
    if (actor.role !== "restaurant") {
      throw new AppError(403, "FORBIDDEN", "Only the restaurant can mark an order ready");
    }
    if (from !== "ACCEPTED") {
      throw new AppError(409, "ILLEGAL_TRANSITION", `Order cannot move from ${from} to READY`);
    }
    return {
      nextStatus: "READY",
      setsRefundRequired: false,
      freesOfferOrRider: false,
      freesAssignedRider: false,
    };
  }

  if (nextStatus === "PICKED_UP") {
    if (actor.role !== "rider") {
      throw new AppError(403, "FORBIDDEN", "Only the assigned rider can mark an order picked up");
    }
    if (from !== "READY" || !order.rider_id) {
      throw new AppError(409, "ILLEGAL_TRANSITION", `Order cannot move from ${from} to PICKED_UP`);
    }
    return {
      nextStatus: "PICKED_UP",
      setsRefundRequired: false,
      freesOfferOrRider: false,
      freesAssignedRider: false,
    };
  }

  if (nextStatus === "DELIVERED") {
    if (actor.role !== "rider") {
      throw new AppError(403, "FORBIDDEN", "Only the assigned rider can mark an order delivered");
    }
    if (from !== "PICKED_UP" || !order.rider_id) {
      throw new AppError(409, "ILLEGAL_TRANSITION", `Order cannot move from ${from} to DELIVERED`);
    }
    return {
      nextStatus: "DELIVERED",
      setsRefundRequired: false,
      freesOfferOrRider: false,
      freesAssignedRider: true,
    };
  }

  if (nextStatus === "CANCELLED") {
    if (from === "PLACED") {
      if (actor.role !== "customer" && actor.role !== "restaurant" && actor.role !== "admin") {
        throw new AppError(403, "FORBIDDEN", "You cannot cancel this order");
      }
      return {
        nextStatus: "CANCELLED",
        setsRefundRequired: order.payment_status === "PAID",
        freesOfferOrRider: false,
        freesAssignedRider: false,
      };
    }

    if (from === "ACCEPTED" || from === "READY") {
      if (actor.role !== "restaurant" && actor.role !== "admin") {
        throw new AppError(
          403,
          "FORBIDDEN",
          "Only the restaurant or admin can cancel an accepted or ready order",
        );
      }
      return {
        nextStatus: "CANCELLED",
        setsRefundRequired: order.payment_status === "PAID",
        freesOfferOrRider: true,
        freesAssignedRider: false,
      };
    }

    if (from === "PICKED_UP") {
      if (actor.role !== "admin") {
        throw new AppError(403, "FORBIDDEN", "Only admin can cancel a picked up order");
      }
      return {
        nextStatus: "CANCELLED",
        setsRefundRequired: order.payment_status === "PAID",
        freesOfferOrRider: false,
        freesAssignedRider: true,
      };
    }

    throw new AppError(409, "ILLEGAL_TRANSITION", `Order cannot move from ${from} to CANCELLED`);
  }

  throw new AppError(409, "ILLEGAL_TRANSITION", `Order cannot move from ${from} to ${nextStatus}`);
}
