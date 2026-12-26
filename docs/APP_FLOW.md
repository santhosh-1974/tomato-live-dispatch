# 03 App Flow

## Core journey
```mermaid
flowchart TD
  A[Customer places order] --> B{Idempotency key seen?}
  B -- yes --> C[Return same order]
  B -- no --> D[PLACED]
  D --> E{Signed payment valid?}
  E -- no --> D
  E -- yes --> F[Restaurant accepts: ACCEPTED]
  F --> G[READY]
  G --> H{Eligible rider nearby?}
  H -- no --> I[Wait 5 s] --> H
  H -- yes --> J[Offer for 30 s]
  J --> K{Accepted in time?}
  K -- no --> H
  K -- yes --> L[Rider assigned]
  L --> M[PICKED_UP] --> N[DELIVERED]
```

## Web screens (small demo client)
| Step | Screen | User action | System response | Failure states |
|---|---|---|---|---|
| 1 | Home | Read what it does, sign in or open API docs | | |
| 2 | Sign in | Email and password | Route by role | Wrong password, rate limited |
| 3 | My orders | Pick an order | Open tracking | No orders, load failed with retry |
| 4 | Tracking | Watch, ask a question | Status, rider position, ETA | Reconnecting, no rider yet, cancelled, not found, no access, session expired |
| 5 | Privacy, Terms | Read | Static pages | |

Restaurant and rider actions are done through the API or simulator.
Another user's order id returns 403 and the screen says "You do not have access to this order."
