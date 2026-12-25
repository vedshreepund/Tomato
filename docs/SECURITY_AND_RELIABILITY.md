# Tomato — Security, money and reliability

[Home](../README.md) · [Architecture](../ARCHITECTURE_WALKTHROUGH.md) · [API](API_AND_INTEGRATION.md)

## 1. Security model

Tomato treats every request, browser field, GPS sample, model response and proxy header as untrusted until validated. Authentication determines identity; role policy determines allowed action; ownership determines resource access. A signed rider token does not authorize every order, and a customer cannot provision admin by supplying a role field.

### Authentication and authorization

Source: [auth routes](../backend/src/modules/auth/auth.routes.ts), [HTTP middleware](../backend/src/middleware/http.ts).

- Public registration always creates customer. Admin can provision customer/restaurant/rider; restaurants require coordinates; rider capacity range 1–20. Actor and dependent restaurant/rider row are inserted within transaction. Admin bootstrap is operator-only script requiring private credentials.
- Email validated and lowercased, max 200; passwords minimum 8, bcrypt UTF-8 byte limit 72 for ordinary credentials. BcryptJS cost 12 salts/hashes passwords; no plaintext store. Login failure does not distinguish absent email from incorrect password. Demo accounts and evaluator tokens separate from real users.
- JWT HS256 explicitly allowed, subject is UUID, role enumerated, issuer tomato, audience tomato-api, 24h expiry. Signature secret random and private. Request actor from verified claims; not from body. JWT remains valid until expiry unless secret changes; no refresh-token/revocation list currently. Token theft remains security concern.
- Role middleware and object checks precede private access, including orders, tracking, order events, menu management, rider offers/location/route, saved addresses and support. Customer addresses use customer_id predicates even for delete. Ownership comes from DB rows, not only URL.
- Support authorizes before optional provider call; local tool reloads fresh facts and rechecks order access. Model cannot choose arbitrary order or execute status actions.
- Browser stores session in sessionStorage (not long-term localStorage); logout removes it and reloads. CSP limits scripts; text rendered with textContent. Session storage is still accessible to JS, so XSS prevention remains important. HTTPS protects network, not a stolen key.

### Environment separation

| Mode | Credentials | Evaluation hooks | Origin |
|---|---|---|---|
| development/test | Local isolated credentials | Configurable | local |
| evaluation | Random JWT/DB, mandated mock payment secret | Enabled for test harness | explicit live HTTPS (local example wildcard allowed) |
| production | Independent random JWT and signing secrets, non-default DB credentials | Forbidden | Explicit HTTPS origins only |

Zod startup validation refuses ENABLE_EVAL=true, wildcard CORS, weak/placeholder JWT, public/mock webhook secret, reused signing secrets and default database passwords in production. JWT min 32 generally; strict prod min 48 and diversity/placeholder checks; prod webhook min 32 and diversity checks. Validate URLs/config ranges; do not set NODE_ENV=production on evaluator stack just to make it sound professional. The evaluation endpoints intentionally permit test actors and signed mock transitions; they are not a secure real payment system. Disable/restrict after evaluation.

### HTTP protections and rate limiting

Helmet enables security headers (CSP, HSTS, MIME defenses, frame protections); CSP permits self-hosted scripts/assets and OSM map tiles. Express signature disabled; request ID generated; general JSON 64KB, payment raw 128KB, Zod bounds item counts, text and coordinates. SQL uses parameters for untrusted values. Dynamic query fragments (role scope/queue table) selected from fixed internal allowlists. Malformed input mapped to one error envelope; unexpected internals logged, generic 500 returned. Keep logs private in case underlying error strings contain sensitive metadata.

Caddy explicitly replaces X-Forwarded-For with immediate remote host, app trust proxy hops=1. Local direct host uses 0; Nginx proxies with controlled forwarded header. Do not expose app port or trust arbitrary forwarded hops; a different chain (CDN, ALB) requires redesign/testing. CORS is not authorization.

