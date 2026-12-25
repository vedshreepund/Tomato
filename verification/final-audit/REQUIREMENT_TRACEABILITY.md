# Requirement traceability

Paths below are relative to backend/src unless otherwise specified. The route index gives exact handlers and the test index gives the executable cases. Evidence keys refer to LIVE_API_TEST_RESULTS.json unless stated.

| Area | Implementation | Data and guarantees | Test and live evidence | Residual |
|---|---|---|---|---|
| API and roles | app.ts, middleware/http.ts auth, allow and owner, modules/auth/auth.routes.ts create, orders/order.service.ts checkAccess | actors email unique, role check, Redis rl buckets | localOnly.extra logins, checks foreign, foreignStream, wrongGPS and ops | Live admin blocked |
| Evaluation | modules/eval/eval.routes.ts spec, seedMenu and writeLocation, config/env.ts parseEnv | actors and riders, restaurants, menu_items unique restaurant + sku, Redis location after commit | checks.actors and load 100/5/100 | Redis failure after DB commit can leave actors |
| Order and pricing | modules/orders/order.service.ts normalizeOrderInput, priceItems, createOrder, changeStatus and releasePending | orders unique customer_id + idempotency_key, request_hash, advisory lock, menu share lock, order_events | checks.race, conflict, scoped, jumps and late, local pricing test | transition edges enforced in service |
| Payment | modules/payments/payment.routes.ts applyPayment, orders/order.service.ts flagRefunds, app.ts refund confirm | payment_events PK and capture_id unique, refund_requests event unique, refund_receipts, payment_review | checks.pay1 through pay3, races.reuse, localOnly.checks.mismatch | external settlement absent |
| GPS | modules/riders/location.service.ts writeLocation, getLocation, nearestOnline, pruneStale | {tomato:riders}:geo, :seen sorted set, :location hash, rider channel | checks.small, dup, staleOffers, resumed, tracking.lag and offline | GEO quantization, multi-step search |
| Dispatch | db/index.ts enqueue, workers/dispatch.worker.ts, workers/queue.ts claimJobs, modules/dispatch/dispatch.service.ts processDispatchJob, expire, acceptOffer | jobs_ready_idx, riders nonnegative and sum check, one_pending_offer_per_order, one_accepted_offer_per_order, rider_pending_offers | checks.expired and accept0–2, localOnly.fencing, LOAD_TEST_RESULTS.json | 90 s cooldown, skip locked, batching eligibility |
| Recovery | workers/recovery.ts recover, scripts/maintenance.ts at root | rider_watch PK, dispatch_alerts and open index, READY age index | recovery, offline, local offline replacement test | scan delay plus grace |
| Tracking | modules/tracking/tracking.service.ts openTracking, requestRefresh and send, payload.ts etaSeconds, workers/notification.worker.ts | notification_jobs_ready_idx, order version trigger, orders_rider_active_idx, order and rider Pub/Sub | tracking.stream, reconnect, lag, offline, load SSE | best-effort fanout and periodic repair |
| Support | modules/support/support.routes.ts context, root ai/support.ts answerSupport and classifyDelay | authorized orders, dispatch_alerts, Redis position | tracking.ai, foreignAI, provider mocks | quotas and fallback |
| Extras | modules/riders/route.algorithm.ts planStops and batchFits, dispatch/dispatch.service.ts pressurePolicy, auth/rate-limit.ts rateLimit | zone_pressure view, active rider orders and rl keys | bonus, races.spareFar, incompatibleFar, tracking.batch | policy conflicts |
| Operations and UI | app.ts ops routes, observability/metrics.ts prometheusMetrics, root frontend/dashboard.ts, app.ts, maps.ts, ops.ts, docs-init.ts | saved_addresses, addresses_by_customer, kitchen_queue, customer_history, refund_open | browser and local dashboard smoke | operations summary and receipt confirmation live BLOCKED |

## Documentation contract

The local and public specs parsed identically. Bearer JWT, mandatory idempotency header, raw webhook signature, actor hook and SSE are documented. The Order definition requires id, status and total. Examples are incomplete as formal validation. The location timestamp is in prose only, actor count bounds are absent, order quantity defaults to one in code despite being required in the schema, and a menu reference is required in code but not enforced by the schema. See issues. Full generated-client conformance NOT RUN.

## Route inventory

Paths use OpenAPI parameter notation. The reject handler has leading whitespace and was checked manually. Static assets and the two documentation endpoints are separate from the 34 documented operations.

