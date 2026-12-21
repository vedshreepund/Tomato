-- Version 2 upgrades the v1 schema in place.
CREATE TABLE menu_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 restaurant_id uuid NOT NULL REFERENCES restaurants(id),
 sku text NOT NULL CHECK (length(sku) BETWEEN 1 AND 80),
 name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
 price_minor bigint NOT NULL CHECK (price_minor BETWEEN 1 AND 100000000),
 active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(restaurant_id,sku)
);
CREATE INDEX menu_restaurant_active ON menu_items(restaurant_id) WHERE active;
-- Existing production restaurants must explicitly populate their real menu.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_status text NOT NULL DEFAULT 'NONE' CHECK(refund_status IN ('NONE','REQUIRED','REFUNDED'));
ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS disposition text NOT NULL DEFAULT 'APPLIED' CHECK(disposition IN ('APPLIED','REFUND_REQUIRED'));
CREATE TABLE refund_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 order_id uuid NOT NULL REFERENCES orders(id),
 event_id text NOT NULL UNIQUE REFERENCES payment_events(id),
 amount numeric(12,2) NOT NULL,
 reason text NOT NULL,
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','REFUNDED')),
 created_at timestamptz NOT NULL DEFAULT now()
);
-- Durable refund reconciliation for historic paid cancellations.
UPDATE payment_events p SET disposition='REFUND_REQUIRED' FROM orders o WHERE p.order_id=o.id AND o.status='CANCELLED';
INSERT INTO refund_requests(order_id,event_id,amount,reason)
 SELECT p.order_id,p.id,p.amount,'CANCELLED_ORDER' FROM payment_events p JOIN orders o ON o.id=p.order_id
 WHERE o.status='CANCELLED' ON CONFLICT DO NOTHING;
UPDATE orders SET refund_status='REQUIRED' WHERE status='CANCELLED' AND payment_status='PAID';
CREATE TABLE notification_jobs (
 id bigserial PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id),
 payload jsonb NOT NULL DEFAULT '{}', run_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 attempts integer NOT NULL DEFAULT 0, lease_until timestamptz, lease_token uuid,
 completed_at timestamptz,last_error text
);
INSERT INTO notification_jobs(order_id,payload,run_at,attempts,completed_at,last_error)
 SELECT order_id,payload,run_at,attempts,completed_at,last_error FROM jobs WHERE kind='NOTIFY';
DELETE FROM jobs WHERE kind='NOTIFY';
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_kind_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check CHECK(kind IN ('DISPATCH','EXPIRE'));
CREATE INDEX notification_jobs_ready_idx ON notification_jobs(run_at,id) WHERE completed_at IS NULL;
CREATE TABLE dispatch_alerts (
 order_id uuid PRIMARY KEY REFERENCES orders(id),
 failure_count integer NOT NULL, reason text NOT NULL, first_seen_at timestamptz NOT NULL DEFAULT now(),
 last_seen_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz
);
CREATE INDEX dispatch_alerts_open_idx ON dispatch_alerts(first_seen_at) WHERE resolved_at IS NULL;
CREATE OR REPLACE FUNCTION wake_dispatch_jobs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_notify('tomato_dispatch_jobs',''); RETURN NEW; END $$;
CREATE OR REPLACE FUNCTION wake_notification_jobs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_notify('tomato_notification_jobs',''); RETURN NEW; END $$;
CREATE TRIGGER dispatch_job_wakeup AFTER INSERT OR UPDATE OF run_at ON jobs FOR EACH STATEMENT EXECUTE FUNCTION wake_dispatch_jobs();
CREATE TRIGGER notification_job_wakeup AFTER INSERT OR UPDATE OF run_at ON notification_jobs FOR EACH STATEMENT EXECUTE FUNCTION wake_notification_jobs();