Redis fixed-window INCR+EXPIRE Lua atomically creates/increments identity counter and TTL; actor limits apply after authentication, IP for auth. Quotas: auth 25/min/IP, order creates 60/min/customer, rider pings 240/min/actor, support 100/min/actor. Return limit/remaining headers, 429 Retry-After, 503 if shared rate backend unavailable. This avoids bypass by changing forged forwarded header when correctly configured, and prevents one shared NAT customer from exhausting another's support quota. Fixed windows permit boundary bursts; not all endpoints have a specific per-route quota, public evaluator seed is intentionally exposed in evaluation. Protect against high-volume abuse before real production (edge controls, enrollment, quotas and cost limits).

## 2. Payments: correctness over convenience

Source: [payment.routes.ts](../backend/src/modules/payments/payment.routes.ts), [order.service.ts](../backend/src/modules/orders/order.service.ts), [ops routes in app.ts](../backend/src/app.ts).

### Authentication of the notification

Webhook mounted before general JSON parser; express.raw retains exact request bytes. Parse timestamp and fixed-length 64-hex signature; reject timestamp more than ±300s from server clock; compute HMAC-SHA256(timestamp + "." + original buffer); compare equal-length digest using timingSafeEqual. Verify before parsing business payload. Altering even JSON whitespace changes signature; never recreate body before verifying. Accept only payment.succeeded with bounded event ID, valid UUID, positive finite amount, optional capture_id. Compute SHA-256 body hash for audit. Processing checks original normalized economic identity when detecting conflicts, not strict byte equality of every duplicate payload.

```mermaid
flowchart TD
  A["Raw webhook"] --> B{"Valid signature and freshness?"}
  B -->|No| X["401; no payment effect"]
  B -->|Yes| C["Validate schema, lock order"]
  C --> D{"Known order and amount matches?"}
  D -->|No| E["Commit payment_review; 404 or 409"]
  D -->|Yes| F{"Insert unique event / capture"}
  F -->|Identical economic identity| G["200 duplicate=true; no second effect"]
  F -->|Conflicting identity| H["409 conflict"]
  F -->|New| J{"Cancelled or already paid?"}
  J -->|No| K["Mark PAID, payment event"]
  J -->|Yes| L["Record capture, flag refund, durable request"]
  K --> M["Commit; 200"]
  L --> M
```

### What is idempotent?

- payment_events.id is unique; optional capture_id also unique. Same capture identity/order/amount returns 200 duplicate true without updating paid twice. Conflicting reuse returns 409; unique capture ID can deduplicate across distinct event IDs if provider supplies it.
- Duplicate event replay with valid freshness is acknowledged intentionally so provider stops retrying; a stale-time signed replay is rejected before lookup. This is safer than treating every legitimate retry as conflict.
- Unknown order and amount mismatch insert durable payment_review (idempotent by event ID), then return 404/409 after commit. They never set payment PAID. Operations needs investigate and reconcile with provider records.
- For a new matching payment on a pending active order, mark PAID and record PAYMENT_SUCCEEDED atomically. Restaurant ACCEPTED uses same order lock; cannot accept unpaid order.
- For a newly received valid capture after CANCELLED, or an extra distinct capture after already PAID, record payment event with REFUND_REQUIRED, set refund_status REQUIRED, insert unique refund request and REFUND_REQUIRED event, commit and return 200. No money disappears simply because business state is terminal.
- Paid order cancelled before pickup: cancellation transaction flags captures, inserts missing refund requests, releases reservation/load and records state. Race with payment serializes on order row. If payment wins, cancellation flags it; if cancellation wins, webhook flags refund. This is enforced even if the HTTP response is lost.

### Refund confirmation

Operations lists pending refunds, performs actual reversal **outside Tomato**, then confirms with externally obtained unique reference. Lock order, insert receipt linked to event, handle same event/reference idempotently, reject conflicting reference, mark request REFUNDED. Mark order refund status REFUNDED only if no pending request remains. Audit checks receipt existence and refund/request consistency. There is no bank/processor SDK, actual refund transfer, ledger settlement, tax, card storage or payout flow. This is deliberately mock money handling, not a PCI claim. Production needs actual provider capture IDs, signed refund callbacks, reconciliation, durable provider idempotency and accounting.

## 3. Failure-mode and edge-case register

