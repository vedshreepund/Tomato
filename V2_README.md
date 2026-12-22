# Tomato Dispatch v2 — hardened TypeScript full-stack backend

Node.js + Express, PostgreSQL, Redis GEO, leased durable queues, two independent workers, authenticated SSE, signed mock payments, refund reconciliation, menu prices, basic frontend and grounded AI.

Read **ARCHITECTURE_WALKTHROUGH.md** for the detailed explanation of every module, database schema, request path, concurrency invariant, failure mode and judging strategy.

## What changed

| # | Hardened requirement | Main implementation |
|---|---|---|
| 1 | Production config rejects placeholder signing secrets, eval hook and wildcard CORS | config/env.ts |
| 2 | Menu authority, integer minor-unit pricing, order price snapshots | menu/, orders/, migration 002 |
| 3 | Terminal tracking closes and redacts rider location; terminal AI redacts ETA | tracking/, ai/, support/ |
| 4 | Late payment and paid cancellation produce durable refund requests | payments/, orders/, migration 002 |
| 5 | Valid repeat webhook returns 200; same ID cannot apply twice | payments/ |
| 6 | Configured proxy trust and authenticated actor-based support limits | app.ts, rate-limit.ts, nginx |
| 7 | Zod upgraded, lockfile regenerated | package.json, package-lock.json |
| 8 | Retry backoff 2/4/8/16/32/60s; durable alert | dispatch/ |
| 9 | Atomic stale GEO/seen/location pruning | location.service.ts, maintenance |
| 10 | Compact SSE, max 20 lines and units per item, 100 total units | orders/, tracking/payload.ts |
| 11 | Cleanup registered before async SSE start; no per-client timer | tracking.service.ts |
| 12 | Dirty-flag refresh loop coalesces rather than drops updates | tracking.service.ts |
| 13 | Latency-bounded readiness, Redis commands, DB statement/lock timeouts | db/, app.ts |
| 14 | Separate durable notification table and independently scalable worker | notification.worker.ts |
| 15 | Shared order groups and on-demand exact-channel subscriptions | tracking.service.ts |
| 16 | PostgreSQL LISTEN/NOTIFY wakers + due-time and 5s fallback polling | queue.ts, migration 002 |
| 17 | Nginx load balancer, scalable API/worker/notifier replicas | compose.yaml, infra/nginx/ |
| 18 | Checksummed migrations, JSON logs, Prometheus metrics, scheduled maintenance | db/, observability/, scripts/ |
| TS | Strict TypeScript for backend, workers, AI, frontend, scripts and tests | tsconfig.json |

## Quick start (Windows PowerShell)

Prerequisites: Node 22+, Docker Desktop with Compose, Git. Keep the previous project or database backup until migration verification passes. Extract this source directory and open it in VS Code.

```powershell
cd tomato-v2
npm ci
Copy-Item .env.example .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
# Paste generated value into .env as JWT_SECRET.
npm run typecheck
npm test
docker compose up -d --build --scale api=2 --scale worker=2 --scale notifier=2
docker compose ps
Invoke-RestMethod http://localhost:3000/ready
```

- Frontend: http://localhost:3000/
- Swagger UI: http://localhost:3000/docs
- OpenAPI: http://localhost:3000/openapi.json
- Prometheus metrics: http://localhost:3000/metrics
- JSON logs: `docker compose logs -f api worker notifier maintenance`

The **proxy** owns port 3000. API replicas expose internal 3000 only. The database and Redis host ports are bound to loopback. The migration container applies SQL migrations once before the other containers start. If you build from an existing v1 Docker project, preserve its Compose project name and volumes; use an explicit `-p PROJECT_NAME` and take a backup first. A different Compose project name will create a different fresh database.

### Important environment modes

`.env.example` uses `NODE_ENV=evaluation` deliberately. The evaluator requires `ENABLE_EVAL=true` and `PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test`. Set a random JWT secret; never commit `.env`.

Production uses `NODE_ENV=production`, `ENABLE_EVAL=false`, independent strong random JWT/payment secrets and explicit HTTPS CORS origins. The process refuses to start if these rules are violated. Production and evaluation cannot share these security settings; keep the evaluator on an isolated temporary environment. `compose.production.yaml` is an external-service deployment starting point with managed DB/Redis URLs, not a public TLS deployment. See the walkthrough.

## Manual API demonstration

PowerShell:

