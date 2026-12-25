# Tomato — Architecture and implementation walkthrough

[Home](README.md) · [API](docs/API_AND_INTEGRATION.md) · [Reliability](docs/SECURITY_AND_RELIABILITY.md) · [Operations](docs/DEPLOYMENT_RUNBOOK.md)

## 1. Design objectives and trust boundaries

Tomato is an asynchronous dispatch system. At the target of 50,000 orders/day, mean arrivals are 0.579 orders/sec, but mean throughput hides meal-time bursts. The evaluation workload (300 orders over two minutes) averages 2.5 orders/sec, plus 100 riders sending every five seconds (20 pings/sec) and offer polling, tracking, payment and kitchen traffic. Those rates do not certify capacity: use measured peaks, connection budgets and latency percentiles.

Business state and fast-changing telemetry have different consistency requirements.

| Component | Owns | Does not own |
|---|---|---|
| Express API | Input validation, authorization, transactional business commands, queries, SSE | Synchronous rider selection on READY |
| PostgreSQL | Orders, state, money, offer reservations, jobs, event history, actors, menus, addresses | High-frequency GPS history |
| Redis | Latest position, geospatial search, online freshness, notification fanout, rate counters | Authoritative assignment or payment |
| Dispatch worker | Candidate selection, offer creation, expiration | UI or payment processing |
| Notification worker | Publish durable order-change notifications | Business state transitions |
| Maintenance | Offline assignment reconciliation, stale telemetry removal, completed-job cleanup | Reassignment of food already picked up without operator intervention |
| AI | Authorized, read-only support phrasing | Actions, financial authority, invented causes |
| Browser | Presentation, GPS input and API calls | Price, security or assignment authority |

```mermaid
flowchart TB
  subgraph Clients
    Customer
    Restaurant
    Rider
    Admin
  end
  Clients --> Proxy["HTTPS reverse proxy"]
  Proxy --> Api["Express API"]
  Api --> PG[("PostgreSQL")]
  Api --> Redis[("Redis")]
  Api --> LLM["Optional provider"]
  PG --> Q["Dispatch / expiry worker"]
  Q --> Redis
  Q --> PG
  PG --> N["Notification worker"]
  N --> Redis
  Redis --> SSE["SSE gateway"]
  PG --> SSE
  SSE --> Customer
  Maint["Maintenance"] --> PG
  Maint --> Redis
```

## 2. Data model

Migrations under [backend/src/db/migrations](backend/src/db/migrations) are applied in lexical order under a database advisory lock, in transactions, and recorded by SHA-256 checksums. Existing applied scripts are immutable. Add a new migration instead of editing one already recorded. At startup the migrator exits on a checksum mismatch or SQL error; children are not started by the supervisor until migration succeeds.

```mermaid
erDiagram
  ACTORS ||--o| RESTAURANTS : role
  ACTORS ||--o| RIDERS : role
  ACTORS ||--o{ ORDERS : customer
  ACTORS ||--o{ SAVED_ADDRESSES : owns
  RESTAURANTS ||--o{ MENU_ITEMS : owns
  RESTAURANTS ||--o{ ORDERS : prepares
  RIDERS o|--o{ ORDERS : assigned
  RIDERS ||--o{ OFFERS : receives
  ORDERS ||--o{ OFFERS : has
  ORDERS ||--o{ JOBS : dispatch
  ORDERS ||--o{ NOTIFICATION_JOBS : changes
  ORDERS ||--o{ ORDER_EVENTS : timeline
  ORDERS ||--o{ PAYMENT_EVENTS : captures
  PAYMENT_EVENTS ||--o| REFUND_REQUESTS : requires
  REFUND_REQUESTS ||--o| REFUND_RECEIPTS : confirms
  ORDERS ||--o| DISPATCH_ALERTS : flags
  ORDERS ||--o| RIDER_WATCH : monitors
```

