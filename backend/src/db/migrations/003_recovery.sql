ALTER TABLE orders ADD COLUMN version integer NOT NULL DEFAULT 1;
CREATE FUNCTION increment_order_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.version:=OLD.version+1; RETURN NEW; END $$;
CREATE TRIGGER order_version BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION increment_order_version();
ALTER TABLE restaurants ADD COLUMN accepting_orders boolean NOT NULL DEFAULT true, ADD COLUMN delivery_radius_km double precision CHECK(delivery_radius_km>0);
CREATE INDEX order_ready_age ON orders(ready_at) WHERE status='READY' AND assigned_rider_id IS NULL;
CREATE INDEX job_active_order ON jobs(order_id,kind) WHERE completed_at IS NULL;
CREATE INDEX job_cleanup ON jobs(completed_at) WHERE completed_at IS NOT NULL;
CREATE INDEX notification_cleanup ON notification_jobs(completed_at) WHERE completed_at IS NOT NULL;
CREATE INDEX refund_open ON refund_requests(created_at) WHERE status='PENDING';
CREATE INDEX payment_order ON payment_events(order_id);
ALTER TABLE payment_events ADD COLUMN capture_id text UNIQUE;
CREATE TABLE payment_review(event_id text PRIMARY KEY, order_id uuid NOT NULL, amount numeric NOT NULL, body_hash text NOT NULL, reason text NOT NULL, created_at timestamptz DEFAULT now());
CREATE TABLE refund_receipts(event_id text PRIMARY KEY REFERENCES refund_requests(event_id), reference text UNIQUE NOT NULL, confirmed_at timestamptz DEFAULT now());
CREATE TABLE rider_watch(order_id uuid PRIMARY KEY REFERENCES orders(id), rider_id uuid NOT NULL, missing_since timestamptz NOT NULL DEFAULT now());
CREATE VIEW zone_pressure AS
WITH demand AS (SELECT floor(pickup_lat*50) x,floor(pickup_lng*50) y,count(*) waiting,min(ready_at) oldest FROM orders WHERE status='READY' AND assigned_rider_id IS NULL GROUP BY 1,2)
SELECT *,waiting>=5 AND oldest<now()-interval '30 seconds' AS surge FROM demand;