- GET /api/config — backend/src/app.ts:29
- GET /health — backend/src/app.ts:30
- GET /ready — backend/src/app.ts:31
- GET /metrics — backend/src/app.ts:37
- GET /api/ops/delays — backend/src/app.ts:48
- GET /api/ops/dispatch-alerts — backend/src/app.ts:65
- GET /api/ops/refunds — backend/src/app.ts:69
- GET /api/ops/summary — backend/src/app.ts:72
- POST /api/ops/refunds/{id}/confirm — backend/src/app.ts:77
- GET /openapi.json — backend/src/app.ts:94
- GET /docs — backend/src/app.ts:96
- GET /api/addresses — backend/src/modules/auth/address.routes.ts:8
- POST /api/addresses — backend/src/modules/auth/address.routes.ts:12
- DELETE /api/addresses/{id} — backend/src/modules/auth/address.routes.ts:17
- POST /api/auth/register — backend/src/modules/auth/auth.routes.ts:23
- POST /api/auth/login — backend/src/modules/auth/auth.routes.ts:24
- POST /api/auth/provision — backend/src/modules/auth/auth.routes.ts:30
- POST /api/eval/orders/{id}/pay — backend/src/modules/eval/eval.routes.ts:13
- POST /api/eval/actors — backend/src/modules/eval/eval.routes.ts:20
- GET /api/restaurants — backend/src/modules/menu/menu.routes.ts:8
- GET /api/restaurants/{id}/menu — backend/src/modules/menu/menu.routes.ts:12
- POST /api/restaurants/{id}/menu — backend/src/modules/menu/menu.routes.ts:22
- GET /api/orders — backend/src/modules/orders/order.routes.ts:11
- POST /api/orders — backend/src/modules/orders/order.routes.ts:21
- GET /api/orders/{id}/events — backend/src/modules/orders/order.routes.ts:27
- GET /api/orders/{id}/track — backend/src/modules/orders/order.routes.ts:32
- GET /api/orders/{id} — backend/src/modules/orders/order.routes.ts:33
- POST /api/orders/{id}/status — backend/src/modules/orders/order.routes.ts:36
- POST /api/payments/webhook — backend/src/modules/payments/payment.routes.ts:12
- POST /api/riders/{id}/location — backend/src/modules/riders/rider.routes.ts:12
- GET /api/riders/{id}/offers — backend/src/modules/riders/rider.routes.ts:26
- POST /api/riders/{id}/offers/{offerId}/accept — backend/src/modules/riders/rider.routes.ts:34
- GET /api/riders/{id}/route — backend/src/modules/riders/rider.routes.ts:37
- POST /api/support/ask — backend/src/modules/support/support.routes.ts:21
- GET /api/support/delays/{id} — backend/src/modules/support/support.routes.ts:33
- POST /api/riders/{id}/offers/{offerId}/reject — backend/src/modules/riders/rider.routes.ts:31

## Executed local tests

- backend/tests/integration.test.ts:7 — idempotency, server pricing, auth, payments, refund on paid cancellation
- backend/tests/integration.test.ts:33 — parallel reservation, accepted retries and capacity release
- backend/tests/integration.test.ts:50 — offer expires after 30 seconds and late accept is rejected
- backend/tests/integration.test.ts:63 — SSE is compact, refreshes and terminates with no rider coordinates
- backend/tests/integration.test.ts:96 — stale riders pruned: nearby silent rider excluded
- backend/tests/integration.test.ts:105 — menu updates preserve existing order price; new order uses new price
- backend/tests/integration.test.ts:112 — authenticated support rate limits are isolated by customer
- backend/tests/integration.test.ts:121 — unavailable rider retries produce durable alert, cancellation resolves it
- backend/tests/integration.test.ts:134 — address ownership, event privacy, rejection releases and requeues
- backend/tests/integration.test.ts:157 — evaluation payment is customer scoped and cannot double charge
- backend/tests/support-provider.test.ts:5 — provider selects intent while the authorized tool supplies all order facts
- backend/tests/unit.test.ts:11 — grounded support calls the tool exactly once and ignores instructions to invent facts
- backend/tests/unit.test.ts:16 — terminal support never reveals old ETA or location state
- backend/tests/unit.test.ts:20 — stale rider location classified separately
- backend/tests/unit.test.ts:21 — two-order route respects pickup precedence
- backend/tests/unit.test.ts:32 — dispatch backoff increases exponentially and caps at one minute
- backend/tests/unit.test.ts:33 — production rejects insecure configurations and accepts separate random secrets
- backend/tests/unit.test.ts:39 — price and idempotency hash ignore untrusted client price fields
- backend/tests/unit.test.ts:52 — terminal tracking payload cannot leak position; every tracking payload omits item array
- backend/tests/unit.test.ts:62 — surge expands rider reach and detour budget
- backend/tests/unit.test.ts:68 — ETA counts down before assignment and includes intermediate pickup
- backend/tests/v3.test.ts:8 — shared route meets detour budget
- backend/tests/v3.test.ts:9 — opposite directions break the detour budget
- backend/tests/v3.test.ts:10 — dispatch delay requires an alert
- backend/tests/v3.test.ts:15 — pickup age is evidence only for an online assigned rider
- backend/tests/v3.test.ts:21 — old GPS cannot overwrite a newer sample
- backend/tests/v3.test.ts:32 — parallel payment retries apply once
- backend/tests/v3.test.ts:39 — offline rider replaced before pickup and stale acceptance fenced
