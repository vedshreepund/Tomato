<div align="center">

# Tomato

**Real-time food delivery dispatch, built around correctness under concurrency.**

An asynchronous, location-aware backend with transactional rider assignment, signed payments, live tracking, route batching and grounded AI support.

[Live deployment](https://3-110-155-2.sslip.io/) · [API documentation](https://3-110-155-2.sslip.io/docs) · [Readiness](https://3-110-155-2.sslip.io/ready) · [CI](https://github.com/vedshreepund/Tomato/actions)

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)

</div>

## Problem

At a design target of 50,000 orders per day in one city, the difficult part of delivery is not simply creating an order. It is making the right assignment even when payments, kitchen updates, rider movements, retries and customer tracking arrive concurrently.

Tomato enforces three central business invariants: **one current assignment per order, no rider load above capacity, and no restaurant acceptance before a verified payment.** PostgreSQL is the source of truth for business state; Redis is the fast location and event plane. Rider selection happens in a durable queue worker, never in the order-status HTTP request.

This is an evaluation-ready system, not a certified production service or real payment processor. The workload target is a design requirement, not a claim of verified 50,000-order daily throughput.

## Engineering highlights

| Capability | Implementation |
|---|---|
| Orders and pricing | Strict lifecycle, transactional idempotency, server-side menu price snapshots, serviceability checks |
| Security | JWT role/ownership checks, bcrypt, Zod, CORS and Helmet, Redis-backed rate limits, guarded production configuration |
| Dispatch | PostgreSQL queue, leases, row locks, partial unique indexes, capacity reservations, offer expiration and rejection |
| Locations | Redis GEO, freshness sorted set, atomic Lua updates and pruning, 60-second offline detection, clock-skew tolerance |
| Reliability | Bounded retries with jitter and alerts, isolated notification queue, LISTEN/NOTIFY with fallback polling, recovery before pickup |
| Tracking | Authorized SSE, grouped subscriptions, batched reads, dirty-flag refresh, heartbeat, backpressure handling, route-aware ETA |
| Payments | Raw-body HMAC validation, replay-safe event processing, capture identity, refund requests and external refund receipts |
| AI support | Read-only authorized tool, evidence-based delay classification, validated model wording and deterministic fallback |
| Efficiency | Two-order route batching, configurable surge-aware search radius and detour policy, index-backed queries, bounded pools |
| Engineering | TypeScript, migration checksums, structured logs, metrics, SQL invariant audit, CI and load simulator |
| Interfaces | Customer, restaurant, rider and administrator dashboards; OpenAPI and Swagger UI |

## Architecture

```mermaid
flowchart LR
    U["Browser / API clients"] --> E["Caddy / Nginx"]
    E --> A["Express API + SSE"]
    A --> P[("PostgreSQL: business state")]
    A --> R[("Redis: GEO, freshness, quotas")]
    A --> M["Optional model provider"]
    P --> D["Dispatch and expiry workers"]
    D --> R
    D --> P
    P --> N["Notification worker"]
    N --> R
    R -->|Pub/Sub invalidation| A
    K["Maintenance"] --> P
    K --> R
```

The AWS deployment uses one EC2 instance in Mumbai and four containers: Caddy, the application (supervised API, dispatch, notifications and maintenance), PostgreSQL and Redis. The local Compose architecture also supports separately scaled API and worker containers behind Nginx. See the [architecture walkthrough](ARCHITECTURE_WALKTHROUGH.md) for the actual concurrency model and [deployment runbook](docs/DEPLOYMENT_RUNBOOK.md) for the topology differences.

## Quick start

Requires Node.js 22.18+ (Node 22 is used in CI and Docker), Git, and Docker with Compose. On Windows use Docker Desktop in Linux-container mode. The root directory contains the package manifest, Dockerfile and Compose files.

```powershell
git clone https://github.com/vedshreepund/Tomato.git
cd Tomato
npm.cmd ci
if (!(Test-Path .env)) {
  $secret = node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
  (Get-Content .env.example) -replace '^JWT_SECRET=.*$',"JWT_SECRET=$secret" | Set-Content -Encoding ascii .env
}
docker compose up -d --wait postgres redis
npm.cmd run build
node --env-file=.env dist/scripts/start-all
```

Leave this terminal running. The supervisor migrates the schema before launching children. Alternatively, stop the supervisor and run `docker compose up -d --build` to use the all-Docker topology. Do not run both topologies on the same ports.

Open:

