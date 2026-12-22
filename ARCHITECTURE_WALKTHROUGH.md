# Tomato walkthrough

```mermaid
flowchart LR
  Client[Browser or API test] --> Proxy[Caddy or nginx]
  Proxy --> API[Express API]
  API --> DB[(PostgreSQL)]
  API --> GEO[(Redis GEO and timestamps)]
  DB -->|jobs and wakeups| Dispatch[Dispatch and expiration worker]
  Dispatch -->|nearby riders| GEO
  Dispatch -->|offer and reservation| DB
  DB -->|notification jobs| Notify[Notification worker]
  Notify --> PubSub[Redis Pub/Sub]
  GEO --> PubSub
  PubSub --> Gateway[SSE gateway in API]
  Gateway --> Client
  Maintenance -->|offline recovery| DB
  Maintenance -->|prune stale positions| GEO
  API -->|authorized tool loop| AI[Optional model provider]
```

## Order lifecycle

The create transaction resolves active menu items, prices in minor units and stores a normalized request hash. A unique customer and idempotency key prevents duplicate orders. The order row is locked for status changes. A paid order can move from PLACED to ACCEPTED to READY. READY enqueues a durable dispatch job. The HTTP handler does not select a rider. An assigned rider picks up and delivers. Cancellation is allowed before pickup and releases capacity. Paid cancellations flag refunds.

## How do you prevent double assignment?

Workers claim due jobs with FOR UPDATE SKIP LOCKED and a renewable lease token. A second worker cannot finalize a stolen or expired lease after the token changes. Dispatch precomputes nearby candidates, then rechecks the order under lock and locks an eligible rider. Creating a pending offer increments reserved_load. Accept locks the order and offer, changes one reservation into active load and records the assigned rider in the same transaction.

Partial unique indexes enforce at most one pending and one accepted offer per order. PostgreSQL checks that both loads stay nonnegative and their sum stays within capacity. Repeating acceptance of an already accepted offer for the current rider returns the assignment. Delivery decrements active load.

## What happens after 30 seconds?

PostgreSQL evaluates the deadline at acceptance, including a final guarded update after waiting for locks. A late request returns 409 even if expiration processing is behind. The expiry job releases the pending reservation and queues another search. Explicit rejection releases it immediately. Recent recipients are excluded for 90 seconds. Failed searches retry with backoff and create dispatch alerts.

Maintenance checks freshness and tracks missing riders. Before pickup, sustained absence triggers reassignment. After pickup the operator sees an alert because the rider already has the food.

## How do location writes scale?

One hundred riders sending every five seconds average 20 location writes per second. A Redis Lua script rejects stale samples, updates the GEO index, freshness scores and last position, and publishes the sample atomically. Ordering uses Redis time and the optional device sample. A returning rider can wake a bounded set of queued orders. Searches prune stale entries and recheck the 60-second freshness window.

The SSE gateway shares order groups and Redis subscriptions among watchers, batches order reads and reconciles periodically. Heartbeats keep streams active. The client backs off after unexpected disconnects. A large city would require measured CPU and network headroom, geographic partitioning of the shared Redis keys and boundary searches across adjacent cells.

## Tracking format

GET /api/orders/{id}/track requires a bearer token with order access. This abbreviated frame ends with a blank line.

```text
id: 8-1767261600000
event: tracking
data: {"id":"650e8400-e29b-41d4-a716-446655440000","status":"PICKED_UP","rider_online":true,"rider_location":{"lat":19.8762,"lng":75.3433,"timestamp":1767261600000},"eta_seconds":240,"eta_method":"distance_estimate"}

```

The terminal frame hides rider location, returns zero remaining seconds and closes the stream. Terminal support returns a null ETA. Travel uses Haversine distance, a 1.25 road factor, 22 km/h and pickup handling. Before assignment, the restaurant is the origin. The preparation allowance counts down from creation. After assignment the estimate follows planned stops to this customer's drop. Offline samples can be stale. No traffic service is consulted.

## Batching and surge

The route planner respects pickup before drop and compares both customers' arrival times against independent trips. When batching is enabled a second order must fit the detour budget and the locked rider must still have the expected first order. A pending reservation blocks another batch offer. The queue prioritizes oldest ready orders. The worker reads zone_pressure before choosing candidates. When waiting and age thresholds are both met, the search radius increases by 50% and the detour budget increases from 600 to 900 seconds. OFFER_CREATED records the surge flag.

## Connections and operations

On AWS four processes can open up to six pooled PostgreSQL connections each. Dispatch uses two dedicated LISTEN connections and the notifier one. That totals 27 against the container's default 100, leaving room for operator commands. Migration runs before the children start. The supervisor forwards termination signals and fails the container if any long-running child exits. Durable jobs survive restarts.

Readiness checks PostgreSQL and Redis. Review /metrics, /api/ops/summary, /api/ops/delays, /api/ops/dispatch-alerts and /api/ops/refunds. The audit checks assignment uniqueness, capacity, stranded orders and payment and refund consistency. EXPLAIN on 300 orders used events_order_idx for timelines and order_ready_age for pressure. PostgreSQL chose a sequential scan for a kitchen matching about a fifth of this small table. Recheck plans with real cardinalities before scaling.