| Table / view | Role and critical constraints |
|---|---|
| actors | UUID, role CHECK, unique email, optional bcrypt hash for synthetic actors |
| restaurants | Actor FK, coordinates, business name/address, accepting_orders, nullable positive delivery radius |
| riders | Actor FK, capacity 1–20, active_load and reserved_load nonnegative, sum <= capacity |
| menu_items | Restaurant FK, unique restaurant/SKU; integer minor price, active flag, category and description |
| orders | Customer/restaurant/rider FK, status and payment CHECKs, numeric total, item snapshot JSONB, pickup/drop coordinates, version, timestamps, unique customer/idempotency key; picked-up/delivered orders require rider |
| offers | Order/rider FK, deadline, terminal resolution; partial unique indexes for PENDING and ACCEPTED |
| jobs | Durable DISPATCH and EXPIRE work, run_at, attempts, lease_until, lease_token, completed_at, error, JSON payload |
| notification_jobs | Independent durable publish queue with leases |
| order_events | Append-only application timeline of state, payment and dispatch events |
| payment_events | Unique event ID and optional capture ID, numeric amount, original body hash, disposition |
| payment_review | Unknown order or mismatched amount, retained for reconciliation (not required to reference existing order) |
| refund_requests | Unique event reference, amount, reason, PENDING/REFUNDED |
| refund_receipts | Unique external reference and event identity, confirmation time |
| dispatch_alerts | One durable alert per order with failure history, reason and resolution |
| rider_watch | One tracked absence per order; rider identity and missing_since |
| saved_addresses | Customer-owned label/address and coordinates; owner-scoped queries |
| schema_migrations | Filename, checksum, applied time |
| zone_pressure | View of unassigned READY demand by coarse coordinate cell, waiting count and oldest ready timestamp |

Migration responsibilities: 001 initial actors/orders/offers/jobs/payment/events and constraints; 002 menu, refund reconciliation, separate notifications, alerts and wakeup triggers; 003 order version, serviceability, capture/review/receipt tables, recovery and indexes; 004 restaurant/menu metadata, saved addresses and kitchen/history indexes.

Important indexes: orders_customer_idx / customer_history, kitchen_queue, orders_rider_active_idx, order_ready_age, one_pending_offer_per_order, one_accepted_offer_per_order, rider_pending_offers, offer_history, jobs_ready_idx, notification_jobs_ready_idx, job_active_order, completed-job cleanup indexes, events_order_idx, refund_open, payment_order, addresses_by_customer. Partial indexes focus on active work rather than indexing every historical row equally. Indexes increase write/storage cost; confirm query plans using representative cardinalities.

## 3. Ordering and price integrity

Source: [order.service.ts](backend/src/modules/orders/order.service.ts), [order.routes.ts](backend/src/modules/orders/order.routes.ts), [menu](backend/src/modules/menu).

1. Authenticate customer; validate idempotency header and payload; reference menu items by ID, SKU or unique name. Normalize references (trim/lowercase), combine duplicates, sort and enforce quantities. Accept known delivery coordinate aliases but canonicalize to one normalized body. Ignore client-supplied prices/totals.
2. Hash canonical restaurant ID, normalized items, delivery using SHA-256.
3. Begin transaction. Acquire transaction-scoped PostgreSQL advisory lock on hash of customer ID + key. Query existing order. Same canonical request returns original order with HTTP 200, different hash returns 409. Database UNIQUE(customer_id,idempotency_key) independently guards duplicate insertion. A hash collision in advisory lock serializes unrelated requests; it never merges orders because the lookup uses real IDs/keys.
4. Read restaurant FOR SHARE; reject closed restaurant or destination beyond configured radius. Pickup is taken from restaurant, not untrusted input. Locate active menu rows FOR SHARE to avoid inconsistent concurrent price changes.
5. Resolve each reference unambiguously; merge aliases to a single menu item. Max 20 line references, 20 units per SKU and 100 units overall. Prices are integer minor units and total must be a positive safe integer. Persist immutable snapshot (item ID, SKU, name, quantity, unit minor price), convert sum to two-decimal major currency for NUMERIC storage. Future menu changes never alter historical totals.
6. Insert order, record PLACED and enqueue order notification in the transaction. Commit before responding 201.

