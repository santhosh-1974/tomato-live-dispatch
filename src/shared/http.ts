import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError, formatZodDetails, toErrorEnvelope } from "./errors.js";

function isPgErrorWithCode(err: unknown): err is { code: string } {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    typeof (err as { code: unknown }).code === "string"
  );
}

export function redactUrl(url: string): string {
  const qIndex = url.indexOf("?");
  if (qIndex === -1) {
    return url;
  }
  const path = url.slice(0, qIndex);
  const query = url.slice(qIndex + 1);
  const params = new URLSearchParams(query);
  if (params.has("access_token")) {
    params.set("access_token", "[REDACTED]");
    return `${path}?${params.toString()}`;
  }
  return url;
}

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json(toErrorEnvelope("NOT_FOUND", "Route not found"));
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) {
    return;
  }

  if (err instanceof AppError) {
    res.status(err.status).json(toErrorEnvelope(err.code, err.message, err.details));
    return;
  }

  if (err instanceof ZodError) {
    res
      .status(400)
      .json(toErrorEnvelope("VALIDATION_ERROR", "Request validation failed", formatZodDetails(err)));
    return;
  }

  if (err instanceof SyntaxError && "status" in err && (err as { status?: number }).status === 400) {
    res.status(400).json(toErrorEnvelope("INVALID_JSON", "Request body is not valid JSON"));
    return;
  }

  if (isPgErrorWithCode(err)) {
    if (err.code === "22P02") {
      res.status(400).json(toErrorEnvelope("VALIDATION_ERROR", "Invalid identifier format"));
      return;
    }
    if (err.code === "23505") {
      res.status(409).json(toErrorEnvelope("CONFLICT", "Resource already exists"));
      return;
    }
    if (err.code === "23503") {
      res.status(404).json(toErrorEnvelope("NOT_FOUND", "Referenced resource not found"));
      return;
    }
  }

  const message = err instanceof Error ? err.message : "Unexpected error";
  console.error("Unhandled error:", message);
  res.status(500).json(toErrorEnvelope("INTERNAL_ERROR", "Internal server error"));
}
