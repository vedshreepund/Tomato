# Tomato v2 — Complete architecture and code walkthrough

A practical, file-by-file guide for Vedshree. Study the sections in order; run the examples in README.md. This is a production-oriented reference implementation, not a claim of production certification or a guarantee of hackathon scores.

## Chapter 1 — What problem are we solving?

Tomato handles 50,000 orders per day in one city. Average order arrival is about 0.58 orders/s, but peaks and test bursts matter much more. Riders ping every five seconds: 100 moving riders produce about 20 location writes/s, and 10,000 riders would produce about 2,000/s. We do not want each ping to update a SQL row and its indexes. Conversely, assigning a rider must be strictly consistent even when many workers try at once, so assignment belongs in a transactional database.

The design deliberately separates responsibilities:

```mermaid
flowchart LR
 C[Customers] --> LB[Nginx reverse proxy]
 R[Restaurants] --> LB
 D[Riders] --> LB
 LB --> API1[Express API replica]
 LB --> API2[Express API replica]
 API1 --> DB[(PostgreSQL)]
 API2 --> DB
 API1 --> RED[(Redis)]
 API2 --> RED
 DB --> Q[Dispatch queue]
 DB --> N[Notification queue]
 Q --> W[Dispatch worker replicas]
 N --> NW[Notifier replicas]
 W --> DB
 W --> RED
 NW --> RED
 RED --> API1
 RED --> API2
 API1 --> A[Authorized AI tool]
 A --> DB
```

- **PostgreSQL = truth.** Actors, menu prices, orders, payment event IDs, refund requests, capacity counters, offers and queue jobs.
- **Redis = fast ephemeral data.** Rider coordinates, last-seen timestamps, candidate lookup, rate limits and Pub/Sub delivery signals.
- **Independent processes.** API replicas serve HTTP; dispatch worker handles offers/expiration; notifier worker publishes state changes; maintenance prunes old data.
- **Nginx = ingress.** The public port routes requests to multiple API replicas. No sticky sessions are required; JWT is self-contained and tracking state can be rebuilt from PostgreSQL/Redis.

## Chapter 2 — TypeScript and professional folder architecture

```
tomato-v2/
  backend/
    src/
      config/env.ts
      types.ts
      db/
        index.ts
        migrate.ts
        migrations/001_initial.sql
        migrations/002_hardening.sql
      middleware/http.ts
      modules/
        auth/auth.routes.ts
        auth/rate-limit.ts
        menu/menu.routes.ts
        menu/menu.service.ts
        orders/order.routes.ts
        orders/order.service.ts
        payments/payment.routes.ts
        riders/location.service.ts
        riders/rider.routes.ts
        riders/route.algorithm.ts
        riders/route.service.ts
        dispatch/dispatch.service.ts
        dispatch/retry.ts
        tracking/payload.ts
        tracking/tracking.service.ts
        support/support.routes.ts
        eval/eval.routes.ts
      workers/queue.ts
      workers/dispatch.worker.ts
      workers/notification.worker.ts
      observability/log.ts
      observability/metrics.ts
      app.ts
      server.ts
      openapi.json
    tests/unit.test.ts
    tests/integration.test.ts
  ai/support.ts
  frontend/index.html
  frontend/styles.css
  frontend/app.ts
  frontend/docs-init.ts
  scripts/client.ts
  scripts/simulator.ts
  scripts/pay.ts
  scripts/admin.ts
  scripts/audit.ts
  scripts/maintenance.ts
  scripts/build-assets.ts
  infra/nginx/default.conf
  .github/workflows/ci.yml
  Dockerfile
  compose.yaml
  compose.production.yaml
  tsconfig.json
  package.json
  package-lock.json
```

Why TypeScript? A status can only be a known union; a rider has an explicit capacity; a queue job has a typed payload. For example:

```ts
type OrderStatus =
  | 'PLACED' | 'ACCEPTED' | 'READY'
  | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';

interface Actor {
  id: string;
  role: 'customer' | 'restaurant' | 'rider' | 'admin';
}
```

TypeScript catches invalid property access and incorrect types at build time. It does not validate incoming JSON at runtime; Zod does that job. The shared types live in types.ts. pg query generics describe the expected SQL result so access to orders, riders and offers is explicit. Strict TypeScript is enabled with noImplicitAny. Source imports end in .js because NodeNext compiles .ts files into executable ESM .js files. That is expected; do not change imports to .ts.

