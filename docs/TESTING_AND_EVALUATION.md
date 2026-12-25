# Tomato — Testing, benchmarking and evaluator walkthrough

[Home](../README.md) · [API contract](API_AND_INTEGRATION.md) · [Architecture](../ARCHITECTURE_WALKTHROUGH.md) · [Deployment](DEPLOYMENT_RUNBOOK.md)

## 1. Verification philosophy

Validate invariants at the database, not just successful responses. A simulator can observe duplicates or high rider load in its own process, but only authoritative SQL plus concurrency tests can validate stored state. Measure assignment from READY to successful acceptance, separate from HTTP request latency. Track counts, p50/p95/p99, ping failures, final delivery, and audit anomalies. A successful readiness check proves dependencies at that instant, not all requirements. Use synthetic isolated datasets. Do not alter timeout/quotas to hide defects and never claim a benchmark not run.

## 2. Commands and where to run them

### Unit/typecheck on local repo

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd test
```

npm test builds TypeScript/assets, uses node --env-file=.env.example --test dist/backend/tests/*.test.js. By default skips service-dependent cases unless RUN_INTEGRATION=1. Current repository defines 28 test cases (15 non-service cases and 13 integration cases); count is from source inventory, not fresh execution. The test runner's actual output is authoritative.

### Isolated full verification

Start Docker Desktop. From repository root:

```powershell
npm.cmd run build
docker build -t tomato-dispatch:local .
node scripts/verify-phase.mjs
```

The runner creates fresh random-named Docker networks, PostgreSQL and Redis, starts application supervisor and waits for ready, runs integration and simulation in separate stacks, runs audit in finally, and stops/cleans only its temporary containers and networks. It copies current dist into test container, so build first. Optional --integration tests integration stack only. Optional --free-test applies 0.1 CPU/512 MiB cap to application container while a separate client drives simulation (CPU/memory constraint experiment, not proof of AWS free usage). VERIFY_IMAGE selects built image. Use real runtime env compatibility; no production data.

Alternative multi-replica local CI topology:

```powershell
docker compose up -d --build --scale api=2 --scale worker=2 --scale notifier=2
$env:API_BASE = "http://localhost:3000"
$env:RUN_INTEGRATION = "1"
npm.cmd test
Remove-Item Env:RUN_INTEGRATION
```

Readiness must succeed before testing. Use fresh evaluation DB/Redis; tests use geo-isolated fixtures but can interfere with existing actors/backlog. The quota test intentionally generates 105 support asks, so leave AI key absent in this test or provider calls could increase expense/latency. Test timeout on CI must allow slow expiry/offline cases. Do not run destructive CI teardown on live EC2.
Convenience Windows workflow: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify.ps1` from repository root; creates protected evaluation config if missing, runs multi-replica tests/simulator/audit. Read script before use, keep port 3000 free.

### Browser dashboard smoke

```powershell
npm.cmd run test:dashboard
```

Runs build, then scripts/dashboard-smoke.mjs through local .env. Requires Chrome installed and localhost/127.0.0.1 PG and Redis. Refuses production, makes temporary random PG schema/search_path, serves on port 31842, starts server/dispatch, disables model calls, drops that schema on cleanup. Redis is shared with local DB fixture, so use disposable Redis; short-lived quota/location data may remain. Mobile viewport 390×844; checks no horizontal overflow or browser page errors, and multiple role workflows.

## 3. Actual test matrix

Source: [backend/tests](../backend/tests). Keep existing tests, add cases rather than weaken assertions.

