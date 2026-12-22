ALTER TABLE restaurants ADD COLUMN name text, ADD COLUMN address text;
ALTER TABLE menu_items ADD COLUMN description text, ADD COLUMN category text;
CREATE TABLE saved_addresses (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES actors(id),
 label text NOT NULL, address text NOT NULL,
 lat double precision NOT NULL CHECK(lat BETWEEN -85.05112878 AND 85.05112878),
 lng double precision NOT NULL CHECK(lng BETWEEN -180 AND 180),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX addresses_by_customer ON saved_addresses(customer_id,created_at DESC);
CREATE INDEX kitchen_queue ON orders(restaurant_id,created_at DESC);
CREATE INDEX customer_history ON orders(customer_id,created_at DESC);