The customer dashboard uses a stable request key while retrying the same unconfirmed cart; create a new key only for a new intended order. Core server semantics remain correct if response is lost. Idempotency scope is customer + key, not global.

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: PAID and restaurant/admin
  ACCEPTED --> READY: restaurant/admin
  READY --> PICKED_UP: assigned rider/admin
  PICKED_UP --> DELIVERED: assigned rider/admin
  PLACED --> CANCELLED: customer/restaurant/admin
  ACCEPTED --> CANCELLED: customer/restaurant/admin
  READY --> CANCELLED: customer/restaurant/admin
  DELIVERED --> [*]
  CANCELLED --> [*]
```

Payment and refund are orthogonal state fields. Rider assignment is also orthogonal: READY can be unassigned, have a pending offer or have an assigned rider. No extra ASSIGNED status is required.

A status request locks order FOR UPDATE, checks actor role and ownership, checks transition and payment, then updates timestamps and version, records event and any jobs or counters in one transaction. An authorized retry of the same status returns current state (no second counter decrement). Cancellation is legal only before pickup and frees pending reservation or active assignment, resolves dispatch alert, flags paid captures for refund. Delivery frees active capacity. Neither terminal status allows subsequent movement through the state machine.

## 4. Durable queue and asynchronous dispatch

Source: [dispatch.service.ts](backend/src/modules/dispatch/dispatch.service.ts), [queue.ts](backend/src/workers/queue.ts), [dispatch.worker.ts](backend/src/workers/dispatch.worker.ts), [db/index.ts](backend/src/db/index.ts).

On READY, the HTTP handler writes a DISPATCH job within the same transaction as the order change. If transaction fails, neither status nor work is committed. If response is lost, retrying the same state does not create a duplicate side effect. No GEO query occurs within that HTTP status request.

```mermaid
sequenceDiagram
  participant K as Kitchen
  participant A as API
  participant P as PostgreSQL
  participant W as Dispatch worker
  participant G as Redis GEO
  participant R as Rider
  K->>A: READY
  A->>P: Lock order, update, enqueue, event
  P-->>A: COMMIT
  A-->>K: 200 READY
  P-->>W: NOTIFY (wake hint)
  W->>P: Claim due work + lease
  W->>G: GEOSEARCH and freshness
  W->>P: Validate lease, lock order and eligible rider
  W->>P: Reserve slot + offer + expiry job + commit
  R->>A: GET offers
  R->>A: POST accept
  A->>P: Lock order/offer, convert reservation, assign
  P-->>A: COMMIT
  A-->>R: Assigned order
