CREATE TABLE worker_health (
 kind text PRIMARY KEY,
 last_poll timestamptz NOT NULL
);