| Scenario | Handling | Residual boundary |
|---|---|---|
| Duplicate HTTP create after timeout | Normalized hash, advisory lock, unique key, original order | Clients must reuse key for same intended order |
| Same key, changed body | 409, no replacement order | Hash over normalized reference strings, not every semantic alias |
| Malicious client total | Ignored; server menu with SHARE locks, immutable snapshot | Inventory/taxes not integrated |
| Invalid/ambiguous or inactive menu | 400; limits and reference checks | External menu synchronization not implemented |
| Closed restaurant or out of radius | Serviceability rejection 409 | Admin config managed in DB; no traffic-aware serviceability |
| Two status writers | Order row lock and legal path; idempotent same state | Timeout may require retry |
| Payment vs acceptance | Lock and PAID gate | Real provider event delays visible as PENDING |
| Forged signature/raw-body mutation | 401, no effect | Protect signing key and time synchronization |
| Duplicate valid webhook | 200 duplicate, no second effect | Same amount/order reused with incompatible capture identity rejected |
| Paid cancellation vs webhook | Both lock order; durable refund flag/request | Operator performs actual refund |
| Refund reference collision | Receipt uniqueness, guarded transaction | No real provider verification |
| READY response lost | Durable dispatch job already committed, safe status retry | Queue waits if workers down |
| Parallel dispatch on one order | Lease fence, locked order, partial indexes | At-least-once attempts, not exactly-once execution |
| Many orders choose one rider | Lock/skip locked rider, load CHECK | Ranking can skip nearest under contention |
| Offer deadline crosses while waiting for lock | final conditional SQL deadline check and rollback | Rider UI countdown not authority |
| Accept and reject/expire simultaneously | Order/offer serialization, guarded pending update | One wins, other conflicts |
| Late/repeated accept | Late 409, current accepted retry returns assignment | After reassignment old accept remains fenced |
| Cancel while pending/assigned | Release appropriate counters transactionally | In-flight notifications cannot be recalled |
| No riders | Reuse job backoff+jitter, alerts | No terminal dead-letter policy for normal dispatch wait |
| Worker death after claim | Renewable bounded lease expires, new token | External side effects must remain idempotent |
| Notification crash after publish | Retried publish possible; render current snapshot | No durable delivery/replay guarantee |
| Older GPS or skewed future sample | Lua rejects old and >15s future sample | No anti-spoof proof, optional timestamps reduce ordering certainty |
| Silent rider occupies nearest query | Atomic stale prune + freshness recheck | Bounded prune/search may miss farther candidates on extreme backlog |
| Rider returns during prune | Redis script atomicity; fresh update restores indexes | Clock sync needed |
| Offline before pickup | Watch + extra grace, lock/version check, release/requeue | Detection scan latency scales with fleet |
| Offline after pickup | Alert and retain assignment | Requires operations/contact, no automatic handoff |
| Redis unavailable | Readiness 503, bounded commands, retries, conservative recovery | Rate-limited routes may fail closed; Redis loss can look like offline |
| Database busy/unavailable | Pool, lock, statement timeout + errors and retry | No multi-AZ failover in single VM |
| SSE disconnect on startup | Register cleanup before async; shared timers | Browser reconnect required after network loss |
| Update during SSE refresh | Dirty-loop; grouped subscriptions | Coalesces intermediate events deliberately |
| Slow stream | End client on write backpressure; reconnect | Not a backlog/replay service |
| Huge item list | Bound incoming items, omit items from SSE | Large full order response separate |
| Terminal delivery/cancel | Hide coordinate, stop stream, support null ETA | In-flight bytes cannot be revoked; coordinate snapshots are not history |
| Provider down/timeout/bad output | Validated deterministic answer; same fact tool | Source template indicates fallback, not live provider proof |
| User prompts false location/status | Backend decides order context and allowable sentences; rejected invented wording | Authorization still essential; question content goes to provider |
| Caddy restart | Persistent certificate storage, application jobs remain | Single host and active SSE interruption |
| Docker asset permissions | Normalize runtime dist before USER node | Verify image non-root readability before rollout |
| Migration changed after apply | advisory lock, checksum rejection, fail startup | Requires explicit migration correction, never edit history blindly |

## 4. Reliability mechanisms and trade-offs

### Dependency timeouts

