# Tomato — Engineering decisions, scale and limitations

[Home](../README.md) · [Architecture](../ARCHITECTURE_WALKTHROUGH.md) · [Testing](TESTING_AND_EVALUATION.md)

## 1. Decisions and alternatives

| Decision | Rationale | Trade-off / when to revisit |
|---|---|---|
| Modular TypeScript service instead of premature microservices | Shared transaction model and simple deployment, clear module ownership | Scale API/dispatch/notifier independently with separate processes; split services only when organizational/throughput need justified |
| PostgreSQL queue + LISTEN/NOTIFY | Atomic READY+job/event/outbox in one database, leases and constraints, no extra broker | PG queue churn and pool contention; measure queue age/vacuum; broker with transactional outbox if scale dictates |
| PostgreSQL authoritative assignment | Financial/business consistency, row locks, uniqueness and CHECK | Contention at hot resources; optimize locking and candidate bounds, not Redis-only locks |
| Redis GEO + latest heartbeat | High-frequency write efficiency, nearest radius query, atomic updates | Redis restart/data loss and one shared location key; validate failover, memory, geographic partitions |
| One pending offer per order | No simultaneous double reservation/accept ambiguity | Sequential offer timeouts increase latency if riders ignore; explicit rejection/cooldown help; optimize acceptance prediction carefully |
| Reserve capacity at offer time | Prevent multiple pending promises exceeding capacity | Idle reservation for up to 30s; expiry loop prioritization essential |
| SSE + REST | One-way server tracking with simple HTTP, explicit bearer fetch | Reconnect/heartbeat and backpressure; no durable per-event replay; use WebSockets only if bidirectional need |
| Group SSE watchers per order | Reduces redundant reads/subscriptions per replica | Extra route queries and cross-replica duplication still possible; profile and cache safe projections |
| Constrained model output | No unverified status/action, auditable facts and fallback | Less conversational flexibility; provider round-trip optional/capped |
| Server-side menu snapshots | Price integrity and historical totals | Real catalog/inventory/tax integration separate |
| Route search for two orders | Bounded exact feasible stop search, detour fairness | Distance approximation and per-candidate work; road time/optimization at city scale future |
| Surge radius/detour not pricing | Demand-aware availability without financial ambiguity | Neighborhood bucket boundary; tune from measured acceptance and delivery SLAs |
| Non-root runtime and explicit asset permissions | Reduce privilege, reproducible runtime accessibility | Need runtime smoke test; host umask cannot be blindly inherited |
| Single VM evaluation | Cost and deployment simplicity, full stack functional | Not HA; backups and multi-AZ design before real traffic |

## 2. Capacity model

Design target 50,000 orders/day => average 0.58 orders/s. Illustrative 10x peak factor => 5.8 orders/s; not measured. Actual peak, average delivery duration, cancellations, payment retries, order density and driver idle/rejection rates are unknown. Rider ping rate N/5: 100=20/s, 1,000=200/s, 10,000=2,000/s ideal. API demand also includes repeated offer list, order polling, SSE authorization/reconnect, support, admin and provider. Simulator 300/120=2.5 orders/sec paced, with short synthetic delivery times; local measurements cannot extrapolate directly to production.

Example connection budget AWS four application children ×6 pool max + three LISTEN = ~27 steady possible connections, plus migration/operator. Local 2 API, 2 dispatch, 2 notification and one maintenance at max 8 could reach 56 pool slots + 6 LISTEN = 62 (plus other sessions). PG connection limit and resource costs vary. Pool lazy opens actual as needed. Increase replica counts only while pool/CPU/memory budgets permit.

Location keys shared across fleet with hash tag; cluster placement enables multi-key Lua atomicity but creates hotspot at one hash slot. Partition by delivery region if profiling indicates saturation; query neighboring cells across boundary, keep rider membership movements consistent, reconcile missing/duplicate telemetry, always keep final assignment invariants in PG. Limit and prune candidate sets; compare search accuracy under dense stale/offline population. Current bounded pruning can leave more stale members than one call removes, so monitor cleanup/candidate quality. Use server clocks synchronized.

