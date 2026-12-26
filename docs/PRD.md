# 01 PRD: Tomato Live

## Summary
Backend that assigns ready food orders to riders in seconds and lets customers track them live.
Scale given in brief: 50,000 orders a day, one city.

## Problem
Ready food waits, two riders get the same order, riders get overloaded, and customers cannot see where the order is.

## Users
| Role | Needs |
|---|---|
| Customer | Place an order once, pay, track it, ask why it is late |
| Restaurant | Accept paid orders, mark them ready |
| Rider | Send location, receive offers, accept, deliver |
| Admin (ops) | See delayed orders and why |

## Success measures (each has a test)
- 100 riders, 300 orders in 2 minutes: zero double assignments, zero capacity breaches.
- Same Idempotency-Key never creates a second order.
- Forged, stale or duplicate webhooks cause no state change.
- AI answers always match the database status.

## MVP features and acceptance criteria
| ID | Story | Done when |
|---|---|---|
| M1 | As a user I sign in with a role | JWT auth, wrong role gets 403, one error format |
| M2 | As a customer I order once | Illegal transitions get 409, repeat key returns same order |
| M3 | As a rider I send location | Stored in Redis GEO, silent 60 s means offline |
| M4 | As a restaurant my ready order gets a rider | Nearest eligible rider offered, 30 s timeout, moves on |
| M5 | As a customer I watch my order | SSE sends status, location and ETA |
| M6 | As the business I accept only paid orders | Signature verified, processed once |
| M7 | As a customer I ask where my order is | Answer built from tool calls on real data |
| G1 | Race tests | Parallel accept, parallel dispatch, capacity |
| G2 | Simulator | 200 orders, 100 moving riders, prints violations |
| B1 | Rate limiting | 429 per actor, simulator still passes |
| B2 | Batching | Prefer a rider already collecting from the same restaurant |

## Out of scope
Real payments, maps routing API, mobile apps, menu management, multi-city, surge pricing.

## Constraints
5 days. Public repo created after the brief unlocks. Live deployment. Required endpoints unchanged.
