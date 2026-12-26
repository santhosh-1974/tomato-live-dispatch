import { Router, type Request, type Response } from "express";
import { openApiSpec } from "./openapi.js";

function renderDocsHtml(): string {
  const rows = Object.entries(openApiSpec.paths)
    .flatMap(([routePath, methods]) =>
      Object.entries(methods).map(([method, op]) => {
        const summary = "summary" in op ? String(op.summary) : "";
        return `<tr>
          <td><code class="mono">${method.toUpperCase()}</code></td>
          <td><code class="mono">${routePath}</code></td>
          <td>${summary}</td>
        </tr>`;
      }),
    )
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>API docs | Tomato Live</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to main content</a>
  <header class="site-header">
    <div class="container header-inner">
      <a class="brand" href="/">
        <img class="brand-mark" src="/favicon.svg" alt="" width="20" height="20" />
        <span>Tomato Live</span>
      </a>
      <nav class="site-nav" aria-label="Primary">
        <a class="nav-link" href="/orders">My orders</a>
        <a class="nav-link hidden" id="nav-ops-link" href="/ops">Operations</a>
        <a class="nav-link" href="/docs" aria-current="page">API docs</a>
        <a class="nav-link" id="nav-auth-link" href="/signin">Sign in</a>
      </nav>
    </div>
  </header>

  <main class="site-main" id="main-content">
    <div class="container grid">
      <section class="panel span-12" aria-labelledby="docs-title">
        <div class="panel-heading-row">
          <h1 id="docs-title">API docs</h1>
          <a class="btn btn-sm" href="/docs/openapi.json">OpenAPI JSON</a>
        </div>
        <p class="lead">OpenAPI 3.1 specification for all dispatch, tracking, webhook, support, and admin routes.</p>
        <div class="table-wrap section-gap">
          <table class="data-table">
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
      </section>
    </div>
  </main>

  <footer class="site-footer">
    <div class="container footer-inner">
      <a class="footer-link" href="/privacy">Privacy Policy</a>
      <a class="footer-link" href="/terms">Terms and Conditions</a>
      <a class="footer-link" href="/docs">API docs</a>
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
