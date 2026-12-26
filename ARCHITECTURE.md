# Architecture

```mermaid
flowchart LR
  C[Clients and simulator] --> API[Express API]
  P[Mock payment provider] -->|signed webhook| API
  API --> PG[(PostgreSQL)]
  API -->|pings| R[(Redis GEO)]
  API -->|jobs| Q[BullMQ queue]
  Q --> W[Dispatch worker and reconciler]
  W --> PG
  W --> R
  API --> S[SSE gateway]
  R -->|pub/sub| S
  S --> C
  API --> AI[Support module] -->|tools| PG
  AI --> LLM[LLM provider]
```
API, worker and gateway run in one deployable.

## Data model
```mermaid
erDiagram
  USERS ||--o| RIDERS : is
  USERS ||--o{ ORDERS : places
  ORDERS ||--o{ OFFERS : has
  RIDERS ||--o{ OFFERS : receives
  ORDERS ||--o{ ORDER_EVENTS : logs
  ORDERS ||--o{ PAYMENT_EVENTS : paid_by
```
Details: docs/BACKEND_SCHEMA.md.

## Walkthrough answers
- **Double assignment:** order row lock, one pending offer per order (unique index), atomic capacity reservation with a CHECK constraint.
- **Late accept:** expiry is checked inside the accept transaction, so it gets 409 even if the timer is slow.
- **Location scaling:** writes go to Redis only; next steps are pipelining and splitting by zone.

## Trade-offs
- Single deployable: simple, but API and worker scale together.
- Reserving capacity at offer time blocks a slot for up to 30 s, but an accept can never exceed capacity.
- One offer at a time: predictable, slower than broadcasting when riders ignore offers.
- Straight-line ETA: no map cost, less accurate.
- Redis positions can be lost on restart; riders restore them within seconds.
- Client-supplied item prices exist only because the brief has no menu.
