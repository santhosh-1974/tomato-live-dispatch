import type pg from "pg";
import type { Redis } from "ioredis";
import { AppError } from "../../shared/errors.js";
import { computeEta, travelMinutes } from "../../shared/geo.js";
import {
  getLatestOrderForCustomer,
  getOrderTimeline,
  getUserCoords,
} from "../orders/orders.repository.js";
import { getRiderLocationFromRedis } from "../tracking/tracking.service.js";
import type { DelayReason, OrderDto, OrderStatus } from "../../shared/types.js";
import { serializeOrder } from "../../shared/types.js";
import { classifyDelayReason } from "./delayReason.js";
import { findCustomerOrder, getOfferStatsForOrders } from "./support.repository.js";

export interface LlmConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export type SupportToolName =
  | "get_order"
  | "get_order_timeline"
  | "get_rider_location"
  | "get_delay_reason";

export interface SupportAskResponse {
  answer: string;
  order_id: string | null;
  status: OrderStatus | null;
  delay_reason: DelayReason;
  tools_used: SupportToolName[];
}

const KNOWN_STATUSES: OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "READY",
  "PICKED_UP",
  "DELIVERED",
  "CANCELLED",
];

export function hasConflictingStatusMention(answer: string, actualStatus: OrderStatus): boolean {
  const upper = answer.toUpperCase();
  for (const candidate of KNOWN_STATUSES) {
    if (candidate === actualStatus) {
      continue;
    }
    const pattern =
      candidate === "PICKED_UP"
        ? /\b(PICKED_UP|PICKED UP)\b/
        : new RegExp(`\\b${candidate}\\b`);
    if (pattern.test(upper)) {
      return true;
    }
  }
  return false;
}

function buildTemplateAnswer(
  order: OrderDto,
  delayReason: DelayReason,
  delayDetail: string,
  etaMinutes: number | null,
  riderOnline: boolean | null,
): string {
  const parts: string[] = [
    `Order ${order.id.slice(0, 8)} is currently ${order.status} (payment: ${order.payment_status}).`,
  ];
  if (delayReason !== "NOT_DELAYED") {
    parts.push(`Delay reason: ${delayReason}. ${delayDetail}`);
  } else {
    parts.push(delayDetail);
  }
  if (order.rider_id && riderOnline !== null) {
    parts.push(riderOnline ? "The assigned rider is online." : "The assigned rider appears offline.");
  }
  if (etaMinutes !== null && order.status !== "DELIVERED" && order.status !== "CANCELLED") {
    parts.push(`Estimated time remaining: ${etaMinutes} min.`);
  }
  return parts.join(" ");
}

