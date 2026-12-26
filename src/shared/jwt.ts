import jwt from "jsonwebtoken";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { AppError } from "./errors.js";
import type { AuthUser, UserRole } from "./types.js";

const VALID_ROLES = new Set<UserRole>(["customer", "restaurant", "rider", "admin"]);

export function signToken(user: AuthUser, secret: string): string {
  return jwt.sign({ role: user.role }, secret, {
    subject: user.id,
    expiresIn: "24h",
  });
}

export function verifyToken(token: string, secret: string): AuthUser {
  try {
    const decoded = jwt.verify(token, secret);
    if (typeof decoded !== "object" || decoded === null) {
      throw new AppError(401, "UNAUTHORIZED", "Invalid authentication token");
    }
    const sub = decoded.sub;
    const role = (decoded as { role?: unknown }).role;
    if (typeof sub !== "string" || typeof role !== "string" || !VALID_ROLES.has(role as UserRole)) {
      throw new AppError(401, "UNAUTHORIZED", "Invalid authentication token");
    }
    return { id: sub, role: role as UserRole };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(401, "UNAUTHORIZED", "Invalid or expired authentication token");
  }
}

function extractToken(req: Request, allowQueryToken: boolean): string | null {
  const header = req.headers.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ")) {
    const token = header.slice("Bearer ".length).trim();
    return token.length > 0 ? token : null;
  }
  if (allowQueryToken && typeof req.query.access_token === "string") {
    const token = req.query.access_token.trim();
    return token.length > 0 ? token : null;
  }
  return null;
}

export function createAuthMiddleware(secret: string, allowQueryToken = false): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractToken(req, allowQueryToken);
    if (!token) {
      next(new AppError(401, "UNAUTHORIZED", "Authentication token is required"));
      return;
    }
    try {
      req.user = verifyToken(token, secret);
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRole(...roles: UserRole[]): RequestHandler {
  const allowed = new Set<UserRole>(roles);
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, "UNAUTHORIZED", "Authentication token is required"));
      return;
    }
    if (!allowed.has(req.user.role)) {
      next(new AppError(403, "FORBIDDEN", "You do not have permission for this action"));
      return;
    }
    next();
  };
}

export function extractActorKey(req: Request, secret: string): string {
  const token = extractToken(req, true);
  if (token) {
    try {
      const user = verifyToken(token, secret);
      return `user:${user.id}`;
    } catch {
      return "anon";
    }
  }
  return `ip:${req.ip ?? "unknown"}`;
}
