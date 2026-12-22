# Tomato Dispatch

[GitHub Actions](https://github.com/vedshreepund/Tomato/actions) · [OpenAPI contract](backend/src/openapi.json) · [Design walkthrough](ARCHITECTURE_WALKTHROUGH.md)

Tomato matches paid, ready orders to nearby riders. Customers follow delivery over SSE. Restaurants manage their menu and kitchen queue. Riders share GPS and accept or reject offers. Administrators provision accounts, review delays and confirm external refunds.

**Deployment status** — AWS Singapore configuration is included. No public URL or live benchmark has been verified. Local endpoints are [dashboard](http://localhost:3000/), [API docs](http://localhost:3000/docs), [OpenAPI JSON](http://localhost:3000/openapi.json) and [readiness](http://localhost:3000/ready).

## Run on Windows

Use Node 22.18+ and Docker Desktop with Linux containers. From the repository root in PowerShell, run the following once. Existing local settings are preserved.

```powershell
npm.cmd ci
if (!(Test-Path .env)) {
  $secret = node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
  (Get-Content .env.example) -replace '^JWT_SECRET=.*$',"JWT_SECRET=$secret" | Set-Content -Encoding ascii .env
}
docker compose up -d --wait postgres redis
npm.cmd run build
node --env-file=.env dist/scripts/start-all
```

Leave that terminal running. The supervisor applies migrations once and starts separate API, dispatch, notification and maintenance children. Ctrl+C stops them. To stop the data services, run `docker compose stop postgres redis`. To run the entire local stack in Docker instead, stop the supervisor and use `docker compose up -d --build`.

### Walkthrough accounts

In a second terminal set a private DEMO_ADMIN_PASSWORD of at least 16 characters, then seed the demo accounts. Preserve this password for future runs.

```powershell
$env:DEMO_ADMIN_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'Admin password' -AsSecureString)).Password
node --env-file=.env dist/scripts/demo.js
```

| Role | Demo email | Password |
|---|---|---|
| Customer | customer@tomato.example | TomatoDemo2026! |
| Restaurant | restaurant@tomato.example | TomatoDemo2026! |
| Rider | rider@tomato.example | TomatoDemo2026! |
| Admin | admin@tomato.example | Private value set at seeding |

Use separate browser profiles. Log in at the root. Send rider coordinates near 19.8762, 75.3433 and keep sending every five seconds. GPS requires localhost or HTTPS. For simulated locations use the manual fields. Place an order, click **Pay now** in evaluation mode, accept in the kitchen and mark ready. Accept the rider offer within 30 seconds. Watch **Track live** while the rider picks up and delivers. Open **Past** for the timeline. Use synthetic data only.

The optional evaluation console is at `/demo.html`. Public self-registration creates customers. Administrators provision other roles. Evaluation actors require no email.

## API and payments

Send the JWT as `Authorization: Bearer <token>`. All API errors use `{error:{code,message,details?,request_id}}`. The [contract](backend/src/openapi.json) includes request and response examples.

* POST /api/orders requires a unique Idempotency-Key per customer and intended order. Retrying identical normalized items and coordinates returns the original order. A changed payload with that key returns 409. Totals come from integer menu prices and are returned as numbers in major currency units.
* For POST /api/payments/webhook send the original JSON bytes and X-Signature `t=<unix>,v1=<hex>`. Compute HMAC-SHA256 over the timestamp, a period and the exact body. The evaluation key is `whsec_aiopen_r2_test`. Invalid signatures and timestamps outside five minutes return 401. An identical valid event returns 200 with duplicate=true and has no second effect. Conflicting reuse returns 409.
* To simulate a payment locally, use `node --env-file=.env dist/scripts/pay.js FULL_UUID AMOUNT`. Copy the full UUID from order details. The short card label is for display.
* A paid cancellation or extra capture requires a refund. Confirm only after an external refund succeeds. There is no real settlement integration.

## Configuration

Use [.env.example](.env.example) for local evaluation. Never commit credentials or share an evaluation database with real customers.

| Variables | Meaning |
|---|---|
| NODE_ENV, ENABLE_EVAL | evaluation and true enable actor seeding and test payments. Production rejects these hooks and the public test secret. |
| DATABASE_URL, REDIS_URL | Direct PostgreSQL URL for LISTEN and NOTIFY, and Redis with GEO and noeviction |
| JWT_SECRET, PAYMENT_WEBHOOK_SECRET | Independent signing keys. Use random private values outside evaluation. |
| PORT, CORS_ORIGIN, TRUST_PROXY_HOPS | 3000 locally, allowed origins, 0 direct or 1 behind the supplied proxy |
| ROUTE_BATCHING, PREP_MINUTES | true, 15 minutes |
| SURGE_MIN_WAITING, SURGE_AGE_SECONDS | 5 waiting orders and oldest ready for at least 30 seconds |
| DISPATCH_RADIUS_KM, OFFER_TIMEOUT_SECONDS, RIDER_OFFLINE_SECONDS | 10 km, 30 s, 60 s |
| WORKER_CONCURRENCY, NOTIFY_CONCURRENCY, DB_POOL_MAX | 8, 8, 8 locally. AWS sets 6 connections per pool. |
| DB_STATEMENT_TIMEOUT_MS, DB_LOCK_TIMEOUT_MS | 5000 and 2000 |
| REDIS_TIMEOUT_MS, READY_TIMEOUT_MS | 1500 and 2000 |
| JOB_FALLBACK_POLL_MS, DISPATCH_ALERT_THRESHOLD, TRACKING_RECONCILE_MS | 5000, 5 attempts, 30000 |
| AI_BASE_URL, AI_MODEL, AI_API_KEY | OpenAI-compatible endpoint, tool-capable model and private key. Groq example below. |

```dotenv
AI_BASE_URL=https://api.groq.com/openai/v1
AI_MODEL=openai/gpt-oss-20b
```

Set AI_API_KEY privately and restart. The customer question and limited, authorized order facts are sent to the provider. Do not put sensitive information in a question. The model calls get_order_context and composes the reply from approved sentences. Unexpected wording or a provider failure falls back to a template. Inspect source, delay_reason and eta_seconds in POST /api/support/ask. Support cannot modify an order.

## Verification

```powershell
npm.cmd run typecheck
npm.cmd test
docker build -t tomato-dispatch:local .
node scripts/verify-phase.mjs
npm.cmd run test:dashboard
```

The default test command skips service-dependent tests. The phase runner starts separate fresh Docker networks for integration and simulation and runs `node dist/scripts/audit.js` on both. Rebuild the image when dependencies change. The browser test needs Chrome and local development PostgreSQL and Redis. It drops only its temporary PostgreSQL schema. Use disposable Redis because it writes short-lived rider and quota data.

Local Phase 5 verification passed 28 tests including integration. With 100 moving riders and 300 orders submitted over 120 seconds, 300 were delivered in 126 seconds including drain. Assignment p50/p95/p99 were 469/619/721 ms. There were zero simulator errors, failed pings or audit violations. Observed maximum rider load was two. This is a local sample. It does not establish sustained capacity for 50,000 orders per day.

## AWS Singapore deployment

Use AWS CLI v2 with Lightsail permissions, OpenSSH, Node and a public GitHub revision on main. The create command incurs instance charges. Confirm the [bundle and billing](https://aws.amazon.com/lightsail/pricing/) first. No Render resources are needed.

```powershell
aws sts get-caller-identity
node scripts/lightsail.mjs create small_3_0
# Wait for Ubuntu startup and AWS SSH host keys.
node scripts/lightsail.mjs deploy
node scripts/lightsail.mjs status
```

Deploy uses the current committed revision, copies only the AI settings over SSH and generates private database, JWT and admin values remotely. It allows SSH from the operator's public IPv4 address and serves the API through Caddy on ports 80 and 443. By default the URL uses a public IP-based sslip.io hostname. Set PUBLIC_HOST to a domain pointed at the instance to use your own DNS. PostgreSQL and Redis stay internal. The generated administrator password is in the protected remote tomato/.env. Keep it private.

After deployment, use the printed origin in place of the placeholder. Setting DEMO_ADMIN_PASSWORD to the remote value in your shell also checks the forwarded client IP. Use only your own verified host.

```powershell
npm.cmd run build
node scripts/live-check.mjs https://YOUR_HOST
node scripts/lightsail.mjs audit
```

The live check creates test data and saves verification/live-simulator.json. The audit runs in the API container. For updates, push a tested revision and rerun deploy. Check the hostname after stopping and starting the VM because the public IP may change. To retire the demo, export any needed data and delete the instance in Lightsail. Stopping it alone can still incur charges.

## Limits

One VM is a single point of failure. Persistent volumes are not backups. The public evaluation hooks and shared demo credentials are for a time-limited assessment. Disable them before serving real users. Location and ETA are estimates. Map tiles are supplied by [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/). Maps require network access. Manual coordinates remain available.
