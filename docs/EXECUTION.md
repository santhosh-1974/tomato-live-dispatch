# 06 Execution Plan

One phase at a time. Do not start the next until the exit check passes. Commit after each working step, on the day you do it.

| Phase | Day | Build | Exit check |
|---|---|---|---|
| 0 | 1 | Create public repo, add docs, .gitignore, TypeScript, Compose, lint, `/health` | Runs locally, no secrets staged |
| 1 | 1 | Migrations, error format, auth, roles, eval actors | Wrong role 403; eval response matches brief |
| 2 | 1 | Deploy the skeleton to the live host | Public HTTPS `/health` works |
| 3 | 2 | Orders, idempotency, state machine | 20 parallel same-key requests make 1 order; all illegal moves tested |
| 4 | 2 | Payment webhook | Valid passes; forged, stale, duplicate, wrong amount change nothing |
| 5 | 3 | Location ingestion, offline sweep, worker, offers, accept, expiry, reconciler | Race tests in this file pass 20 runs in a row |
| 6 | 4 | SSE, ETA, support and delay reasons | Events arrive; other user gets 403; no invented status with the model off or on |
| 7 | 5 | Simulator, rate limits, OpenAPI, web pages, README, ARCHITECTURE | Simulator reports 0 violations on the live link |
| 8 | 5 | Batching only if all above pass | Race tests still pass |

## Race tests (Phase 5)
- 50 parallel accepts of one offer: one effective assignment.
- Two workers dispatch one order: one pending offer.
- 10 ready orders, 1 rider, capacity 2: load never above 2.
- Accept after expiry, before the job runs: 409.
- Cancel racing accept: no capacity leak.
- Invariant after every run: `riders.load` = pending offers + assigned undelivered orders.

## Simulator (G2)
100 riders pinging every 5 s, 200 orders (flag for 300 in 2 minutes), signed payments, accepts with some ignored offers, pickups and deliveries. Prints double assignments, capacity breaches, p95 time to offer.

## Launch checklist
- [ ] Public repo, commits across the 5 days
- [ ] Secret scan of full history (gitleaks) is clean
- [ ] Live link works in an incognito window
- [ ] Custom domain with HTTPS
- [ ] Favicon and page titles
- [ ] No "made with AI" badge
- [ ] Privacy and Terms pages linked in footer
- [ ] No em dashes or banned UI elements
- [ ] README: setup, .env.example, test logins, feature status, AI usage log
- [ ] ARCHITECTURE.md: diagram, data model, trade-offs
- [ ] `/docs` matches the real API
- [ ] `ENABLE_EVAL=true` and webhook secret set on the deployment
- [ ] Two-account access test passed