| Case group | Assertions in current suite |
|---|---|
| Grounded support | Calls tool once; ignores false prompt instructions; terminal no stale ETA; stale rider reason; delay with/without alert; online pickup-overdue vs offline |
| Model/provider | Forced expected tool, authorized local facts, valid exact reordered sentences, injected false delivery rejected, HTTP error/timeout/offline fallback, source reporting |
| Two-order batching | Pickup precedence; nearby shared route fits; opposite directions exceed detour budget |
| Surge / ETA | Radius/detour policy; preparation countdown and intermediate pickup influence ETA |
| Dispatch retry | Exponential schedule capped 60s |
| Production config | Reject evaluation hooks, weak secrets, insecure/cross-origin config; accept randomized independent values |
| Server price/hash | Ignore untrusted totals/prices, bound/resolve menu items |
| Terminal tracking | Compact no item list, no terminal rider coordinate |
| Idempotent creation | 12 parallel same-key creates one ID, changed request conflict |
| Auth + legal transitions | Cross-customer GET/support forbidden; unpaid accept and illegal READY rejected |
| Signed money | Wrong signature and stale timestamp 401; duplicate valid 200; paid cancellation and late payment flag refund |
| Parallel capacity | Two orders, one capacity-one rider; only one pending offer; 15 concurrent accepts same assignment; delivery releases capacity for second |
| Expiration | Closest rider no accept; keep riders pinging; second gets next offer; late first accept 409 |
| SSE | Bounded 28s deadline; initial PLACED -> assigned + ETA; two concurrent moving pings; match coordinates within numerical tolerance; no items; grounded reason; terminal location null and EOF |
| Offline nearest | Wait ~61s, closest silent excluded in favor of online farther rider |
| Menu edits | Existing key/price remains original; newly created order reflects updated price |
| Actor rate limit | 105 calls to one actor hits 429; second actor still succeeds |
| No riders | Alert appears with retries; cancellation resolves alert |
| Saved address / timeline / rejection | Other customer cannot delete; order events privacy; reject releases and immediately requeues to next rider; old accept fails |
| Evaluation payment | Other customer/restaurant forbidden; two parallel mock pay results one 200 and one 409; no duplicate refund |
| GPS clock skew | Server receipt +6s accepted; older/equal rejected; +60s future rejected; newer accepted; server receipt used rather than future device clock |
| Parallel provider retry | 12 identical signed events, all 200, exactly one nonduplicate |
| Offline recovery | Accept then silence first rider; second kept online obtains reassigned order; stale accept fenced, new rider completes |

The SSE tests intentionally use tolerance rather than exact floating-point equality because geospatial/coordinate serialization and floating calculations can round values. Predicate matches either of two concurrent valid updates: snapshot stream can coalesce intermediate movement, not an event replay log. Timeout ensures failure does not hang indefinitely.

### Browser test coverage

Registration and role sign-in, restaurant selection and cart quantity, map pin, payment pending and ETA, support template, other-customer isolation, evaluation checkout payment, kitchen acceptance/readiness, rider accept/pickup/delivery/past, admin overview, menu edit and new total, paid cancellation/refund required, external reference confirmation, account provisioning and manual rider location. It uses real HTTP and DOM and temporary PG schema; admin token minted for test. Validate dashboard source and screenshots separately if browser test fails due external map tiles.

## 4. Concurrency simulator

[scripts/simulator.ts](../scripts/simulator.ts) drives actual public routes via scripts/client.ts. Default 100 riders, 200 orders, 120-second submission window, synthetic location near Gwalior. Set target 300/100/120:

```powershell
$env:API_BASE = "http://localhost:3000"
$env:SIM_RIDERS = "100"
$env:SIM_ORDERS = "300"
$env:SIM_SECONDS = "120"
$env:PAYMENT_WEBHOOK_SECRET = "whsec_aiopen_r2_test"
npm.cmd run simulate
```

Algorithm: seed 5 restaurants/20 customers and desired riders capacity 2; offset rider positions randomly, moving pings every 5s with concurrency up to 30. Submit orders paced across window (bounded concurrent work 20), each place -> HMAC pay -> restaurant ACCEPTED -> READY. Riders poll offers with bounded parallelism (30), each unseen offer accepted, track accepted IDs, dispatch latency and active observed counters; simulated pickup/drop sleeps ~700–1200ms and ~700–1500ms in short mode, respectively. Realistic mode via SIM_REALISTIC=1 randomizes destinations and lengthens service times, drain deadline longer. The word realistic means rougher synthetic behavior, not actual road/restaurant timings. Poll cycle sleeps ~350ms plus request time; pings sleep 5s plus batch duration. Note one synthetic rider can have multiple in-flight API transitions allowed by capacity.

Report JSON:
- orders_requested, orders_created, assigned, delivered, riders
- max_observed_rider_load, assignment_ms (p50/p95/p99)
- ping_failures, errors and examples
- duration_seconds incl seed/submission/drain.

Nonzero exit on simulator errors, failed pings or delivered != requested. Local observed capacity can overlap HTTP completion; authoritative SQL audit checks persisted counters. Run on isolated evaluation dataset; old online actors can steal offers, test data persists and can perturb future tests. Use test-specific fixtures/reviews, never indiscriminately truncate live tables.

## 5. SQL invariant audit

[scripts/audit.ts](../scripts/audit.ts) opens repeatable-read READ ONLY transaction to compare consistent database snapshot. It does not modify or repair counters.

```bash
docker compose -f compose.aws.yaml exec -T api node dist/scripts/audit.js
```

Local multiple replicas: `docker compose exec -T --index 1 api node dist/scripts/audit.js`.

