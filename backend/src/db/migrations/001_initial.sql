CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS actors (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 role text NOT NULL CHECK (role IN ('customer','restaurant','rider','admin')),
 email text UNIQUE, password_hash text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS restaurants (
 id uuid PRIMARY KEY REFERENCES actors(id),
 lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
 lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180)
);
CREATE TABLE IF NOT EXISTS riders (
 id uuid PRIMARY KEY REFERENCES actors(id),
 capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 20),
 active_load integer NOT NULL DEFAULT 0 CHECK (active_load >= 0),
 reserved_load integer NOT NULL DEFAULT 0 CHECK (reserved_load >= 0),
 CHECK (active_load + reserved_load <= capacity)
);
CREATE TABLE IF NOT EXISTS orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES actors(id),
 restaurant_id uuid NOT NULL REFERENCES restaurants(id),
 status text NOT NULL DEFAULT 'PLACED' CHECK (status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
 payment_status text NOT NULL DEFAULT 'PENDING' CHECK (payment_status IN ('PENDING','PAID')),
 total numeric(12,2) NOT NULL CHECK (total > 0),
 items jsonb NOT NULL DEFAULT '[]',
 pickup_lat double precision NOT NULL CHECK (pickup_lat BETWEEN -90 AND 90),
 pickup_lng double precision NOT NULL CHECK (pickup_lng BETWEEN -180 AND 180),
 drop_lat double precision NOT NULL CHECK (drop_lat BETWEEN -90 AND 90),
 drop_lng double precision NOT NULL CHECK (drop_lng BETWEEN -180 AND 180),
 assigned_rider_id uuid REFERENCES riders(id),
 assigned_at timestamptz,
 ready_at timestamptz,
 picked_up_at timestamptz,
 delivered_at timestamptz,
 idempotency_key text NOT NULL, request_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(customer_id,idempotency_key),
 CHECK (status NOT IN ('PICKED_UP','DELIVERED') OR assigned_rider_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS orders_rider_active_idx ON orders(assigned_rider_id) WHERE status IN ('READY','PICKED_UP');
CREATE INDEX IF NOT EXISTS orders_customer_idx ON orders(customer_id,created_at DESC);
CREATE TABLE IF NOT EXISTS offers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 order_id uuid NOT NULL REFERENCES orders(id),
 rider_id uuid NOT NULL REFERENCES riders(id),
 status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','EXPIRED','CANCELLED')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 resolved_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_offer_per_order ON offers(order_id) WHERE status='PENDING';
CREATE UNIQUE INDEX IF NOT EXISTS one_accepted_offer_per_order ON offers(order_id) WHERE status='ACCEPTED';
CREATE INDEX IF NOT EXISTS rider_pending_offers ON offers(rider_id,expires_at) WHERE status='PENDING';
CREATE INDEX IF NOT EXISTS offer_history ON offers(order_id,rider_id,created_at DESC);
CREATE TABLE IF NOT EXISTS payment_events (
 id text PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id),
 amount numeric(12,2) NOT NULL, body_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS jobs (
 id bigserial PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('DISPATCH','EXPIRE','NOTIFY')),
 order_id uuid NOT NULL REFERENCES orders(id),
 payload jsonb NOT NULL DEFAULT '{}',
 run_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 attempts integer NOT NULL DEFAULT 0,
 lease_until timestamptz, lease_token uuid,
 completed_at timestamptz, last_error text
);
CREATE INDEX IF NOT EXISTS jobs_ready_idx ON jobs(run_at,id) WHERE completed_at IS NULL;
CREATE TABLE IF NOT EXISTS order_events (
 id bigserial PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id),
 type text NOT NULL, data jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_order_idx ON order_events(order_id,id);
