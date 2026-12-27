# API Contract

All routes use JSON and `Authorization: Bearer <jwt>` unless noted.

Error format, everywhere:
```json
{ "error": { "code": "ILLEGAL_TRANSITION", "message": "Order cannot move from PLACED to READY", "details": [] } }
```
Codes: 400 validation, 401 no or bad token, 403 wrong role or owner, 404 missing, 409 conflict, 422 semantic, 429 rate limit.

| Route | Role | Body | Success |
|---|---|---|---|
| POST /api/auth/register | public | name, email, password (creates customer only; ignores role) | 201 |
| POST /api/auth/login | public | email, password | 200 token |
| GET /api/auth/me | authenticated | | 200 user profile and role |
| GET /api/restaurants | authenticated | | 200 { restaurants: [{ id, name, lat, lng }] } |
| POST /api/orders | customer, header Idempotency-Key | restaurant_id, items[{name, qty, price}] (price integer paise), drop{lat,lng} optional | 201 order |
| POST /api/orders/:id/status | per state table | status | 200 order |
| GET /api/orders/:id | owner customer, restaurant, assigned rider, admin | | 200 order |
| GET /api/orders/:id/track | same as above | | SSE stream |
| POST /api/riders/:id/location | that rider | lat, lng | 204 |
| GET /api/riders/:id/offers | that rider | | {offers:[{offer_id, order_id}]} |
| POST /api/riders/:id/offers/:offerId/accept | that rider | | 200 |
| POST /api/payments/webhook | signature | {"id", "type": "payment.succeeded", "data": {"order_id", "amount"}} | 200 |
| POST /api/support/ask | customer | question, order_id optional | answer, order_id, status, delay_reason, tools_used |
| GET /api/admin/delays | admin | | delayed orders with reason |
| GET /api/admin/overview | admin | | server time, active orders with pending offer expiry, online riders |
| POST /api/admin/users | admin | name, email, password, role (rider or restaurant), lat/lng optional, capacity optional | 201 user |
| POST /api/eval/actors | env flag | {"riders": n, "restaurants": n, "customers": n, "near": {"lat", "lng"}, "rider_capacity": 2} | 200 {"riders": [{"id","token","capacity"}], "restaurants": [{"id","token"}], "customers": [{"id","token"}]} |
| GET /docs, GET /health | public | | |

Order JSON:
```json
{ "id": "uuid", "status": "PLACED", "total": 45000, "payment_status": "PENDING", "rider_id": null }
```
`total` is an integer in paise, computed by the server.

Idempotency: same key and body returns the original order with header `Idempotent-Replay: true`. Same key with a different body returns 422. Missing key returns 400.

SSE: accepts the Authorization header. `?access_token=` is allowed for simple clients and must be removed from logs.

Eval actors (`POST /api/eval/actors`): enabled only when `ENABLE_EVAL=true` (otherwise 404). No extra fields in the response:
```json
// Request
{ "riders": 5, "restaurants": 2, "customers": 5, "near": { "lat": 12.9716, "lng": 77.5946 }, "rider_capacity": 2 }
// Response (200)
{
  "riders": [{ "id": "uuid", "token": "jwt", "capacity": 2 }],
  "restaurants": [{ "id": "uuid", "token": "jwt" }],
  "customers": [{ "id": "uuid", "token": "jwt" }]
}
```
Riders start online in Redis GEO at a point near `near`; restaurants and customers get nearby coordinates.

Payment webhook (`POST /api/payments/webhook`):
- Body: `{ "id": "evt_123", "type": "payment.succeeded", "data": { "order_id": "uuid", "amount": 45000 } }`
- Header: `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(PAYMENT_WEBHOOK_SECRET, "<t>.<raw body>")>`
- Set `PAYMENT_WEBHOOK_SECRET` only in the host environment; never commit it to the repo. Tests use a separate dummy secret.
- Timestamp older or newer than 300 s returns 400.
- Duplicate `id` returns 200 `{ "duplicate": true }` with no side effects.

Rider offers (`GET /api/riders/:id/offers`):
```json
{ "offers": [{ "offer_id": "uuid", "order_id": "uuid" }] }
```

Support tool names (default, locked for Phase 6): `get_order`, `get_order_timeline`, `get_rider_location`, `get_delay_reason`.