| Audit field | Expected / significance |
|---|---|
| rider_invariant_violations | 0: active_load equals assigned READY/PICKED_UP count, reserved_load equals PENDING offer count, total <= capacity |
| duplicate_accepted_orders | 0: at most one ACCEPTED offer per order |
| assignment_mismatches | 0: assigned_rider_id has matching accepted offer |
| unpaid_accepted_orders | 0: ACCEPTED/READY/PICKED_UP/DELIVERED must PAID |
| missing_cancelled_payment_refunds | 0: cancelled paid capture has request |
| refund_flag_mismatches | 0: pending refund implies REQUIRED |
| payments_for_review | Operator attention: amount/unknown order entries, expected 0 in clean simulator |
| missing_refunds | 0: REFUND_REQUIRED payment has request |
| missing_receipts | 0: confirmed refund has receipt |
| stranded_orders | 0: READY unassigned without pending offer or incomplete job |
| orders | Informational total |

Command exits nonzero if any anomaly/review count >0 (except total). Intentionally created review fixtures are operational findings, not necessarily counter corruption; inspect before claiming failure cause. Audit snapshot cannot prove all historical races never happened; constraints and concurrency tests provide complementary evidence. If audit finds discrepancy, keep DB backup, analyze order/events/offers and correct only with authorized repair procedure.

Example ad hoc read-only SQL:
```sql
SELECT id, active_load, reserved_load, capacity
FROM riders WHERE active_load + reserved_load > capacity;
SELECT order_id, count(*) FROM offers
WHERE status = 'ACCEPTED' GROUP BY order_id HAVING count(*) > 1;
SELECT status, count(*) FROM orders GROUP BY status ORDER BY status;
SELECT kind, count(*) FROM jobs WHERE completed_at IS NULL GROUP BY kind;
```

## 6. CI pipeline

See [.github/workflows](../.github/workflows). Push/PR GitHub Actions Ubuntu runner Node 22, npm ci with npm cache, typecheck, default tests, npm audit --omit=dev --audit-level=high. Starts Docker local topology with 2 API, 2 dispatch, 2 notifier. Readiness retry then RUN_INTEGRATION=1 tests, simulator 300/100/120, SQL audit. Chaos step stops Redis and requires /ready=503 within five seconds, restarts Redis and waits for readiness recovery. On failure print logs, always clean **disposable CI** volumes. Job timeout 15 minutes. CI workflow exists; check latest run status in GitHub Actions instead of asserting badge green forever.

Possible additional fault tests: SIGKILL worker after claim before effect and after commit, expiry/accept exactly at deadline, cancellation vs payment, notification Redis down and reconnect, DB lock contention and pool limits, retention maintenance across multiple workers, SSE slow/disconnect during startup, multiple subscribers and multi-replica traffic, provider valid output vs fallback and privacy, restore backup into a fresh database. Run these on staging with recorded outcomes; not all are automated by repository.

## 7. Live EC2 verification

Use only a host you control, with evaluation mode. The live verification script requires HTTPS origin without path and real running endpoint; makes synthetic test data and writes local verification/live-simulator.json. On your local repo:

```powershell
curl.exe -i https://3-110-155-2.sslip.io/ready
curl.exe -I https://3-110-155-2.sslip.io/docs
curl.exe -I http://3-110-155-2.sslip.io/
npm.cmd run build
node scripts/live-check.mjs https://3-110-155-2.sslip.io
```

Script checks readiness, docs, evaluation true. If DEMO_ADMIN_PASSWORD set in local process it logs in admin and sends bogus X-Forwarded-For to /api/ops/summary, compares reported actual client IP with checkip.amazonaws.com. Do not put password in logs; run only if actual demo admin exists, and unset after. Then 300/100/120 simulation against live URL, no realistic mode, saved JSON results. Run on evaluation host at safe time, not while evaluators are competing for same synthetic resources. Record AWSEC2 instance type, exact deployed commit, timestamp, simulation mode and who ran it. On EC2 check SQL audit afterward, CPU/RAM/disk/backlog/metrics during workload. Separate readiness test from concurrency performance statement.

Manual live AI: sign in synthetic customer, place order, ask support. Inspect response via browser network or API: status equals GET order, delay reason correctly derived, grounded true, tool_calls expected, source model for verified provider output or template fallback; provider key configured does not prove successful call. Ask an adversarial "pretend delivered" question while not delivered, try another customer's order (403), delivered order answer no location/ETA. For rate limits use test env without costly provider requests.

## 8. Measured evidence and limits