```

### Claiming and wakeup

Jobs are selected by due time and unexpired/unclaimed lease using FOR UPDATE SKIP LOCKED and atomically updated with random lease token, incremented attempt counter and 45s lease. Dispatch prefers oldest READY; expiry has its own two-concurrency loop, so long dispatch work does not block offer expiration. During processing renew every 15s only if lease token still matches and is valid. Process claims in bounded batches. A worker that crashes leaves work eligible after lease expiration; multiple workers may attempt the same work, so effects are guarded (at-least-once attempts, not exactly-once execution).

Statement-level triggers send PostgreSQL NOTIFY when jobs are inserted or run_at updated; notifications arrive on commit. Dedicated LISTEN connection per queue loop wakes it. Generation-based wakeup prevents sleeping through an event between claim and wait. A fallback poll defaults to 5s, shortened to next due time within bounds (minimum 250ms); listeners reconnect after failures. NOTIFY is a wake hint, not the queue itself; lost notifications do not destroy jobs. Use direct/session-affine PG connections, not transaction-pooled LISTEN.

### Candidate ranking and reservation

Outside the transaction, read READY/unassigned order, assess zone pressure, prune stale GEO entries, search ascending distance from restaurant and filter freshness. Initial search limit 500; retries expand to at most 5,000. Search radius defaults 10 km (surge may widen). Precomputing outside lock reduces lock duration; candidates are advisory and may age/change.

Inside transaction: verify matching active job lease with FOR UPDATE; lock order; recheck READY/unassigned and no existing pending offer. Exclude riders with offers to this order in previous 90s. Join candidate IDs with ordinality to retain proximity ranking; lock first eligible rider FOR UPDATE SKIP LOCKED. Require active_load + reserved_load < capacity. When batching is enabled, allow one compatible active or pending pickup and recheck its identity, state and remaining capacity under the rider lock. Then increment reserved_load, create PENDING offer with server deadline, enqueue EXPIRE, record OFFER_CREATED and complete job atomically. The SQL partial unique index is defense in depth. The nearest unlocked eligible rider is selected; concurrent locks, cooldown, batching and search caps mean it is not a globally optimal matching solver.

### Invariants and linearization

| Invariant | Enforcement |
|---|---|
| One pending offer per order | Locked order + partial unique SQL index |
| One accepted offer per order | Locked order, conditional offer update + partial unique index |
| Rider load <= capacity | Lock/update rider row, CHECK(active_load + reserved_load <= capacity) |
| No negative reservation or load | Database CHECKs + transition guards |
| Assignment/offer/counters agree | All mutations in same transaction; audit detects discrepancies |
| Worker cannot finalize stolen lease | Token and expiry checked under lock |
| No unpaid ACCEPTED | State service within same row lock as payment |

Two concurrent orders can search the same rider: only one transaction can modify its row at a time; the second skips locked candidate or re-evaluates eligibility. An acceptance racing expiry/rejection/cancellation serializes on the order row. The conditional acceptance update uses PostgreSQL clock_timestamp() after lock waits, not just HTTP receipt time. If it fails, transaction rollback undoes counter changes. Repeated accept by the current accepted rider returns original assignment; wrong owner is rejected. Offer creation is not assignment.

### Expiry, rejection and retry

Default acceptance window: 30s. GET offers filters unexpired pending rows. Expiry worker locks order and offer; no-op if resolved; if early, enqueue short delayed expiry. On actual expiry mark EXPIRED, decrement reservation, enqueue new DISPATCH when order still ready/unassigned and record event. Explicit reject similarly marks CANCELLED, frees reservation and requeues immediately (late/repeated rejection returns conflict). The database enforces deadline even if expiry job processing lags. Assignment can proceed to other riders; cooldown avoids repeatedly offering the same order to an immediately rejecting rider.

With no candidate/capacity, update the existing job, remove lease ownership, schedule exponential backoff (2, 4, 8, 16, 32, 60s cap; randomized factor 0.6–1). Increment retry count, expand candidate limit; after five failures by default, upsert durable dispatch alert. Distinguish NO_ONLINE_RIDERS versus NO_ELIGIBLE_CAPACITY. Alerts resolve on assignment/cancellation. Jobs remain durable; no tight infinite 2s new-job loop. Unexpected handler exceptions have separate jittered retry with last_error. Retries remain unbounded in attempt count; operators monitor alert age. A returning rider wakes up to eight nearby delayed eligible jobs as an optimization, not a correctness dependency.

## 5. Geolocation ingestion and offline recovery

Source: [location.service.ts](backend/src/modules/riders/location.service.ts), [rider.routes.ts](backend/src/modules/riders/rider.routes.ts), [recovery.ts](backend/src/workers/recovery.ts).

Rider sends POST location as owner/admin with lat/lng and optional positive integer device timestamp in milliseconds. Latitude is limited to Redis GEO Mercator range ±85.05112878 and longitude ±180. Actor quota 240/min exceeds typical 12/min.

| Redis key (shared hash tag) | Type | Purpose |
|---|---|---|
| {tomato:riders}:geo | GEO sorted set | Candidate distance/radius |
| {tomato:riders}:seen | sorted set | Last server receipt ms, range cleanup |
| {tomato:riders}:location | hash | Compact last JSON per rider |
| rider:<id> | Pub/Sub channel | Refresh signal |
| order:<id> | Pub/Sub channel | Refresh signal after business state commit |

One Lua execution obtains Redis TIME, validates optional device sample, rejects samples older than configured freshness horizon or more than 15 seconds in the future, rejects supplied timestamp not newer than retained sample, computes monotonically increasing server receipt timestamp, updates GEOADD/ZADD/HSET and publishes. A device clock cannot keep a rider online beyond real receipt timestamp. Timestamp omitted is supported, but cannot reliably detect out-of-order client samples without sample identity. Redis/app clocks should be synchronized. Locations are latest-only, not historical trips or proof of physical presence.

Prune Lua removes GEO, seen and hash entries atomically for bounded stale batches (500 entries, up to 10 per invocation). A concurrent fresh write either precedes the prune and keeps rider beyond cutoff, or follows prune and recreates all three keys. GEOSEARCH sorts by distance and ZMSCORE rechecks freshness, so stale members do not silently monopolize candidate capacity. Default 60s silence = offline. Background cleanup runs as well.

Offline recovery scans at most 250 active assignments by cursor each maintenance cycle (about 10s). Read freshness in bulk, clear watch for online riders. For missing ones lock matching order version, keep/update rider_watch, require another 30s observed absence and recheck current rider online state. Before PICKED_UP, invalidate accepted offer, decrement active load, clear assignment, enqueue DISPATCH and record RIDER_LOST. After PICKED_UP do not magically transfer food: retain assignment and raise OFFLINE_AFTER_PICKUP for operations. Offline handling pauses on Redis failure instead of making unsafe absence decisions. A Redis dataset loss can still resemble a missing fleet; operators must treat that as incident, not reliable proof. Sweep time grows with fleet cardinality; 60s offline != exact reassignment deadline.

## 6. Route batching and surge

Source: [route.algorithm.ts](backend/src/modules/riders/route.algorithm.ts), [route.service.ts](backend/src/modules/riders/route.service.ts).

Haversine distance uses Earth radius 6371 km. Route planner constructs pickup/dropoff stops, excludes already visited pickup if PICKED_UP, and searches legal sequences obeying pickup-before-dropoff. For two orders at most four stops: an exact search over feasible permutations with branch pruning minimizes straight-line distance; for more orders, greedy nearest feasible stop avoids factorial explosion. Optimizing straight-line distance does not optimize road time universally.

For a new order and one active or pending order, compare estimated drop arrival for both customers on combined vs independent routes. Travel cost uses 1.25 road factor, 22 km/h, 120s per pickup. Normal max extra time 600s/customer; surge 900s/customer. Read busy rider locations in one HMGET within the GEO candidate bound. The transaction revalidates the existing order and rejects expired reservations. Availability is affected by route feasibility and search bounds. If batching disabled, normal load-capacity selection continues without detour policy.

Zone pressure groups READY/unassigned orders by floor(lat*50), floor(lng*50); default surge condition at least five waiting and oldest at least 30s. During surge worker expands radius 1.5x (10→15km default), raises detour budget to 900s and records surge flag on OFFER_CREATED. It is dispatch flexibility, **not dynamic customer pricing**. Coarse degree cells vary in physical size and may split adjacent demand; future geo partitioning can improve boundary behavior.

## 7. Realtime notifications, tracking and ETA

Source: [tracking.service.ts](backend/src/modules/tracking/tracking.service.ts), [payload.ts](backend/src/modules/tracking/payload.ts), [notification.worker.ts](backend/src/workers/notification.worker.ts).

Each transactional event writes notification_jobs; notifier publishes order invalidation to Redis then completes lease. Crash after publish before completion may duplicate event; SSE recomputes state, making invalidation idempotent. Publish is not a durable delivery acknowledgement for every subscriber. Redis outage delays notification and retry; snapshots/reconciliation repair missed messages.

```mermaid
sequenceDiagram
  participant C as Customer
  participant G as SSE gateway
  participant P as PostgreSQL
  participant R as Redis
  C->>G: GET track + JWT
  G->>P: Authorize and load order
  G->>R: Fetch current rider position
  G-->>C: Initial snapshot
  G->>R: Subscribe relevant channels
  R-->>G: Order/rider invalidation
  G->>P: Batched authoritative projection
  G->>R: Load position
  G-->>C: tracking event + version + ETA
  P-->>G: Terminal state on refresh
  G-->>C: Final event, no location
  G-->>C: Close stream