- [Dashboard](http://localhost:3000/), [demo console](http://localhost:3000/demo.html)
- [Swagger UI](http://localhost:3000/docs), [OpenAPI JSON](http://localhost:3000/openapi.json)
- [Liveness](http://localhost:3000/health), [readiness](http://localhost:3000/ready)
- [Metrics](http://localhost:3000/metrics) (admin authorization required in production)

### Try the complete lifecycle

In a second PowerShell terminal, seed only a disposable evaluation environment:

```powershell
$env:DEMO_ADMIN_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'Private admin password' -AsSecureString)).Password
node --env-file=.env dist/scripts/demo.js
Remove-Item Env:DEMO_ADMIN_PASSWORD
```

| Role | Local evaluation email | Local evaluation password |
|---|---|---|
| Customer | customer@tomato.example | TomatoDemo2026! |
| Restaurant | restaurant@tomato.example | TomatoDemo2026! |
| Rider | rider@tomato.example | TomatoDemo2026! |
| Admin | admin@tomato.example | The private value entered above |

These are synthetic demo credentials, not real administrator credentials. Use separate browser profiles or windows with separate session storage. Send rider coordinates near `19.8762, 75.3433`, then keep the rider online. As a customer select a menu item and delivery pin, place an order and pay in evaluation mode. As restaurant accept and mark ready; as rider accept within 30 seconds, pick up and deliver. In the customer dashboard open **Track live**, then ask support where the order is or why it is late. Check Past for the timeline.

## API at a glance

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /api/auth/login | Obtain JWT |
| POST | /api/orders | Idempotent order creation |
| POST | /api/orders/:id/status | Authorized state transition |
| GET | /api/orders/:id | Current order |
| POST | /api/riders/:id/location | Location heartbeat |
| GET | /api/riders/:id/offers | Pending unexpired offers |
| POST | /api/riders/:id/offers/:offerId/accept | Atomic assignment |
| POST | /api/riders/:id/offers/:offerId/reject | Release reservation and requeue |
| GET | /api/orders/:id/track | Live SSE |
| POST | /api/payments/webhook | Verify and apply signed payment |
| POST | /api/support/ask | Read-only grounded support |
| POST | /api/eval/actors | Evaluation-only synthetic actors |

JWTs are sent as `Authorization: Bearer <token>`. The order endpoint requires `Idempotency-Key`; the webhook requires `X-Signature`. The order response includes `id`, `status` and numeric `total`. The complete executable contract is [backend/src/openapi.json](backend/src/openapi.json). See [API reference and examples](docs/API_AND_INTEGRATION.md) for request bodies, roles, errors and a runnable Node smoke test.

## Verification and measured evidence

```powershell
npm.cmd run typecheck
npm.cmd test
docker build -t tomato-dispatch:local .
node scripts/verify-phase.mjs
npm.cmd run test:dashboard
```

The standard test command skips live-dependency tests unless enabled. The phase runner uses isolated Docker networks; the dashboard suite requires Chrome plus disposable local PostgreSQL and Redis. The [testing guide](docs/TESTING_AND_EVALUATION.md) explains the CI matrix and live checks.

Local verification on 25 December 2026 used isolated PostgreSQL 16 and Redis 7 containers.

| Test | Recorded result |
|---|---:|
| Tests including integration | 32 passed across two test invocations |
| Orders / moving riders | 300 / 100 |
| Submission window | 120 seconds |
| Assigned / delivered at the window | 300 / 294 |
| Delivered after drain | 300 |
| Additional time to last delivery | 2.189 seconds |
| Server assignment latency P50 / P95 / P99 | 472 / 881 / 1295 ms |
| Tracked streams completed | 10 / 10 |
| Simulator errors / failed pings / audit violations | 0 / 0 / 0 |
| Maximum observed rider load | 2 |

The simulator measures assignment using database timestamps returned by the API. These local results use short synthetic service times. Run the [deployment checks](docs/DEPLOYMENT_RUNBOOK.md) after a release to verify AWS separately. The optional worker probe is `GET /ready?workers=1`.

## Configuration and deployment

Local evaluation uses [.env.example](.env.example); strict production configuration starts from [.env.production.example](.env.production.example). Do not commit actual environment files. In evaluation, the prescribed mock payment secret and synthetic-actor endpoint are enabled. In production, evaluation hooks, the public test secret, wildcard CORS and weak placeholder secrets are rejected.

For AWS, see [the deployment runbook](docs/DEPLOYMENT_RUNBOOK.md). It covers initial setup, targeted redeployment, rollback, the Docker permission fix, persistent volumes, backup verification and optional Lightsail automation. See [security and reliability](docs/SECURITY_AND_RELIABILITY.md) for failure modes and production limitations.

## Repository guide

```text
backend/src/
  config/           Environment validation
  db/               Pool, Redis, transactions and SQL migrations
  middleware/       HTTP authentication, errors and request IDs
  modules/          Auth, menu, orders, payments, dispatch, riders,
                    tracking, support and evaluation
  workers/          Leased jobs, dispatch, notifications, recovery
  observability/    Logs and Prometheus-style metrics
  app.ts            Express composition and API wiring
  server.ts         Runtime startup and graceful shutdown
  openapi.json       Machine-readable contract
backend/tests/       Unit, integration, provider and race coverage
ai/                  Read-only tool orchestration and response validation
frontend/            TypeScript dashboards, maps and static assets
infra/               Caddy and Nginx configuration
scripts/             Build, seeding, simulator, audit, cleanup and deployment
.github/workflows/   Continuous integration
```

## Detailed documentation

| Document | What it explains |
|---|---|
| [Architecture walkthrough](ARCHITECTURE_WALKTHROUGH.md) | Data ownership, state machine, locks, queues, location, batching, recovery, ETA and scaling |
| [API and integration](docs/API_AND_INTEGRATION.md) | Every endpoint, role policy, payload examples, evaluation contract, signed webhook and smoke script |
| [Security and reliability](docs/SECURITY_AND_RELIABILITY.md) | Authentication, money, threat controls, race/failure cases, observability and production boundaries |
| [Frontend and AI](docs/FRONTEND_AND_AI.md) | Role dashboards, map behavior, authorized tool loop, delay taxonomy and fallback |
| [Deployment runbook](docs/DEPLOYMENT_RUNBOOK.md) | Local, AWS and strict production setups, backups, migrations, updates, rollback and troubleshooting |
| [Testing and evaluation](docs/TESTING_AND_EVALUATION.md) | Tests, simulator, invariants, performance evidence, checklist and walkthrough answers |
| [Engineering decisions](docs/ENGINEERING_DECISIONS.md) | Trade-offs, capacity planning, residual risks and next steps |

## Boundaries

A single VM is a single point of failure. Redis Pub/Sub is not a durable replay log. ETA uses geographic distance and assumptions, not traffic predictions. Real payment settlement and refund execution are outside scope. Synthetic actors and demo payments are intended for assessment only. Use authorized data and respect map tile usage policies. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