Batch planner exact at two orders, greedy when more. The GEO search bounds candidate count. One batched location lookup covers riders with one pending or active order. The reservation checks the existing order identity and status again. GPS can change after the snapshot. No optimizer minimizing global fleet delay. To improve use measured traffic/road data, pickup readiness forecast, driver acceptance probability, route incremental cost and fairness, avoid sacrificing oldest orders or capacity for score.

## 3. Incidents considered and engineering responses

Common real-world distributed delivery failure classes, framed as potential system behavior rather than claims about any company's private incidents:

- **Duplicate create/capture on retries:** normalize key, unique constraints, safe acknowledgement, economic identity.
- **Partner delays and burst pressure:** async jobs, backoff/jitter, alerts, oldest-ready preference, surge radius/detour and bounded wakeups. Do not use global retry storm.
- **Fleet location drift and stale cache:** Lua atomic multi-index writes, source monotonicity, server receipt, prune, watch/grace and after-pickup human escalation.
- **Queue backlog and head-of-line blocking:** separate outbox/notifier and dispatch/expiry execution, leases, LISTEN hints and fallback.
- **Connection storms and slow dependencies:** budgets, bounded timeouts, circuit breaker, normalized metrics, grouping and backpressure.
- **Post-delivery privacy:** terminal payload redaction, unsubscribe and close, support suppression; no claim of deleting already sent bytes.
- **Bad AI inference/availability:** real authorized tool, deterministic fact sentences, exact validator and fallback.
- **Build passes but runtime fails:** actual Docker non-root smoke and permission normalization, version-controlled migrations and rollback image.
- **Infrastructure restart or lost laptop:** remote VM isolated from laptop; volumes and restart policies, but VM/storage remain single point of failure. Off-server backups and restore practices matter.

## 4. What is implemented versus recommended next

| Area | Current system | Further work before real production |
|---|---|---|
| DB consistency | Transactions, locks, CHECK/unique indexes, audit, checksummed migrations | Multi-AZ backup/restore, automated failover, online migrations, query-plan regression, partition long histories, tune autovacuum |
| Queue | Durable leased PG jobs, jitter, alerts, maintenance | Explicit dead-letter/escalation for terminal unexpected failures, job coalescing/backlog SLO, outbox reconciliation, broker only if measured need |
| Location | Atomic LUA latest GPS and freshness | Multi-region GEO partitioning, Redis auth/TLS/HA, spoofing detection/consent and anti-abuse, cache-loss runbook |
| SSE | Per-replica grouping, batch projection, route query and reconciliation, bounded clients | Global connection limits, load balancing graceful drain, efficient multi-order route fetch, durable replay only if needed, test terminal races |
| ETA | Haversine/road factor, speed assumptions, prep countdown, batching | Road network routing, traffic, prep predictions, confidence range and accuracy evaluation |
| Dispatch | Nearest eligible, capacity, timeout/rejection, recovery and surge | Region-aware matching, fairness and SLA policy, recovery after pickup with explicit custody evidence, adversarial tests |
| Money | Mock HMAC, capture ID, duplicate/late refund bookkeeping | Real provider and financial reconciliation, verified refunds, currency/accounting ledger, taxation, stronger provider event schema |
| Auth | JWT/bcrypt, role scope, rate limit, CSP and CORS | Session revocation and MFA, granular staff permissions, identity enrollment, audit RBAC, WAF and broader per-route quotas |
| AI | Read-only fact tool, output guard, fallback | Provider budget, question PII filtering, rate controls, telemetry of template vs model rates, human escalation |
| Observability | JSON logs/metrics, admin dashboard, audit | Scraper and alert rules, dashboards, tracing across jobs, log retention/redaction, incident exercises |
| Deployment | Docker, non-root, AWS one VM HTTPS, Nginx local scaled topology | Managed DB/cache or HA nodes, multi-host API/worker, load balancer and draining, automated canary/rollbacks, encrypted secret manager |
| Frontend | Responsive role workflows, map picker, session, SSE | Native rider background GPS, accessibility review, real provider checkout, pagination directory, offline UX |

