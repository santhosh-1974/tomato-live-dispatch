# 02 TRD: Technical Requirements

## Stack
| Part | Choice | Why | Trade-off |
|---|---|---|---|
| Runtime | Node.js LTS, TypeScript, Express | Known, fast to build | Single thread; keep handlers non-blocking |
| Database | PostgreSQL with `pg` and SQL migrations | Row locks and constraints guarantee correctness | More SQL by hand |
| Location | Redis GEO | Cheap writes, nearest-rider search | Not durable; riders re-ping within 5 s |
| Queue | BullMQ on Redis | Delayed jobs for offer expiry | Redis must use `maxmemory-policy noeviction` |
| Realtime | SSE plus Redis pub/sub | One-way data, simple | Client cannot send on the channel |
| Validation / auth | Zod, JWT, bcrypt | Standard | Tokens cannot be revoked before expiry |
| Tests | Vitest, Supertest, real Postgres and Redis | Races need real locks | Slower than mocks |
| Docs | OpenAPI file served at `/docs` | Readable | Must be kept in sync |
| Deploy | Render web service (`starter` for API, worker, web pages), Render Postgres (`free`), Render Key Value (`free`, `noeviction`); Docker Compose locally | Keeps hosting to the web service cost while avoiding sleep and supporting `preDeployCommand` migrations | Free Key Value loses data on restart (reconciler recovers jobs; riders re-ping); free Postgres expires after 30 days |

## Modules (one deployable)
`auth, actors, orders, payments, riders, dispatch, tracking, support, admin, shared`.
Controllers validate, services hold rules, repositories hold SQL.

## Order state machine
| From | To | Who | Condition |
|---|---|---|---|
| PLACED | ACCEPTED | restaurant | payment_status = PAID |
| ACCEPTED | READY | restaurant | |
| READY | PICKED_UP | assigned rider | rider_id set |
| PICKED_UP | DELIVERED | assigned rider | frees one capacity slot |
| PLACED | CANCELLED | customer, restaurant, admin | |
| ACCEPTED, READY | CANCELLED | restaurant, admin | frees rider or pending offer |
| PICKED_UP | CANCELLED | admin | frees rider |

Everything else returns 409 `ILLEGAL_TRANSITION`. A paid order that is cancelled sets `refund_required`.

## Preventing double assignment
1. `riders.load` counts pending offers plus undelivered assigned orders. `CHECK (load <= capacity)`.
2. A partial unique index allows one PENDING offer per order.
3. Every transaction locks in the same sequence: order, then offer, then rider. This avoids deadlocks.

**Offer** (worker, one transaction): lock order `FOR UPDATE`; stop unless READY with no rider and no pending offer; reserve with
`UPDATE riders SET load = load + 1 WHERE id = $1 AND load < capacity RETURNING id`;
insert offer with `expires_at = clock_timestamp() + 30 s`; commit; then queue the expiry job.

**Accept**: read the offer's order_id; lock the order; set the offer ACCEPTED only if it is PENDING, owned by this rider and `expires_at > clock_timestamp()`; set `orders.rider_id` only if READY and null. Any failure rolls back with 409. A repeat accept by the same rider returns 200.

**Expire**: lock order; `PENDING` and `expires_at <= clock_timestamp()` becomes EXPIRED; `load - 1`; queue dispatch.

**Late accept**: gets 409 `OFFER_EXPIRED`, even if the expiry job has not run yet.

## Dispatch
`GEOSEARCH` within 5 km, nearest first, limit 50. Skip riders seen more than 60 s ago and riders whose offer for this order expired in the last 2 minutes. Try to reserve in order. If none, retry in 5 s.

**Reconciler** every 5 s: expire overdue offers, queue READY orders with no rider and no pending offer, mark silent riders offline. This covers lost jobs and restarts. Do not set custom BullMQ job ids.

## Location writes
Ping does `GEOADD riders:geo` and `ZADD riders:lastseen`. No Postgres write per ping. 100 riders = 20 writes/s; 10,000 riders = 2,000 writes/s. Next step at larger scale: pipeline writes, then split Redis keys by city zone.

## Tracking and ETA
Channel `order:{id}`. Events: `snapshot, status, location, eta`, heartbeat every 15 s. Send a snapshot on every connect.
ETA = straight line distance x 1.3 road factor at 20 km/h.
- Before pickup: max(rider to restaurant, prep time left) + restaurant to drop.
- After pickup: rider to drop.
- No rider yet: prep time left + restaurant to drop, marked `basis: "estimate_without_rider"`.

## Payments
Use the raw body. Parse `t` and `v1`. Reject if older or newer than 300 s. Compare HMAC with `timingSafeEqual` after a length check. In one transaction insert the event id (`ON CONFLICT DO NOTHING`), check order and amount, mark PAID. Duplicate id returns 200 `{ "duplicate": true }` and changes nothing.

## AI support
Tools: `get_order`, `get_order_timeline`, `get_rider_location`, `get_delay_reason` (rename to match the brief if it names tools).
- customer id comes from the JWT, never from the model or the message.
- `status` in the response is read from the database.
- If the answer names a different status, or the model fails, return a template answer built from tool data.
- Delay reasons are rules, not model guesses: `PAYMENT_PENDING, RESTAURANT_SLOW, NO_RIDER_AVAILABLE, OFFERS_TIMING_OUT, RIDER_OFFLINE, RIDER_SLOW, NOT_DELAYED`.

## Security
Secrets only in environment variables. Server-side ownership checks. Parameterised SQL. Rate limit per actor (not per IP, the tests share one IP); stricter on login. Never log tokens, signatures or passwords. Eval routes return 404 unless `ENABLE_EVAL=true`.

## Deployment and rollback
Run migrations before start. `/health` checks Postgres and Redis. Tag each deploy; roll back to the previous tag. Daily `pg_dump`.
