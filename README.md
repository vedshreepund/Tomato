# Tomato Dispatch v3

## Role dashboards

Open the site root and sign in. The account role selects the dashboard. Customers can register directly. To bootstrap an administrator, set ADMIN_EMAIL and ADMIN_PASSWORD (12–72 characters) in the shell and run `node --env-file=.env dist/scripts/admin.js` after building and migrating. Use the admin dashboard to create restaurant and rider accounts.

Restaurants enter dishes by SKU and price, then accept paid orders and mark them ready. Riders update their coordinates regularly to receive offers. Keep the dispatch worker running. Customers can track orders and ask about delays. Use **Refresh orders** for new orders and status actions. The signed payment webhook requires an external sender. Only confirm refunds after settlement.

Support uses live order facts. Setting AI_API_KEY and AI_MODEL enables model-based intent classification through AI_BASE_URL. Without those settings or if the provider fails, local intent matching handles questions.

Run `npm run test:dashboard` with local PostgreSQL, Redis, Chrome and a development .env. The browser test uses port 31842 and creates and drops a temporary database schema. Use a development Redis instance because rider locations and rate limits are written to it.

## Verify on Windows

Use Node 22.18+ and Docker Desktop with Linux containers. Extract the archive into a new directory. Keep port 3000 free. In PowerShell inside the directory containing package.json run

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify.ps1
```

The script creates an evaluation-only .env if absent, starts two replicas each of the API, dispatch and notification processes, runs the tests, simulates 300 orders over 120 seconds, and checks PostgreSQL invariants. The stack stays up for inspection. Stop with `docker compose -p tomato-verification down`. The script is intended for disposable local data. Do not expose the demo credentials or mock provider on a real payment environment.

Open http://localhost:3000/docs for the contract, /demo.html for the evaluation console or /ops.html for the legacy operations summary. The legacy summary takes an admin token without the Bearer prefix. Never use the example JWT secret on a publicly accessible deployment.

## Changes since v2

- Migration 003 adds order versions, serviceability, capture identity, review and receipt records, recovery state and queue indexes. Back up PostgreSQL, drain old workers, apply migrations once, then start v3 services. Keep previous migrations byte-identical. Test rollback on a copy before rollout. The historical v2 notes below describe the original baseline.
- Dispatch now has an independent expiry loop. Jobs use 45-second leases with renewal, randomized retries bounded at 60 seconds, oldest-ready ordering and bounded wakeups on rider return. DB_POOL_MAX defaults to 8 per process. Budget separately for dedicated listeners. Redis commands have a queue limit and a short circuit breaker.
- After 60 seconds of silence the rider goes offline. Maintenance checks up to 250 assignments each 10 seconds. After 30 additional seconds of observed absence it releases pre-pickup assignments or raises an operations alert after pickup. Check the alert before transferring food. Redis outages pause these decisions. A lost Redis dataset can mimic absent riders. Test failover before enabling real traffic.
- GPS accepts optional timestamp in Unix milliseconds. Redis assigns monotonic receipt time per retained rider. SSE clients receive fresh snapshots, version IDs, access checks on send, grouped reads and reconnects. There is no durable SSE replay. A final status recheck narrows the concurrent terminal transition window. A response already in flight cannot be recalled.
- Restaurants default to open with no distance limit. Configure restaurants.accepting_orders and delivery_radius_km in PostgreSQL. Set ROUTE_BATCHING=true to check detour feasibility for up to 16 nearby busy riders using the two-order route planner and a 600-second additional time budget per customer. Default mode preserves nearest available assignment. ETA remains a straight-line estimate. The zone dashboard flags at least five waiting orders with the oldest waiting over 30 seconds. This is a demand signal only. SIM_REALISTIC=1 enables randomized destinations and longer service times.
- Optional data.capture_id deduplicates provider notifications across event IDs. Verified unknown orders and amount mismatches enter payment_review. Investigate these manually against provider records. After an external refund succeeds, POST /api/ops/refunds/{id}/confirm as admin with {"reference":"provider-receipt-id"}. The reference must be unique. No payment processor or settlement feed is connected. The audit reports review records and missing receipts.
- The AI support tool uses dispatch alerts and elapsed pickup time. It cannot diagnose traffic or restaurant conditions without evidence. Histograms are available under tomato_http_request_duration_seconds. CI exercises a Redis outage and recovery. The workflow requires a GitHub runner with Docker.

## Verification limits

The local build and 12 unit tests passed. The 11 integration tests, database migration, chaos run and simulator require live dependencies and remain unverified. Capture query plans against representative staging data before making performance claims. No external deployment, provider reconciliation, automated payouts, multi-host failover or production load certification is included.

See [v2 setup and API examples](V2_README.md) and [the original architecture](ARCHITECTURE_WALKTHROUGH.md) for baseline details.