```powershell
npm run typecheck
npm run build
npm start
```

The build creates dist/, then copies HTML, CSS, OpenAPI JSON and migration SQL. Nothing generated or secret is committed. The Docker multi-stage build compiles TypeScript in the build image, then ships compiled output and runtime-only npm dependencies as a non-root user.

## Chapter 3 — Boot sequence, configuration and security

Entry point server.ts:

1. Process environment is parsed by config/env.ts.
2. PostgreSQL connection pool and Redis client are initialized.
3. Redis connects and database readiness is checked.
4. A single Redis subscriber connection powers this replica's SSE gateway.
5. Express listens on PORT.
6. On SIGTERM/SIGINT, streams close, HTTP server drains, clients disconnect and DB pool closes.

app.ts wires routes and middleware. Important order: request ID -> structured request logging/metrics -> Helmet/CORS -> raw payment webhook -> express.json -> regular signed-in routes -> docs/static UI -> error middleware. The raw webhook must be mounted before the JSON parser or the exact signed bytes may be lost.

config/env.ts has a Zod environment schema with superRefine checks. Production rejects ENABLE_EVAL=true, wildcard CORS, obvious/default signing secrets, the evaluator secret, weak secrets, repeated JWT/webhook secrets, default/placeholder DB credentials and invalid origins. HTTPS origins are required. Evaluation mode is independent: the known judge secret and unauthenticated actor seed hook are permitted only in a temporary isolated judging environment.

**Do not solve the security conflict by setting NODE_ENV=production and disabling the validator.** Use NODE_ENV=evaluation for the judge, then tear down or disable those test hooks. Production uses separate random secrets.

CORS controls browser cross-origin reads, not authorization. JWT verification, role checks and resource ownership remain mandatory. Helmet adds security headers. The Nginx proxy rewrites forwarded headers, and Express trusts exactly the configured number of proxy hops (1 in the local Compose topology; 0 when testing direct host API). Never expose API containers directly to untrusted traffic with proxy trust enabled. If there is an extra cloud ingress, configure the trusted ingress/real IP chain explicitly: the local Nginx config overwrites X-Forwarded-For with its peer, so an unidentified intermediary would otherwise make all requests look like one IP.

## Chapter 4 — Authentication and authorization

Files: modules/auth/auth.routes.ts, middleware/http.ts, modules/auth/rate-limit.ts.

### Register and login

Public registration creates only a customer. Password is validated by Zod and hashed with bcrypt (12 rounds and the bcrypt byte limit), not stored in plaintext. Admin provisions restaurant/rider accounts; restaurant can then add real menu entries. The admin bootstrap uses scripts/admin.ts; no public admin signup exists.

On login, fetch the actor by normalized email, bcrypt.compare, then sign JWT:

```ts
jwt.sign(
  { role },
  env.JWT_SECRET,
  { subject: id, algorithm: 'HS256', expiresIn: '24h',
    issuer: 'tomato', audience: 'tomato-api' }
);
```

Token payload is signed, not encrypted. Never put passwords, secrets or payment data into it.

### Authentication vs authorization

Authentication proves the token is valid. Authorization decides whether the caller can perform the operation. The auth middleware verifies signature, algorithm, issuer, audience, expiry, subject UUID and allowed role. It sets req.actor. The allow middleware restricts roles. The owner helper and checkAccess protect individual resources.

| Role | Allowed operations |
|---|---|
| customer | register, create own orders, read/track own orders, cancel pre-pickup, support |
| restaurant | manage own menu, accept paid own orders, mark READY, pre-pickup cancel, delay context |
| rider | location and offers only for self, accept own offer, pick up/deliver assigned order |
| admin | provision non-admin actors, ops alerts/refund queue, authorized administration |

A UUID alone is not authority; guessing someone's order ID cannot get its data. JWT is checked before attaching support's per-user quota.

### Rate limiting

Redis Lua increments the key and sets expiry only when the count first reaches one. This operation is atomic across API replicas. Auth routes use source IP; support routes run auth first and use req.actor.id, so customers behind the same NAT are not sharing one support quota. Failure of the rate limiter returns 503 rather than silently disabling enforcement. Limits intentionally do not throttle evaluator actor generation or normal high-frequency pings.

