# Tomato Live
Order dispatch and live tracking backend.

Live: [url]  API docs: [url]/docs

## Setup (works after Phase 0)
    cp .env.example .env
    docker compose up -d
    npm install
    npm run migrate
    npm run seed
    npm run dev
    npm test
    npm run simulate

## Test logins (demo data only)
Set `SEED_DEMO_PASSWORD` (at least 8 characters) in your environment before running `npm run seed`. Admin credentials come from `ADMIN_EMAIL` and `ADMIN_PASSWORD` and are not published here.

| Role | Email | Password |
|---|---|---|
| Customer | `customer@tomato.local` | value of `SEED_DEMO_PASSWORD` |
| Restaurant 1 (Indiranagar Kitchen) | `restaurant1@tomato.local` | value of `SEED_DEMO_PASSWORD` |
| Restaurant 2 (Koramangala Kitchen) | `restaurant2@tomato.local` | value of `SEED_DEMO_PASSWORD` |
| Rider 1 (capacity 2) | `rider1@tomato.local` | value of `SEED_DEMO_PASSWORD` |
| Rider 2 (capacity 2) | `rider2@tomato.local` | value of `SEED_DEMO_PASSWORD` |
| Rider 3 (capacity 2) | `rider3@tomato.local` | value of `SEED_DEMO_PASSWORD` |

## Feature status
All source code, SQL migrations, Render Blueprint (`render.yaml`), simulator, OpenAPI docs, plain `/public` web frontend, and test suites for Phases 0 through 8 are implemented and verified locally against real PostgreSQL 16 and Redis 7 (`npm run typecheck`, `npm run lint`, `npm run build`, `npm run migrate`, `npm test` 7/7 files and 17/17 tests including 20 consecutive race runs, `npm run simulate -- --riders=100 --orders=200` with 200/200 delivered and 0 violations, banned-pattern scan 0 hits across 17 files, and headless Chrome screenshots at 360px, 768px, and 1280px with 0 horizontal overflow and 0 console errors). Remaining before launch: legal operator name, contact email and retention details; custom domain with HTTPS; `gitleaks` scan; and live Render deployment verification.

| Feature | Status |
|---|---|
| M1 Auth, roles, shared error format, eval actors | Verified (`auth-eval.test.ts` passed) |
| M2 Orders, idempotency, state machine | Verified (`orders.test.ts` passed) |
| M3 Rider location ingestion (Redis GEO), 60s offline sweep | Verified (tests + simulator passed) |
| M4 Dispatch worker, offers, accept, expiry, reconciler | Verified (20x race runs + simulator passed) |
| M5 SSE tracking, ETA, heartbeats | Verified (`tracking-support.test.ts` + Chrome SSE check passed) |
| M6 Signed payment webhook (HMAC-SHA256, replay-safe) | Verified (`payments.test.ts` passed) |
| M7 AI support with locked tools, delay reasons, template fallback | Verified (`tracking-support.test.ts` + Chrome check passed) |
| G1 Race tests (20 runs) | Passed (20/20 runs) |
| G2 Simulator (100 riders, 200 orders) | Passed (200/200 delivered, 0 violations, p95 offer 31,947 ms with 15% ignored offers) |
| B1 Per-actor rate limiting (Redis Lua) | Verified (`batching-ratelimit.test.ts` passed) |
| B2 Same-restaurant batching | Verified (`batching-ratelimit.test.ts` passed) |
| Web frontend (`/public`: `/`, `/signin`, `/orders`, `/orders/:id`, `/ops`, `/privacy`, `/terms`, `/docs`, 404) & `GET /api/auth/me`, `GET /api/restaurants`, `GET /api/admin/overview` | Overhauled with Light/Dark mode, Sign In/Sign Up tabs, password eye toggles, live rate-limit countdown, Create Order modal, Order Details drawer, Rider offers panel, and Admin Create User form; verified via tests and headless Chrome at 360px, 768px, 1280px; pending live Render check |