Source: [db/index.ts](../backend/src/db/index.ts), [env.ts](../backend/src/config/env.ts). PG max pool 8 by default, connection timeout 2.5s, idle 30s, statement timeout 5s, lock timeout 2s, query timeout statement+1s. Migration connection independently allows longer work (60s statement, 10s lock). Transaction wrapper BEGIN/COMMIT/ROLLBACK and release; destroy broken connection on failed rollback. Redis command queue max 2048, offline queue disabled, connect/command timeout 1500ms, exponential bounded reconnect. Five command failures open local circuit for 2s. Promise-race timeout bounds caller but does not cancel every underlying command; do not infer from timeout that write never happened. /ready requires SELECT 1 + Redis ping within 2s; /health checks liveness only. Health is dependency readiness, not proof every worker is making progress or every provider is reachable.

### Maintenance and cleanup

Source: [scripts/maintenance.ts](../scripts/maintenance.ts). Periodic watch loop (~10s) removes irrelevant rider_watch rows, resolves stale OFFLINE_AFTER_PICKUP alerts when watch gone, runs recovery/prune. Hourly completed-job cleanup uses PG advisory lock 673110 so multiple maintenance processes don't run cleanup simultaneously; delete completed jobs older than seven days in up to 10 batches of 10,000/table. Never delete active/uncompleted jobs just to reduce disk. Event/history/payment retention needs an explicit business/regulatory policy; do not silently prune order history. Queue tables need autovacuum/ANALYZE and monitoring at growth.

### Structured logs and metrics

JSON log records timestamp, level, event and metadata. HTTP log uses normalized route, method, status, duration and request ID; no explicit logging of request tokens, headers, body or rider coordinates. Key events: api_started, queue_worker_started, dispatch_alert, job_failed, lease_renew_failed, tracking_refresh_failed, tracking_subscription_error, jobs_pruned, stale_riders_pruned, support_provider_failure, redis_error, not-ready errors. Correlate request IDs and order/job IDs where present.

Metrics endpoint emits counters/histograms with normalized route/method/status labels (avoid per-order cardinality), and gauges. Per-process request metrics reset on restart; SSE request duration is stream duration, not dispatch latency.

| Metric | Meaning |
|---|---|
| tomato_http_requests_total | Request counts by normalized route/status/method |
| tomato_http_request_duration_seconds | Cumulative histogram buckets, count/sum |
| tomato_sse_clients / tomato_sse_orders | Fanout client/group counts |
| tomato_redis_subscriptions | Active subscriptions on replica |
| tomato_dispatch_pending / tomato_dispatch_due | Work backlog and due work |
| tomato_notifications_pending | Notification lag proxy |
| tomato_dispatch_alerts / tomato_refund_pending | Open operations issues |
| tomato_oldest_due_seconds | Age of oldest due job |
| tomato_database_up | Metrics query successful or not |

Ops endpoints supply zone pressure, review/refund/alert counts and actual forwarded client IP; delays select up to 100 oldest relevant nonterminal orders with alert or elapsed threshold: placed/accepted beyond prep allowance, ready beyond 10min, picked-up beyond 30min. Each gets real context and reason classification. Dashboard is helpful but not a full monitoring stack. In production scrape authorized endpoints, aggregate replicas, alert on persistent readiness failure, backlog age, API errors, p95/p99, DB locks/pool, Redis saturation, offline-after-pickup and unmatched payments. Grafana/Prometheus server installation is not claimed.

## 5. Security checklist before real traffic

- Remove public test mode, rotate JWT/webhook/DB and provider secrets; no default seed credentials, independent secret ownership and management.
- Ensure only edge ports 80/443 reachable; SSH restricted/VPN or SSM; DB and Redis private; encrypt volumes and backups; off-server backups and restore drills. No public raw API bypassing proxy.
- Validate proxy chain after adding LB/CDN; CORS allowlists explicit HTTPS; never disable signature validation or certificate checks.
- Add MFA/account lifecycle/token revocation, abuse controls for enrollment, per-tenant authorization review, privacy retention policies.
- Real payment provider with capture/refund IDs, reconciliation and settlement; no real card/secret stored in frontend.
- Review rate limits, dependencies and CVEs, least-privilege DB role, secret rotation, redaction, incident process. Evaluation database never mixed with real customers.
- GPS data is personal; don't retain beyond operational need, restrict who can read; model provider receives user question and selected fact sentences, so avoid personal data.
- Horizontal/HA architecture, failover exercises, load validation and incident runbooks. Deployment on AWS alone is not proof of these properties.