## Chapter 5 — Database schema and transactions

Files: db/migrations/*.sql, db/index.ts, db/migrate.ts, types.ts.

### Entity relationships

- actors (id, role, email, password_hash)
- restaurants (id FK actors, lat/lng)
- riders (id FK actors, capacity, active_load, reserved_load)
- menu_items (id, restaurant_id, sku, name, price_minor, active)
- orders (id, customer_id, restaurant_id, total, immutable priced item snapshot, pickup/drop coords, state, payment/refund state, assigned_rider_id, idempotency key/hash)
- offers (id, order_id, rider_id, status, expires_at)
- payment_events (provider event ID PK, order_id, amount, raw body hash, disposition)
- refund_requests (event_id UNIQUE, order_id, amount, reason, status)
- jobs (DISPATCH/EXPIRE, run_at, lease token/expiry, attempts, completion)
- notification_jobs (separate notification queue, same lease fields)
- order_events (append-only logical events)
- dispatch_alerts (one durable alert per order, resolved_at)
- schema_migrations (migration filename, checksum, applied time)

The rider invariant is enforced independently of application logic:

```sql
CHECK (active_load >= 0)
CHECK (reserved_load >= 0)
CHECK (active_load + reserved_load <= capacity)
```

For orders, one unique idempotency key is scoped to customer. Only one pending offer and one accepted offer per order are permitted via partial unique indexes.

### Transaction wrapper

```ts
const connection = await pool.connect();
try {
  await connection.query('BEGIN');
  const result = await fn(connection);
  await connection.query('COMMIT');
  return result;
} catch (err) {
  await connection.query('ROLLBACK');
  throw err;
} finally {
  connection.release();
}
```

All critical mutations (price snapshot/order, payment state/refund, order status, dispatch reservation/acceptance/expiry) use transactions. One process cannot see half of another process's committed operation. An external Redis call is not part of the DB transaction; Redis is not the authority.

The DB pool bounds connection, statement, lock and client query timeouts. A blocked row lock cannot hang an HTTP request indefinitely. Lock/statement timeout becomes 503. A queue transaction rolled back due to a timeout is retried using job backoff.

### Versioned migrations

001_initial.sql is the original schema. 002_hardening.sql adds the catalog, refund requests, notification queue, alerts and wakeup triggers; it migrates old NOTIFY jobs and flags historical paid cancellations. It does not rewrite historic item prices.

The migration runner gets a session advisory lock so only one process upgrades at a time, reads migration files in lexical order, checks SHA-256 checksum against schema_migrations, applies each file in its own transaction, and records it only after success. A migration that has already been applied is immutable. Migration connection has longer explicit timeouts than HTTP connections. For future changes create 003_..., never edit 001 or 002 on a deployed database.

## Chapter 6 — Server-authoritative menu and order creation

Files: menu/menu.routes.ts, menu/menu.service.ts, orders/order.service.ts, orders/order.routes.ts.

### Menu flow

A real restaurant first sets its catalog with POST /api/restaurants/:id/menu (restaurant owner/admin only). A menu entry stores price_minor in integer currency minor units: 19900 means INR 199.00. GET /api/restaurants/:id/menu returns active items and trusted price.

For evaluation, POST /api/eval/actors still returns exactly the required actors shape, with a demo menu seeded in the database: SKU meal at 199.00 and drink at 49.00. The actor response does not add menu fields; clients discover menus through the menu API or supply a known SKU.

### Create order

```http
POST /api/orders
Authorization: Bearer <customer jwt>
Idempotency-Key: <unique request key>
```

```json
{
  "restaurant_id": "restaurant UUID",
  "items": [{"menu_item_id":"menu item UUID","quantity":2}],
  "delivery": {"lat":26.225,"lng":78.19}
}
```

The server normalizes aliases, bounds item lines to 20, quantities per item to 20, and total quantity to 100; references must match active menu items from **that** restaurant. Menu names and SKUs have fixed maximum lengths. Client-provided total/price fields are ignored. Duplicate references are consolidated. Price computation uses exact integer minor units, then stores a numeric(12,2) amount with a snapshot of the menu ID, SKU, name, quantity and unit price. Pickup location comes from restaurant profile, not the customer's request.

The idempotency hash uses normalized restaurant, item references/quantities and delivery coordinates, not price. First check existing key before re-pricing; repeat with identical normalized content returns original order and total, even if the restaurant changed its price later. If concurrent requests race, unique(customer_id,idempotency_key) and INSERT ON CONFLICT protect the final write. Reusing a key with different normalized content returns 409.

Menu rows are read FOR SHARE while the order snapshot is written. An order never partly sees two versions of one menu item. This is why the client cannot pay INR 1 for a meal priced INR 199.

The supplied brief did not specify the order-create payload. We provide menu UUID, SKU and unambiguous name aliases for compatibility, and require item references. An evaluator that only supplies arbitrary total with no actual item selection would need to adopt the documented catalog payload; do not re-enable trusting client totals.

## Chapter 7 — Order state machine

PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED

Cancellation is possible from PLACED / ACCEPTED / READY, not after pickup, and only for allowed owners/admin. Every transition locks the order row. Illegal out-of-order transitions fail with 409. Role rules prevent customers from marking orders READY and unassigned riders from recording pickup. ACCEPTED requires payment_status=PAID.

READY creates the dispatch job in the *same transaction*. A crash after commit cannot leave an order READY without its durable job. Returning HTTP response does not wait for rider search. An authorized same-state retry is a no-op so repeated DELIVERED doesn't decrement load twice. Cancellation releases a pending offer reservation or an assigned active slot and marks payment refunds as required.

## Chapter 8 — Payments, replay safety and refund queue

File payments/payment.routes.ts; refund support in orders/order.service.ts.

Payment provider body:

```json
{"id":"provider event ID","type":"payment.succeeded","data":{"order_id":"UUID","amount":199}}
```

Header:

```
X-Signature: t=<unix seconds>,v1=<hex HMAC SHA256>
```

The HMAC input is exactly timestamp + "." + original raw body bytes. HMAC uses the shared webhook secret and timingSafeEqual. The timestamp tolerance is 300 seconds. Invalid signatures/stale timestamps reject before business processing. Compare provider amount to stored total in minor units. The route parses JSON only after verification.

Transaction sequence:
1. Lock order row.
2. Validate server-stored amount.
3. Insert event by unique provider ID, ON CONFLICT DO NOTHING.
4. If already processed with the same order and amount, return HTTP 200 with duplicate=true. If ID refers to a different payment, reject 409. No double mutation.
5. Normal paid checkout sets payment_status PAID and records event.
6. If order already CANCELLED or an additional distinct capture arrives for an already paid order, record the event, set refund_status REQUIRED and insert a unique refund request keyed by event ID.
7. When an existing paid order is cancelled, flag its payment events and create missing refund requests. A late webhook and cancellation serialize on the same order lock.

The accepted duplicate is a **validly signed fresh repeat**. A forged or stale signature still fails, including if it mentions an old event ID. This resolves the earlier conflict between idempotent provider retries and rejecting replay side effects.

Refunds are workflow flags: pending rows let ops reconcile real refunds later. No real provider or bank refund is sent by this mock. Admin can read GET /api/ops/refunds. The payment event and refund request persist even if a cancelled order receives a late valid capture. This is vital for financial auditability.

## Chapter 9 — Redis location store and offline riders

Files riders/location.service.ts, rider.routes.ts.

Incoming POST /api/riders/:id/location accepts numeric lat/lng, validates ranges, ensures the caller is the rider (or admin), then runs a single Lua script.

Redis keys use the same hash tag:
- {tomato:riders}:geo — coordinates, GEOADD / GEOSEARCH
- {tomato:riders}:seen — sorted set, score last server-accepted timestamp
- {tomato:riders}:location — hash, JSON coordinates + timestamp
- rider:<id> — Pub/Sub channel (ephemeral)

Lua atomically compares timestamp, writes geo, freshness/hash and publishes location signal. We don't write PostgreSQL on each ping. The backend uses server receipt time rather than blindly trusting device clock. At dispatch, GEOSEARCH finds nearby candidates in sorted distance order; a batched ZMSCORE validates freshness. An older device location arriving later can still be treated as newest by server receipt timestamp; a production GPS protocol should include validated monotonic device sequence and clock skew handling.

### Atomic pruning

Earlier, stale entries remained in GEO and consumed COUNT slots, hiding online riders farther away. Now a Lua script selects stale IDs by sorted-set score then removes those IDs from all three Redis data structures atomically. A new ping cannot interleave halfway through pruning. Batches are bounded to keep Redis responsive; maintenance runs every ten seconds, and candidate lookup also prunes. A freshness check remains the final filter if an entry becomes stale during lookup.

Riders silent for 60 seconds are ineligible. Their last location is no longer returned. An assigned rider becoming stale is not silently replaced; doing so could dispatch a second rider while first still carries the order. Ops recovery would require explicit handoff authorization.

## Chapter 10 — Dispatch concurrency: the highest-value module

Files dispatch/dispatch.service.ts, dispatch/retry.ts, workers/dispatch.worker.ts, workers/queue.ts.

### Durable jobs

jobs contains DISPATCH and EXPIRE only. notification_jobs contains order notifications. The worker does not run inside the Express process/HTTP request. Multiple replicas claim a batch with:

```sql
WITH selected AS (
  SELECT id FROM jobs
  WHERE completed_at IS NULL AND run_at <= clock_timestamp()
    AND (lease_until IS NULL OR lease_until <= clock_timestamp())
  ORDER BY run_at,id LIMIT $1 FOR UPDATE SKIP LOCKED
)
UPDATE jobs j
SET lease_until=clock_timestamp()+interval '45 seconds',
    lease_token=gen_random_uuid(), attempts=attempts+1
FROM selected s WHERE j.id=s.id RETURNING j.*;
```

A lease protects a claimed job; if a process dies, another can reclaim after 45 seconds. A token prevents a stale worker from updating a job claimed by somebody else. The actual job mutation and completed_at change are committed atomically.

### No double assignment

1. Worker reads nearest fresh riders from Redis outside transaction.
2. Lock order row FOR UPDATE, confirm READY, unassigned, no pending offer.
3. Use unnest candidates WITH ORDINALITY to select closest free rider, FOR UPDATE OF rider SKIP LOCKED. This avoids one SQL query per candidate and skips locked rows instead of serializing all dispatch traffic.
4. Increment reserved_load. The DB CHECK rejects capacity overflow.
5. Insert exactly one pending offer, with expires_at based on PostgreSQL clock + 30 seconds.
6. Create EXPIRE job within the same transaction.
7. Rider acceptance authenticates rider, checks online freshness, locks order then offer then rider. Converts one reserved slot to active slot and sets assignment. Final UPDATE checks expires_at again **after** acquiring the rider lock.
8. Unique partial indexes prohibit duplicate pending and accepted offers for each order.

The row lock ordering is consistent (order -> offer -> rider where applicable). A timeout worker and accept request compete on the same order; a late accept rejects with 409 even if expiration processing is temporarily delayed. If acceptance succeeds, the expiry job sees ACCEPTED and does nothing. If expiry wins, it releases the pending slot and enqueues the next dispatch.

Example: rider capacity 2, active 1, reserved 1. Even if 20 workers compete, the rider constraint ensures no third slot. Only when delivery or cancellation releases a slot can an additional offer reserve it.

### Retry/backoff

When nobody is eligible, the retry count is stored in durable job payload. Delay grows 2, 4, 8, 16, 32, 60 seconds and then stays at 60. It avoids creating a job every two seconds forever. Candidate cap expands from 500 toward 5000 on failures. A cooldown prevents repeatedly offering to the same rider for 90 seconds.

At DISPATCH_ALERT_THRESHOLD (default 5 consecutive misses), write a durable dispatch_alerts row and structured warning. Update failure count on subsequent retries. Admin and Prometheus can see unresolved alerts. Assignment/cancellation resolves it. The alert is visible/recorded, not an external SMS/PagerDuty escalation. Orders still retry until assigned or cancelled.

Under concurrency, SKIP LOCKED may select the next-nearest available rider rather than wait for the nearest locked row. That latency tradeoff is intentional. Beyond one city, partition by service zone, introduce fairness and capacity-aware indexes/queues and tune pools. Do not assert production throughput without measured workload results.

## Chapter 11 — LISTEN/NOTIFY, notification separation and reliability

The old 100ms busy poll was wasteful. Every insert or reschedule in jobs or notification_jobs fires a PostgreSQL trigger that calls pg_notify on the corresponding channel. PostgreSQL delivers the notification after commit. Worker queue.ts uses a dedicated pg.Client for LISTEN, plus a generation counter and waiters to avoid a missed wakeup between checking the queue and sleeping.

Workers claim due work immediately on notifications; if no work, compute next scheduled due time and wait (minimum contention floor, maximum 5-second fallback poll). A scheduled expiry can wake at its database due time even without a new insert. LISTEN/NOTIFY is only a wakeup, not a durable queue; the actual job is a DB row. Reconnect and slow fallback recover from missed notifications.

Notifiers publish order:<id> after durable job creation, then mark notification completed. Publication is at-least-once because Redis and PostgreSQL cannot commit one shared transaction. A crash after publish before completion may publish duplicate signals: SSE readers treat those as snapshot refreshes, so duplicate signals are harmless. Independent notification workers cannot block the dispatch pool of job handlers.

## Chapter 12 — SSE tracking and privacy

Files tracking/tracking.service.ts, tracking/payload.ts.

GET /api/orders/:id/track is authorized exactly like order read. SSE uses an open HTTP response with Content-Type text/event-stream. First message is a real order snapshot, later messages refresh it.

Old implementation had one timer and one DB query per browser, subscribed to wildcard channels, could drop updates while refreshing, and could keep sending rider coordinates after delivery.

New design:
- A replica has one Redis subscriber connection.
- Map order ID -> Group of local SSE clients. Different orders are independent; multiple clients watching the same order share a DB refresh.
- Subscribe to exact order:<id> channels only for groups with local viewers. Subscribe to rider:<id> only while a watched live order is assigned to that rider.
- Refcount maps and serialized subscribe/unsubscribe operations avoid leaked subscriptions when clients disconnect.
- Register close/aborted callbacks before the initial asynchronous read. No per-client timer. Shared heartbeat every 15s (no database poll); shared reconciliation every 30s per distinct order, not per client.
- If an update arrives while refresh is in flight, dirty=true forces another loop. Do not discard it. Group refresh reads real DB status and fetches latest Redis location if live.
- Every rider signal triggers authoritative status read for its active local group, preventing continued publication from cached terminal assignments.
- Do not send large item arrays in SSE; each event is a compact snapshot. Backpressure closes a slow client's stream instead of retaining unbounded buffers. Client can reconnect to fresh snapshot.
- For DELIVERED or CANCELLED, payload suppresses rider_location, rider_online=false, drops rider subscription, broadcasts terminal snapshot and closes the stream. On reconnect to a terminal order, send terminal snapshot then close again.
- Pub/Sub missed due to a network outage heals by reconciliation. Signals are not durable event history.

Location/status snapshots reflect the authoritative read time. No distributed system promises a zero-microsecond ordering boundary between commit and packets already in flight; terminal status is rechecked on location signals, and the terminal snapshot stops future live streaming. Support likewise never reads Redis position for a terminal order.

ETA is straight-line Haversine distance with road multiplier 1.25, estimated moving speed 22 km/h, and pickup handling allowance. Before pickup estimate rider->restaurant->customer. After pickup estimate rider->customer. Stale/offline rider means null ETA. This is a transparent approximation, not actual traffic or road routing.

## Chapter 13 — AI support: tool boundary, not hallucinations

Files support/support.routes.ts, ai/support.ts.

POST /api/support/ask accepts question plus optional order ID. If customer omits the ID, resolve their latest order. Authenticate, authorize ownership, and only then allow optional model intent classification. The server-controlled get_order_context tool loads current order facts and fresh location when live. No model-controlled arbitrary query, SQL, order ID or role is allowed.

The optional model is configured by AI_API_KEY, AI_BASE_URL, AI_MODEL. A 2.5-second timeout and validated structured tool-call schema classify intent tracking/delay. If model is unavailable, a deterministic classifier chooses the same validated tool. The final answer is constructed from returned data; model-generated unverified factual text is not used. No order location or customer record is sent to the optional external model; it sees the question for intent classification.

Automatic ops reason categories include payment pending, restaurant acceptance pending, food preparation, rider assignment pending, stale rider location, waiting for pickup, in transit, cancelled, delivered, unknown. These are evidence-based workflow stages, not actual inferred accidents/traffic/weather. No reliable promised delivery deadline exists in the challenge, so a delay reason is a recorded stage, not proof a deadline was violated.

Terminal order returns status and a message that tracking ended, and eta_seconds:null in support. It never reveals a current rider coordinate or stale ETA. GET /api/support/delays/:id is restaurant/admin access-controlled. The unit and integration tests intentionally verify grounded factual state and terminal redaction.

## Chapter 14 — Basic frontend and route bonus

frontend/app.ts calls the same public endpoints as the evaluator. Type-only imports describe browser API results; no server module or secret is bundled in the browser. Create demo actors, GET menu, place order by menu item UUID, pay through the signed CLI (no webhook secret exposed to frontend), accept/ready, poll offers, assign rider, subscribe SSE via authenticated fetch, send pings, pick up/deliver, ask support.

The UI does not claim to be a road map. Its schematic visual illustrates rider movement and displays real received coordinates/ETA. Terminal status hides the rider dot.

Bonus: GET /api/riders/:id/route computes ordered stops for active assigned orders, respecting pickup-before-dropoff. With two orders, enumerate feasible stop permutations and select the minimum straight-line distance; larger capacities use greedy feasible choice. This is an approximate route planner, not traffic routing or a guaranteed route-aware assignment optimizer. It does not undermine the nearest-rider mandatory dispatch behavior. Surge-aware assignment is still not implemented; do not claim those bonus points. Rate limiting is included.

## Chapter 15 — Scaling, observability and operations

### Compose topology

```powershell
docker compose up -d --build --scale api=2 --scale worker=2 --scale notifier=2
docker compose ps
docker compose logs -f api worker notifier
```

Nginx 1.28 upstream uses Docker DNS and least_conn, no buffering for SSE, 75s proxy read timeout (shared heartbeat every 15s). APIs only expose internal port. Worker replicas independently compete on SKIP LOCKED. One migration job and one maintenance process complete the topology. The local DB and Redis expose loopback ports for direct development, not public ports.

For production use external managed PostgreSQL/Redis and private networking (for example RDS and ElastiCache). The production compose sample does not provision cloud services or TLS. Supply actual connection URLs and independent secrets via .env.production or a secret manager, ensure proxy topology is trusted, use HTTPS ingress, restrict database/cache endpoints and metrics access. If TLS ingress sits behind a proxy, configure real-IP trust carefully instead of assuming hop count. Size DB connections per replica to DB limits; 20 each is a demo default, not universal production tuning.

### Readiness and bounded failures

/health means process alive. /ready checks Redis isReady and ping plus SELECT 1 under bounded timeouts. Redis offline queue disabled; unavailable commands fail rather than waiting for reconnection. Redis timeout and DB lock/statement/connection timeouts prevent unbounded requests. API may return 503 during dependency outage; worker retry and job lease recover safely.

/metrics exposes Prometheus-shaped text: HTTP requests count/duration sum, active SSE clients/orders/subscriptions, pending and due jobs, oldest due lag, unresolved dispatch alerts, pending refunds and database up. In production require admin access. API request metrics are **per replica** while DB queue gauges are shared, so scrape replicas separately and do not sum shared queue gauges. No tracing/central dashboard/alert delivery service is included. Structured JSON logs include timestamps, request IDs, controlled route names, status, duration, worker errors, retries and alerts; never log token/raw signed body or exact rider coordinate.

The maintenance worker prunes stale riders every 10 seconds. Every hour it deletes completed (never unfinished) dispatch and notification jobs older than seven days in batches of at most 10,000 (up to 10 batches per table per pass), under advisory lock. A separate retention and regulatory policy is needed for order and payment records. Tune worker replica counts, retention, autovacuum and pool sizes with measured workload.

## Chapter 16 — API checklist and error format

| Endpoint | Input | Effect |
|---|---|---|
| POST /api/eval/actors | exact supplied actor counts, near, rider_capacity | evaluation seed only |
| POST /api/auth/register | email,password | customer |
| POST /api/auth/login | email,password | JWT |
| POST /api/auth/provision | role,email,password, profile | admin only |
| GET /api/restaurants/:id/menu | bearer | active menu |
| POST /api/restaurants/:id/menu | sku,name,price_minor,active | own menu upsert |
| POST /api/orders | bearer, Idempotency-Key, restaurant_id/items/delivery | server-priced PLACED order |
| GET /api/orders/:id | bearer | authorized snapshot |
| POST /api/orders/:id/status | status | state machine |
| POST /api/riders/:id/location | lat,lng | atomic Redis ping |
| GET /api/riders/:id/offers | bearer | exact offers envelope |
| POST /api/riders/:id/offers/:offerId/accept | bearer | atomic assignment |
| GET /api/orders/:id/track | bearer | SSE |
| POST /api/payments/webhook | signed raw JSON | idempotent payment/refund flag |
| POST /api/support/ask | question, order_id | grounded support |
| GET /api/support/delays/:id | bearer | ops classification |
| GET /api/riders/:id/route | bearer | route stops |
| GET /api/ops/dispatch-alerts | admin | open alerts |
| GET /api/ops/refunds | admin | refund flags |
| GET /docs | none | Swagger UI |
| GET /health, /ready, /metrics | see mode | operability |

Consistent error: { "error": { "code": "PAYMENT_REQUIRED", "message": "...", "request_id": "...", "details": [...] } }. HTTP 400 validation, 401 auth/signature, 403 authorization, 404 missing, 409 business conflict, 429 quota, 503 dependency busy/unavailable.

## Chapter 17 — Tests, results and evaluation

Unit tests (8): grounded tool call, terminal support redaction, stale reason classification, two-order routing precedence, exponential retry, production secret restrictions, authoritative price/hash and item limit, terminal tracking redaction.

Integration tests (8): concurrent idempotent creation/price/refund/signing; parallel offer acceptance/cap; expiration/late accept; compact terminal SSE/AI; stale rider; menu repricing and idempotent snapshot; user-isolated support quotas; no-rider alert and cancellation resolution. The scripts simulate the 300-orders/100-riders/2-min workload and audit authoritative invariants. CI includes multiple API/worker/notifier replicas and Redis outage readiness.

Verified in preparation: strict compile, 8 unit tests, audit 0 runtime vulnerabilities, PostgreSQL 16 fresh migration execution + repeated no-op, legacy v1 upgrade with NOTIFY migration and historical cancellation refund, actual DB/HTTP smoke test (ten concurrent idempotent creates, tampered prices ignored, unpaid acceptance rejected, repeated signed payment returned 200, paid cancellation/late payment refund persisted, LISTEN/NOTIFY signal, two competing reservation jobs with one-slot rider, terminal SSE, bounded 503 readiness). All audit violation counts were zero for that smoke test. Full Redis/Docker integration and 300-order benchmark still require actual local/CI execution; no measured dispatch SLA is claimed. Temporary PostgreSQL was used locally; Redis server download was not completed.

### Walkthrough answers to judges

- **How prevent double assignment?** Order row lock, unique partial offer indexes, reservation+active constraint, one transaction for offer accept and counters; worker leases handle retries.
- **What if rider accepts after 30 seconds?** Database clock check after locks and again at UPDATE; late accept returns 409, expiration job releases reservation and redispatches.
- **How do location writes scale?** Redis atomic GEO/ZSET/hash writes; no SQL ping update; batched freshness read; stale prune; dynamic SSE subscriptions.
- **How handle provider duplicate and refunds?** HMAC raw verification, unique event ID, acknowledged valid duplicate; cancelled captured payment durable refund row with event ID uniqueness.
- **What if Redis goes down?** Readiness returns 503 quickly; location/limit requests fail closed; durable PostgreSQL jobs remain; reconnect and retry. Track status can still be shown with no location; no fabricated ETA.
- **How scale dispatch and tracking?** Independent leased queues, LISTEN/NOTIFY, multiple replicas behind Nginx, one refresh per local order group.
- **How is AI grounded?** Authenticated, server-owned read tool only; optional model selects intent; deterministic factual answer from real state.

Do not publish secrets, don't submit simulated numbers as measured results, and don't expose evaluation hooks on normal production. The strongest evaluation evidence is a green CI run, zero invariant violations, signed webhook retries/refund demo, real live SSE, and a screenshot/recording of multiple API and worker replicas.
