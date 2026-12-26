CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY,
  role text NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin')),
  name text NOT NULL,
  email text UNIQUE,
  password_hash text,
  lat double precision,
  lng double precision,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE riders (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  capacity integer NOT NULL CHECK (capacity > 0),
  load integer NOT NULL DEFAULT 0 CHECK (load >= 0 AND load <= capacity)
);

CREATE TABLE orders (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES users(id),
  restaurant_id uuid NOT NULL REFERENCES users(id),
  rider_id uuid REFERENCES users(id),
  status text NOT NULL CHECK (
    status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')
  ),
  payment_status text NOT NULL CHECK (payment_status IN ('PENDING', 'PAID')),
  total integer NOT NULL CHECK (total > 0),
  items jsonb NOT NULL,
  drop_lat double precision,
  drop_lng double precision,
  prep_minutes integer NOT NULL DEFAULT 15 CHECK (prep_minutes >= 0),
  refund_required boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  ready_at timestamptz,
  picked_up_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz
);

CREATE TABLE offers (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  rider_id uuid NOT NULL REFERENCES riders(user_id),
  status text NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  responded_at timestamptz
);

CREATE TABLE idempotency_keys (
  customer_id uuid NOT NULL REFERENCES users(id),
  key text NOT NULL,
  request_hash text NOT NULL,
  order_id uuid REFERENCES orders(id),
  PRIMARY KEY (customer_id, key)
);

CREATE TABLE payment_events (
  id text PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  type text NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_events (
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  type text NOT NULL,
  actor_id uuid REFERENCES users(id),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX one_pending_offer ON offers(order_id) WHERE status = 'PENDING';
CREATE INDEX offers_rider_pending ON offers(rider_id) WHERE status = 'PENDING';
CREATE INDEX offers_expiry ON offers(expires_at) WHERE status = 'PENDING';
CREATE INDEX offers_order_rider ON offers(order_id, rider_id, expires_at DESC);
CREATE INDEX orders_unassigned ON orders(ready_at) WHERE status = 'READY' AND rider_id IS NULL;
CREATE INDEX orders_customer ON orders(customer_id, created_at DESC);
CREATE INDEX orders_restaurant_active ON orders(restaurant_id, status) WHERE status IN ('READY', 'ACCEPTED');
CREATE INDEX events_order ON order_events(order_id, id);