```powershell
$base="http://localhost:3000"
$seed=@{riders=2;restaurants=1;customers=1;near=@{lat=26.2183;lng=78.1828};rider_capacity=2}|ConvertTo-Json -Depth 5
$a=Invoke-RestMethod -Method Post -Uri "$base/api/eval/actors" -ContentType application/json -Body $seed
$c=$a.customers[0]; $restaurant=$a.restaurants[0]
$cAuth=@{Authorization="Bearer $($c.token)"}
$rAuth=@{Authorization="Bearer $($restaurant.token)"}
$menu=Invoke-RestMethod -Uri "$base/api/restaurants/$($restaurant.id)/menu" -Headers $cAuth
$meal=$menu.menu | Where-Object {$_.sku -eq "meal"} | Select-Object -First 1
$headers=@{Authorization="Bearer $($c.token)";"Idempotency-Key"=[guid]::NewGuid().ToString()}
$body=@{restaurant_id=$restaurant.id;items=@(@{menu_item_id=$meal.id;quantity=1});delivery=@{lat=26.225;lng=78.19}}|ConvertTo-Json -Depth 8
$order=Invoke-RestMethod -Method Post -Uri "$base/api/orders" -Headers $headers -ContentType application/json -Body $body
$order
# Make payment using the mock signed provider. Use the SERVER total.
docker compose exec --index 1 api node dist/scripts/pay.js $order.id $order.total
Invoke-RestMethod -Method Post -Uri "$base/api/orders/$($order.id)/status" -Headers $rAuth -ContentType application/json -Body '{"status":"ACCEPTED"}'
Invoke-RestMethod -Method Post -Uri "$base/api/orders/$($order.id)/status" -Headers $rAuth -ContentType application/json -Body '{"status":"READY"}'
foreach($r in $a.riders) {
 $auth=@{Authorization="Bearer $($r.token)"}
 Invoke-RestMethod -Method Post -Uri "$base/api/riders/$($r.id)/location" -Headers $auth -ContentType application/json -Body '{"lat":26.2183,"lng":78.1828}'
}
# Wait a second and check offers.
foreach($r in $a.riders) {
 $auth=@{Authorization="Bearer $($r.token)"}
 $f=Invoke-RestMethod -Uri "$base/api/riders/$($r.id)/offers" -Headers $auth
 if($f.offers.Count -gt 0){$rider=$r;$riderAuth=$auth;$offer=$f.offers[0];break}
}
Invoke-RestMethod -Method Post -Uri "$base/api/riders/$($rider.id)/offers/$($offer.offer_id)/accept" -Headers $riderAuth -ContentType application/json -Body '{}'
```

If no offer, keep both riders online (ping every 5 seconds), wait for retry, and repeat the offers loop. Requests are not allowed to accept after 30 seconds.

In another terminal:

```powershell
curl.exe -N -H "Authorization: Bearer CUSTOMER_TOKEN" "http://localhost:3000/api/orders/ORDER_ID/track"
```

```powershell
Invoke-RestMethod -Method Post -Uri "$base/api/orders/$($order.id)/status" -Headers $riderAuth -ContentType application/json -Body '{"status":"PICKED_UP"}'
Invoke-RestMethod -Method Post -Uri "$base/api/orders/$($order.id)/status" -Headers $riderAuth -ContentType application/json -Body '{"status":"DELIVERED"}'
$q=@{order_id=$order.id;question="Where is my order?"}|ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$base/api/support/ask" -Headers $cAuth -ContentType application/json -Body $q
```

The last SSE message is terminal, has no items and no rider location, then closes. Repeat the webhook with the same valid signed event ID: it returns 200 with duplicate=true. Paid cancellation and a late payment for a cancelled order create pending refund requests.

## Test and benchmark

```powershell
npm run typecheck
npm test
npm audit --omit=dev
$env:RUN_INTEGRATION="1"
npm test
Remove-Item Env:RUN_INTEGRATION
$env:SIM_RIDERS="100"
$env:SIM_ORDERS="300"
$env:SIM_SECONDS="120"
npm run simulate
docker compose exec -T --index 1 api node dist/scripts/audit.js
```

The simulator now purchases the seeded `meal` SKU from each restaurant and sends the **returned** order total to the signed payment provider. Never reuse a running simulator's unexpired actors in a new isolated run; use fresh disposable volumes or wait until old riders are offline. Do not delete production volumes.

To demonstrate fast dependency failure in a disposable stack:

```powershell
docker compose stop redis
curl.exe -sS -m 5 -w " HTTP %{http_code} time %{time_total}s" http://localhost:3000/ready
docker compose start redis
```

Expected: 503 within the readiness timeout; wait for Redis reconnection and verify /ready returns 200 again.

GitHub Actions starts 2 API, 2 dispatch and 2 notification replicas and runs real integration tests, load simulation, invariant audit and outage check. Create the public repo after unlock only. Do not claim the full Docker load test passed until your actual CI/local run is green.

## Upgrade from v1

1. Stop writes; take pg_dump and Redis backups; verify restores on a disposable copy.
2. Copy updated source into your existing Git repo (preserve its history). Keep the same Compose project/database.
3. Use `npm ci`, `npm run build`; run migrate once, then launch new API/workers. Do not run old v1 and v2 workers concurrently because the notification table/job schema changed.
4. Migration 001 is idempotent bootstrap; migration 002 adds menu/refunds/notification queue/alerts and moves legacy NOTIFY jobs. Existing orders remain. Populate genuine menus for existing restaurants. Historical v1 order-idempotency hashes were generated under the old request contract; use new keys for new v2 orders and preserve historic snapshots.
5. Rollbacks involving schema changes require a tested backup/restore or a new forward migration; never edit a migration already applied.

## Verification and limits

Typechecked strict TypeScript, 8 unit tests passed, runtime dependency audit returned zero vulnerabilities. Actual PostgreSQL 16 fresh and legacy migration checks and a database/HTTP smoke test passed (concurrent idempotent creation, canonical pricing, signed repeat webhooks, cancellation refunds, notification wakeups, competing reservation, terminal SSE and fast dependency-failure readiness). All checked invariants were zero. Docker/Redis full HTTP integration and the 300-order simulation have not been executed here. The included instructions and CI perform them.

The evaluator's order request schema was not provided; this version requires at least one valid catalog item (menu_item_id, SKU, or unambiguous name). An arbitrary client total cannot override catalog prices. Confirm the evaluator sends valid items or queries menu; exact mandated eval actor/offers/webhook/order response contracts are unchanged.

Refund requests are durable flags for downstream reconciliation, not transfers of actual money. ETA and routing are straight-line estimates, not road routing; optional LLM tool intent uses a deterministic grounded fallback. Nginx/Docker topology and live Redis outage/recovery need testing on your deployment, and production needs TLS, restricted networking, managed secret storage, backups, capacity testing, and an actual refund provider.