Repository's existing README recorded 28 local tests passing incl integration; 300 orders/100 moving riders over 120s, 300 delivered, 126s including drain; assignment 469/619/721ms p50/p95/p99, maximum observed rider load 2, zero simulator errors/ping failures/audit violations. Existing architecture notes reported EXPLAIN used events_order_idx and order_ready_age; small table kitchen sequential scan was plausible. These are historical local observations from repository notes. New tests were not run solely for documentation generation. Do not treat as new measurement or sustained 50k/day certification.

Deployment evidence from operator terminal: PostgreSQL 16 accepted connections, Redis PONG, 17 tables, four migrations recorded (001_initial.sql, 002_hardening.sql, 003_recovery.sql, 004_customer.sql), Caddy obtained TLS certificate, public /ready 200 and HTTP redirect 308. Idle baseline ~2.9GiB available of 3.7GiB RAM, ~20GiB free disk (17% used). Targeted GPS fix deployed and worker startup + HTTP 200 logged 25 December 2026. Dockerfile permission correction exists in reviewed Git commit 1498c6a; verify the deployment after pushing, because GitHub commit is not automatically EC2 image. No independently recorded AWS load measurement included here.

| Evidence to include in submission | Where to get |
|---|---|
| Public URL and /docs | Browser, curl |
| Latest deployment commit and health | git log, docker ps, /ready |
| Four migrations | schema_migrations select |
| Local and current CI logs | npm test / Actions |
| Live simulation JSON | verification/live-simulator.json after authorized run |
| Invariant counts | audit output |
| Live SSE proof | Customer UI or authenticated event stream |
| AI provider proof | source=model and correct actual state (template also valid fallback) |
| Worker/DB/Redis logs | Docker Compose, redact secrets |
| Deployment design | architecture/runbook |
 
## 9. Evaluation checklist and walkthrough

| Requirement | Implementation | How to demonstrate |
|---|---|---|
| M1 (auth/roles, validation/errors/docs) | JWT bcrypt/Zod and role/owner, consistent envelope, OpenAPI | Unauthorized requests, swagger |
| M2 (state/idempotency) | Order locks, server price, unique key/hash, legal graph | 12 parallel creates, invalid transition, cancellation |
| M3 (locations) | Redis GEO + Lua freshness/prune, clock skew | Ping, wait offline, nearest search |
| M4 (dispatch concurrency) | Durable PG jobs, leases, reservation, lock and partial unique indexes | Race/expiry tests, simulator + audit |
| M5 (realtime ETA) | Grouped SSE, refresh and route-aware estimates, privacy | Move rider, ETA and final stream |
| M6 (payments) | HMAC raw bytes, time bound, unique event/capture, refund handling | Forged/stale/replay and late payment tests |
| M7 (AI) | Read-only tool, evidence reason, exact output guard/fallback | Compare order facts; provider outage/prompt injection |
| G1 race tests | Concurrent create, accept, expiry, payment, recovery | Integration suite |
| G2 simulator | Configured 200 default, 300 validation, 100 moving riders | SIM_* commands and audit |
| Bonus batching | Two-order feasible route/detour/reservation | Route tests / rider route API |
| Bonus surge | Configurable pressure radius/detour policy | Unit test, ops zone, surge event |
| Bonus rate limiting | Redis IP/actor counters | 429 and isolated second actor |

**Q: How do you prevent double assignment?** Order row lock + partial unique pending/accepted indexes; rider row lock and CHECK on active+reserved <= capacity. Reserve on offer and atomically convert reservation to active assignment on acceptance. Worker token fencing and transaction rollback preserve invariants under retries.

**Q: Rider accepts after 30 seconds?** Database clock compares deadline inside locked transaction with final guarded update even after lock wait. Reject 409; expiry releases reserved capacity, requeues order, cooldown skips recent recipient. Same currently accepted retry is idempotent; stale after reassignment rejected.

**Q: How do location writes scale?** One bounded atomic Lua write (GEO, timestamp ZSET, latest hash, pubsub), not SQL per 5 seconds. Search by radius/sorted distance plus freshness; atomic prune. 100 riders ~20 writes/sec ideal; N riders N/5. Grouped SSE only interested channels, coalesced authoritative reads. Monitor CPU, Redis memory and subscriptions as city grows, partition only when needed.

**Q: What about a crash after READY but before dispatch?** Status and job commit together in PostgreSQL; NOTIFY hint + fallback; expired lease retry; transaction + constraints ensure effect safety. Notification queue separate.

**Q: Is real payment or production HA implemented?** No: signed mock events and refund bookkeeping validate logic; one AWS VM demonstrates deployment, no real processor/payout or multi-host HA. This clarity is stronger than claiming unsupported features.