async function callOpenAiCompatibleLlm(
  llm: LlmConfig,
  question: string,
  toolPayload: Record<string, unknown>,
  actualStatus: OrderStatus,
  fetchFn: typeof fetch,
): Promise<string | null> {
  if (!llm.baseUrl || !llm.apiKey || !llm.model) {
    return null;
  }

  const endpoint = `${llm.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${llm.apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: llm.model,
        temperature: 0,
        max_tokens: 200,
        messages: [
          {
            role: "system",
            content:
              "You are Tomato Live order support. Answer concisely in plain text using only the provided tool data. Never invent or change the order status. Do not use em dashes or emojis.",
          },
          {
            role: "user",
            content: `Customer question: ${question}\n\nTool data:\n${JSON.stringify(toolPayload)}`,
          },
        ],
      }),
    });

    if (!response.ok) {
      return null;
    }

    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.trim().length === 0) {
      return null;
    }

    const cleaned = content.trim();
    // Guardrail: reject any LLM reply that contradicts the real database status.
    if (hasConflictingStatusMention(cleaned, actualStatus)) {
      return null;
    }

    return cleaned;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function askSupport(
  pool: pg.Pool,
  redis: Redis,
  customerId: string,
  question: string,
  orderId: string | undefined,
  llmConfig: LlmConfig,
  fetchFn: typeof fetch = fetch,
): Promise<SupportAskResponse> {
  const toolsUsed: SupportToolName[] = [];

  // customerId always comes from the verified JWT, never from the user message or body.
  let orderRow = null;
  if (orderId) {
    const lookup = await findCustomerOrder(pool, orderId, customerId);
    if (!lookup.found) {
      throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    }
    if (!lookup.owned) {
      throw new AppError(403, "FORBIDDEN", "You do not have access to this order.");
    }
    orderRow = lookup.order;
  } else {
    orderRow = await getLatestOrderForCustomer(pool, customerId);
  }
  toolsUsed.push("get_order");

  if (!orderRow) {
    return {
      answer: "You have no orders yet. Place an order to ask about its status.",
      order_id: null,
      status: null,
      delay_reason: "NOT_DELAYED",
      tools_used: toolsUsed,
    };
  }

  const order = serializeOrder(orderRow);

  // Tool: get_order_timeline
  const timelineRows = await getOrderTimeline(pool, order.id);
  toolsUsed.push("get_order_timeline");

  // Tool: get_rider_location
  const riderLoc = order.rider_id ? await getRiderLocationFromRedis(redis, order.rider_id) : null;
  toolsUsed.push("get_rider_location");

  // Tool: get_delay_reason
  const [offerStatsMap, restaurantRow] = await Promise.all([
    getOfferStatsForOrders(pool, [order.id]),
    getUserCoords(pool, order.restaurant_id),
  ]);
  const stats = offerStatsMap.get(order.id);
  const restCoords =
    restaurantRow && restaurantRow.lat !== null && restaurantRow.lng !== null
      ? { lat: restaurantRow.lat, lng: restaurantRow.lng }
      : null;
  const dropCoords =
    order.drop_lat !== null && order.drop_lng !== null
      ? { lat: order.drop_lat, lng: order.drop_lng }
      : null;

  const estimatedTransitMinutes =
    restCoords && dropCoords ? travelMinutes(restCoords, dropCoords) : null;

  const delayEval = classifyDelayReason({
    status: orderRow.status,
    paymentStatus: orderRow.payment_status,
    riderId: orderRow.rider_id,
    prepMinutes: orderRow.prep_minutes,
    createdAt: orderRow.created_at,
    acceptedAt: orderRow.accepted_at,
    readyAt: orderRow.ready_at,
    pickedUpAt: orderRow.picked_up_at,
    expiredOfferCount: stats?.expired_count ?? 0,
    pendingOfferCount: stats?.pending_count ?? 0,
    offerAcceptedAt: stats?.accepted_at ?? null,
    riderLastSeenMs: riderLoc ? riderLoc.last_seen_ms : null,
    estimatedTransitMinutes,
  });
  toolsUsed.push("get_delay_reason");

  const eta = computeEta({
    status: order.status,
    prepMinutes: order.prep_minutes,
    acceptedAt: orderRow.accepted_at,
    createdAt: orderRow.created_at,
    restaurantCoords: restCoords,
    dropCoords,
    riderCoords: riderLoc ? { lat: riderLoc.lat, lng: riderLoc.lng } : null,
  });

  const toolPayload = {
    get_order: {
      id: order.id,
      status: order.status,
      payment_status: order.payment_status,
      rider_assigned: order.rider_id !== null,
      refund_required: order.refund_required,
      eta_minutes: eta.minutes,
      eta_basis: eta.basis,
    },
    get_order_timeline: timelineRows.slice(-10).map((row) => ({
      type: row.type,
      created_at: row.created_at.toISOString(),
    })),
    get_rider_location: riderLoc
      ? { online: riderLoc.online, last_seen_ms: riderLoc.last_seen_ms }
      : null,
    get_delay_reason: {
      reason: delayEval.reason,
      detail: delayEval.detail,
    },
  };

  // Call optional LLM outside any DB transaction; fall back to template on error or mismatch.
  const llmAnswer = await callOpenAiCompatibleLlm(
    llmConfig,
    question,
    toolPayload,
    order.status,
    fetchFn,
  );

  const answer =
    llmAnswer ??
    buildTemplateAnswer(
      order,
      delayEval.reason,
      delayEval.detail,
      eta.minutes,
      riderLoc ? riderLoc.online : null,
    );

  return {
    answer,
    order_id: order.id,
    status: order.status,
    delay_reason: delayEval.reason,
    tools_used: toolsUsed,
  };
}
