import path from "node:path";
import express, { Router, type Request, type Response } from "express";

export const PUBLIC_DIR = path.resolve(process.cwd(), "public");

export function sendPublicFile(res: Response, fileName: string, statusCode = 200): void {
  res.status(statusCode).sendFile(path.join(PUBLIC_DIR, fileName));
}

export function createWebRouter(): Router {
  const router = Router();

  router.get("/", (_req: Request, res: Response) => {
    sendPublicFile(res, "index.html");
  });

  router.get("/signin", (_req: Request, res: Response) => {
    sendPublicFile(res, "signin.html");
  });

  router.get("/orders", (_req: Request, res: Response) => {
    sendPublicFile(res, "orders.html");
  });

  router.get("/orders/:id", (_req: Request, res: Response) => {
    sendPublicFile(res, "track.html");
  });

  router.get("/ops", (_req: Request, res: Response) => {
    sendPublicFile(res, "ops.html");
  });

  router.get("/privacy", (_req: Request, res: Response) => {
    sendPublicFile(res, "privacy.html");
  });

  router.get("/terms", (_req: Request, res: Response) => {
    sendPublicFile(res, "terms.html");
  });

  router.use(
    express.static(PUBLIC_DIR, {
      index: false,
      extensions: [],
    }),
  );

  return router;
}