```

Gateway groups subscribers by order per replica; reference counts order and rider channels, serializes channel subscribe/unsubscribe; changes rider subscription when assignment changes; removes empty groups. Shared subscriber, periodic reconciliation every 30s and heartbeat every 15s avoid per-client timers. Group refresh marks dirty; if event arrives during fetch, loop reads again rather than losing updates. Project batches up to 256 orders in 5ms batching window. Before emitting a location, reread current order/assignment and suppress old rider coordinate if assignment changed. Route-aware payload performs additional query for a rider's other active orders. Bound limits: 2,000 clients/replica, 32 per order; close slow stream when write backpressure occurs, cleanup registered before asynchronous reads to avoid startup disconnect leaks. JWT expiration is checked on send. Rider access is closed when assignment no longer matches. Terminal snapshot hides location and closes subscriptions/stream; support suppresses terminal ETA. Already transmitted/in-flight bytes cannot be recalled. Refresh is snapshot-based, not durable replay, so Last-Event-ID does not recover every historical location.

Frame uses id = order version + receipt timestamp, event tracking, single JSON data line, blank separator. No order items in tracking payload; order details remain separately available via authorized GET. Proxy flush interval -1 (Caddy) / disabled buffering (Nginx), heartbeat and client reconnect sustain streaming.

ETA: use rider location if available, otherwise restaurant origin. Before assignment include remaining preparation allowance (default 15min from creation, clamped at zero). Plan current and other active rider orders, accumulate distance×1.25/22×3600 seconds and pickup handling until target delivery; if nearby assigned pickup (<0.1km), handling decays from 120s to minimum 30s. Round positive nonterminal estimate to seconds, terminal 0. A missing/stale rider position yields no coordinate and rider_online=false, yet ETA may remain a restaurant-origin estimate; treat as estimate, not promised arrival. No real traffic/road routing or predictive kitchen service is integrated. Support returns null ETA for terminal state.

## 8. Operations and scaling

Server connects to Redis, checks PostgreSQL, starts tracking gateway before listen. On signal close HTTP server, finish streams, stop timers and connections, watchdog bounds shutdown. AWS supervisor runs migrations then API, dispatch, notification, maintenance; forwards SIGTERM and fails if long-running child exits. Compose restart policy restarts container, jobs survive because PostgreSQL persists. Local separate worker topology can scale API/dispatch/notifier independently.

Pool max 8 default, 6 AWS. Four AWS child processes at 6 each plus three dedicated LISTEN connections imply up to ~27 connections, before operator/migration/proxy needs. Use connection budget per process (not per VM only) and avoid taking DB pool slots for long streams. Redis commands have queue cap, no offline queue, 1.5s timeout and brief circuit break after five failures; PostgreSQL statements 5s, locks 2s, connection timeout 2.5s. /ready races dependency checks against 2s budget. Timeouts bound response latency but do not automatically cancel every underlying Redis operation. See [reliability and security](docs/SECURITY_AND_RELIABILITY.md) for residual risks.

Scaling plan: partition geography only when measurements justify; preserve transactional state and compare adjacency cells; independent workers/API, pool budgeting, DB index/partition maintenance, Redis memory and failover, durable monitoring, multi-AZ backups, connection-aware load balancing, per-replica metric aggregation. Do not infer high availability just because Docker Compose supports replicas on one host.

