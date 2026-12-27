import { Router, type Request, type Response } from "express";
import { openApiSpec } from "./openapi.js";

function groupForPath(routePath: string): string {
  if (routePath === "/health") return "System";
  if (routePath.startsWith("/api/auth")) return "Auth";
  if (routePath.startsWith("/api/restaurants")) return "Restaurants";
  if (routePath.startsWith("/api/orders")) return "Orders";
  if (routePath.startsWith("/api/riders")) return "Riders";
  if (routePath.startsWith("/api/payments")) return "Payments";
  if (routePath.startsWith("/api/support")) return "Support";
  if (routePath.startsWith("/api/admin")) return "Admin";
  if (routePath.startsWith("/api/eval")) return "Eval";
  return "Other";
}

function methodTagClass(method: string): string {
  const upper = method.toUpperCase();
  if (upper === "GET") return "tag tag-ok";
  return "tag";
}

function renderDocsHtml(): string {
  const grouped = new Map<string, Array<{ method: string; routePath: string; summary: string }>>();

  for (const [routePath, methods] of Object.entries(openApiSpec.paths)) {
    const group = groupForPath(routePath);
    const list = grouped.get(group) ?? [];
    for (const [method, op] of Object.entries(methods)) {
      const summary = "summary" in op ? String(op.summary) : "";
      list.push({ method: method.toUpperCase(), routePath, summary });
    }
    grouped.set(group, list);
  }

  const sections = Array.from(grouped.entries())
    .map(([group, routes]) => {
      const rows = routes
        .map(
          (r) => `<tr>
            <td data-label="Method" class="nowrap"><span class="${methodTagClass(r.method)}">${r.method}</span></td>
            <td data-label="Path" class="mono">${r.routePath}</td>
            <td data-label="Description">${r.summary}</td>
          </tr>`,
        )
        .join("\n");

      return `<section class="doc-group" aria-labelledby="group-${group.toLowerCase()}">
        <h2 class="doc-group-title" id="group-${group.toLowerCase()}">${group}</h2>
        <div class="table-wrap">
          <table class="data-table stack-table">
            <thead>
              <tr>
                <th scope="col">Method</th>
                <th scope="col">Path</th>
                <th scope="col">Description</th>
              </tr>
            </thead>
            <tbody>
              ${rows}
            </tbody>
          </table>
        </div>
      </section>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>API docs | Tomato Live</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <script src="/theme.js"></script>
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to main content</a>
  <header class="site-header">
    <div class="container header-inner">
      <div class="header-left">
        <a class="brand" href="/">
          <img class="brand-mark" src="/favicon.svg" alt="" width="24" height="24" />
          <span>Tomato Live</span>
        </a>
        <nav class="site-nav" aria-label="Primary">
          <a class="nav-link" href="/orders">My orders</a>
          <a class="nav-link hidden" id="nav-ops-link" href="/ops">Operations</a>
          <a class="nav-link" href="/docs" aria-current="page">API docs</a>
        </nav>
      </div>
      <div class="header-right">
        <button class="icon-btn" id="theme-toggle" type="button" aria-label="Switch to dark mode"></button>
        <div id="header-auth-area" class="header-right"></div>
      </div>
    </div>
  </header>

  <main class="site-main" id="main-content">
    <section class="band band-surface band-compact" aria-labelledby="docs-title">
      <div class="container">
        <div class="heading-bar">
          <div>
            <p class="eyebrow">OPENAPI 3.1</p>
            <h1 id="docs-title">API docs</h1>
          </div>
          <a class="btn" href="/docs/openapi.json">OpenAPI JSON</a>
        </div>
        <p class="lead">Reference for all dispatch, tracking, webhook, support, and admin routes. All errors return the shared JSON envelope.</p>
      </div>
    </section>

    <section class="band band-canvas band-compact band-grow" aria-label="Endpoint groups">
      <div class="container">
        ${sections}
      </div>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container footer-inner">
      <span class="footer-brand">Tomato Live</span>
      <div class="footer-links">
        <a class="footer-link" href="/privacy">Privacy Policy</a>
        <a class="footer-link" href="/terms">Terms and Conditions</a>
        <a class="footer-link" href="/docs">API docs</a>
      </div>
    </div>
  </footer>

  <script src="/app.js"></script>
</body>
</html>`;
}

export function createDocsRouter(): Router {
  const router = Router();

  router.get("/openapi.json", (_req: Request, res: Response) => {
    res.status(200).json(openApiSpec);
  });

  router.get("/", (_req: Request, res: Response) => {
    res.status(200).type("html").send(renderDocsHtml());
  });

  return router;
}
