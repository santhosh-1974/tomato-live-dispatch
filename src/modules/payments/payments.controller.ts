import { Router, type Request, type Response } from "express";
import type pg from "pg";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import {
  processPaymentWebhook,
  verifyWebhookSignature,
  type PaymentHooks,
} from "./payments.service.js";

const webhookPayloadSchema = z.object({
  id: z.string().trim().min(1).max(255),
  type: z.literal("payment.succeeded"),
  data: z.object({
    order_id: z.string().uuid(),
    amount: z.number().int().positive(),
  }),
});

export function createPaymentsRouter(
  pool: pg.Pool,
  webhookSecret: string | undefined,
  hooks: PaymentHooks = {},
): Router {
  const router = Router();

  router.post("/webhook", async (req: Request, res: Response) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : req.rawBody;
    if (!rawBody) {
      throw new AppError(400, "INVALID_JSON", "Raw request body is required");
    }

    verifyWebhookSignature(rawBody, req.header("X-Signature"), webhookSecret);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody.toString("utf8"));
    } catch {
      throw new AppError(400, "INVALID_JSON", "Webhook body is not valid JSON");
    }

    const payload = webhookPayloadSchema.parse(parsedJson);
    const result = await processPaymentWebhook(pool, payload, hooks);
    if (result.duplicate) {
      res.status(200).json({ duplicate: true });
      return;
    }
    res.status(200).json({
      received: true,
      order_id: result.order_id,
      payment_status: result.payment_status,
    });
  });

  return router;
}