Do not implement a feature by falsifying benchmark responses. Prioritize safety invariants, operational risk, then efficiency. Optimize only with profile evidence. Additional indexes, caches or worker concurrency can hurt write throughput and increase load, so validate before/after on representative workload.

## 5. Source and evidence map

Reviewed GitHub main checkout at commit `1498c6a` (fix(docker): normalize runtime asset permissions). GitHub repository: https://github.com/vedshreepund/Tomato. Generated documentation based on current source, existing README's reported local measurements and operator-provided AWS deployment outputs. Documentation does not modify application code or add features. No fresh load/integration run was performed as part of documentation. Keep README evidence current when running tests or deploying a new commit.

| Question | Source |
|---|---|
| What HTTP endpoints exist? | [app.ts](../backend/src/app.ts), [OpenAPI](../backend/src/openapi.json), route modules |
| Are roles/IDs checked? | [http.ts](../backend/src/middleware/http.ts), [auth.routes.ts](../backend/src/modules/auth/auth.routes.ts), order/rider/address routes |
| Where are orders priced/transitioned? | [order.service.ts](../backend/src/modules/orders/order.service.ts), [menu.service.ts](../backend/src/modules/menu/menu.service.ts) |
| Why no duplicate assignment? | [dispatch.service.ts](../backend/src/modules/dispatch/dispatch.service.ts), [SQL migrations](../backend/src/db/migrations), queue and transaction helpers |
| How does GPS work? | [location.service.ts](../backend/src/modules/riders/location.service.ts), [rider.routes.ts](../backend/src/modules/riders/rider.routes.ts) |
| How are batching and ETA calculated? | [route.algorithm.ts](../backend/src/modules/riders/route.algorithm.ts), [payload.ts](../backend/src/modules/tracking/payload.ts) |
| How are payments protected? | [payment.routes.ts](../backend/src/modules/payments/payment.routes.ts), [app.ts ops](../backend/src/app.ts), migrations |
| How does AI avoid hallucination? | [ai/support.ts](../ai/support.ts), [support.routes.ts](../backend/src/modules/support/support.routes.ts) |
| What failure recovery exists? | [queue.ts](../backend/src/workers/queue.ts), [recovery.ts](../backend/src/workers/recovery.ts), [maintenance.ts](../scripts/maintenance.ts) |
| How is it deployed and tested? | [Dockerfile](../Dockerfile), [AWS Compose](../compose.aws.yaml), [local Compose](../compose.yaml), [CI](../.github/workflows), [scripts](../scripts), [tests](../backend/tests) |

## 6. Technical reference reading

Official references for maintainers: [PostgreSQL explicit locking](https://www.postgresql.org/docs/current/explicit-locking.html), [partial indexes](https://www.postgresql.org/docs/current/indexes-partial.html), [LISTEN](https://www.postgresql.org/docs/current/sql-listen.html), [NOTIFY](https://www.postgresql.org/docs/current/sql-notify.html), [Redis GEOSEARCH](https://redis.io/docs/latest/commands/geosearch/), [Redis scripting](https://redis.io/docs/latest/develop/programmability/eval-intro/), [MDN SSE](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events), [Express security](https://expressjs.com/en/advanced/best-practice-security.html), [Express proxy](https://expressjs.com/en/guide/behind-proxies.html), [Node crypto](https://nodejs.org/api/crypto.html), [Docker Compose production](https://docs.docker.com/compose/how-tos/production/), [Dockerfile reference](https://docs.docker.com/reference/dockerfile/), [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https), [Groq compatibility](https://console.groq.com/docs/openai), [AWS EC2 documentation](https://docs.aws.amazon.com/ec2/), [OpenStreetMap tile policy](https://operations.osmfoundation.org/policies/tiles/). These are implementation reference links, not claims that Tomato has all features offered by those tools.