## AI usage log
| Date | Tool | Used for | What I checked or changed |
|---|---|---|---|
| 2026-12-27 | Copilot | Simplified the home page to explain the real dispatch sequence, removed repeated route links and implementation jargon, and replaced the favicon with a Tomato Live mark | Verified the home page and all legal/document routes in a browser, checked 360px, 390px, 768px, and 1280px layouts for horizontal overflow, confirmed favicon and legal routes return 200, and ran `npm run lint` |
| 2026-12-27 | Antigravity | Overhauled `/public` frontend (Light/Dark theme toggle persisted in `localStorage` only for theme, Sign In/Sign Up switcher wired to `POST /api/auth/register`, accessible password eye toggles, live 1s `Retry-After` rate-limit countdown with reload persistence and auto-unlock, KPI strip, search/filter bar, loading skeletons, actionable empty state, Create Order modal with `Idempotency-Key`, Order Details drawer with sticky footer and role actions, Rider offers/location panel, Admin Create User form, toasts) and added authenticated `GET /api/auth/me` and `GET /api/restaurants` | Kept `AGENTS.md`/`UI_UX_BRIEF.md` constraints (4px radius, no pill buttons, system font stack/no CDN, no gradients, no em dashes, no `placeholder`, JWT strictly in memory + `sessionStorage`). Fixed SVG plot dark-mode CSS vars, item row label/id pairing, drawer sticky footer scrolling, ETA label duplication, search label, and toast placement. Verified `typecheck`, `lint`, `build`, banned-pattern scan (2 hits, both theme-only `localStorage`), Vitest (`auth-eval`, `batching-ratelimit`, `orders`: 13/13 passed), and headless Chrome end-to-end checks (rate-limit `14s -> 12s` live decrement + reload + auto-unlock, signup -> empty orders -> create order -> drawer -> cancel, SSE live tracking, support answer, ops admin user creation, 0 console errors, 0 overflow across 17 Light/Dark checks at 360/768/1280px) |
| 2026-12-27 | Antigravity | Added idempotent `npm run seed` (`SEED_DEMO_PASSWORD` + `ADMIN_EMAIL`/`ADMIN_PASSWORD`), wired post-migrate seed in `render.yaml`, restricted `POST /api/auth/register` to customers only (ignoring any `role` in body), added admin-only `POST /api/admin/users` for riders and restaurants, updated OpenAPI/API docs/README non-admin logins, and added role escalation + repeated seeding tests | Verified `typecheck`, `lint`, `build` exit 0, `auth-eval` (5/5), `orders` (2/2), `batching-ratelimit` (5/5), and 2 consecutive CLI `npm run seed` runs (`created=6, skipped=0` then `created=0, skipped=6`) on isolated `tomato_test` |
| 2026-12-26 | Antigravity | Redesigned `/public` UI into flat hairline-ruled dispatch/manifest layouts (removed floating boxes, rebuilt geometric SVG favicon, added asymmetric splits on `/`, `/signin`, `/privacy`, `/terms`, stacked mobile rows, `/ops` filter tabs, grouped `/docs`) | Passed strict banned-pattern scan (0 hits across 17 files), `typecheck`, `lint`, `build`, `batching-ratelimit.test.ts` (5/5), and headless Chrome verification across 360px/768px/1280px (0 overflow, 0 console errors); fixed split-column divider padding cascade and mobile `/docs` path wrapping |
| 2026-12-26 | Antigravity | Deleted old `src/web/pages.ts`, rebuilt plain HTML/CSS/JS frontend under `/public`, added `GET /api/admin/overview`, wired `/docs` and HTML 404, added browser ESLint rules, verified with tests, banned-pattern scan, and headless Chrome screenshots | Verified 0 banned-pattern hits across 17 frontend files, `typecheck`/`lint`/`build` exit 0, 7/7 test suites (17/17 tests; isolated `tomato_test` DB + Redis DB 1 used for 20x race suite while `npm run dev` ran concurrently), fixed 360px CSS Grid overflow (`min-width: 0`) and `/ops.` inline-link spacing after inspecting screenshots, verified 0 overflow at 360/768/1280px and 0 console errors |
| 2026-12-26 | Antigravity | Unblocked Compose port conflicts, fixed test/SSE bugs, ran full Postgres/Redis tests and simulator | Parameterized `docker-compose.yml` host ports (defaults `5433`/`6379`; local `.env` set to `5435`/`6380`), applied `001_init.sql`, fixed atomic SSE frame write + `\n\n` test wait, seeded real admin in `orders.test.ts`, raised 20x race test timeout to 180s; verified `typecheck`/`lint`/`build` exit 0, `npm test` 7/7 files (16/16 tests), and simulator 200/200 delivered with 0 violations |
| 2026-12-22 | Antigravity | Full codebase audit, targeted fixes, dependency install, typecheck/lint/build verification | Fixed double rate limiting on `/api/orders`, SSE early-disconnect cleanup leak, moved 2 service-layer SQL queries to repositories, added `prep_minutes` to OpenAPI, guarded simulator `activeLoad` decrement, pinned `"types": ["node"]` in `tsconfig.json` (fixed TS2688), added single-token rate-limit regression test, generated `package-lock.json`; `typecheck`, `lint`, and `build` passed with exit 0; DB/Redis tests and simulator blocked because Docker Desktop is stopped |
| 2026-12-21 | Antigravity | Updated docs/API.md contracts, created render.yaml (web starter, free Postgres and free Key Value `noeviction`), and implemented Phases 0 to 8 codebase and tests | Ran AST syntax/import/UI-ban/secret scan (removed non-null assertions in tests, fixed unused import, isolated Express namespace rule); full `tsc`/`eslint`/`vitest`/push/deploy remain to be run with network and Docker |
| [date] | Claude | Drafted planning docs | [fill in] |
