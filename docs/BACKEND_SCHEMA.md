# 05 Backend Schema

## PostgreSQL
| Table | Columns | Rules |
|---|---|---|
| users | id uuid PK, role, name, email, password_hash, lat, lng, created_at | role in customer, restaurant, rider, admin; email unique, nullable for eval actors |
| riders | user_id uuid PK FK users, capacity int, load int default 0 | capacity > 0; 0 <= load <= capacity |
| orders | id uuid PK, customer_id, restaurant_id, rider_id nullable, status, payment_status, total int, items jsonb, drop_lat, drop_lng, prep_minutes int default 15, refund_required bool, created_at, accepted_at, ready_at, picked_up_at, delivered_at, cancelled_at | total > 0; status and payment_status check constraints |
| offers | id uuid PK, order_id FK, rider_id FK, status, created_at, expires_at, responded_at | status in PENDING, ACCEPTED, EXPIRED, CANCELLED |
| idempotency_keys | customer_id, key, request_hash, order_id nullable | PK (customer_id, key) |
| payment_events | id text PK, order_id, type, amount, received_at | PK stops replays |
| order_events | id bigserial PK, order_id, type, actor_id, data jsonb, created_at | append only, feeds timeline |

Indexes:
```sql
CREATE UNIQUE INDEX one_pending_offer ON offers(order_id) WHERE status = 'PENDING';
CREATE INDEX offers_rider_pending ON offers(rider_id) WHERE status = 'PENDING';
CREATE INDEX offers_expiry ON offers(expires_at) WHERE status = 'PENDING';
CREATE INDEX orders_unassigned ON orders(ready_at) WHERE status = 'READY' AND rider_id IS NULL;
CREATE INDEX orders_customer ON orders(customer_id, created_at DESC);
CREATE INDEX events_order ON order_events(order_id, id);
```

## Redis
| Key | Type | Purpose |
|---|---|---|
| riders:geo | GEO | positions |
| riders:lastseen | ZSET | offline after 60 s |
| order:{id} | pub/sub | tracking events |
| bull:* | BullMQ | dispatch and expiry jobs |

## Permissions (deny by default)
| Action | Customer | Restaurant | Rider | Admin |
|---|---|---|---|---|
| Create order | own | no | no | no |
| Read or track order | own | own | assigned | all |
| Change status | cancel while PLACED | own | assigned | cancel |
| Location, offers, accept | no | no | self | no |
| Support ask | own orders | no | no | no |
| Delay list | no | no | no | yes |

An offered rider cannot read the order until assigned.
