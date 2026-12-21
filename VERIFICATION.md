# Tomato v2 — verified results

## Executed successfully

- `npm ci` / dependency installation.
- `npm run typecheck`: strict TypeScript, no errors.
- `npm test`: 8 unit tests passed; 8 full-service integration tests intentionally skipped without RUN_INTEGRATION=1.
- `npm audit --omit=dev`: 0 vulnerabilities reported at verification time; Zod 4.6.7 installed.
- Actual PostgreSQL 16.16: both versioned migrations applied; rerunning did not duplicate migrations.
- Actual legacy-v1 upgrade: a NOTIFY job moved to notification_jobs, jobs contained zero old notifications, a historical paid cancellation received a refund request, refund_status=REQUIRED, exactly two migration records.
- Actual PostgreSQL + Express HTTP smoke test (Redis unavailable): 10 concurrent requests with identical key converged to one order; tampered client total was ignored; unpaid acceptance returned 409; signed duplicate payment returned 200 with duplicate=true; both paid cancellation and late webhook produced refund records; PostgreSQL LISTEN/NOTIFY wake signal observed; competing dispatch jobs reserved exactly one capacity slot; terminal SSE contained no items/rider coordinates; readiness returned 503 within 2.5s.
- Post-smoke audit:
  - rider_invariant_violations: 0
  - duplicate_accepted_orders: 0
  - assignment_mismatches: 0
  - unpaid_accepted_orders: 0
  - missing_cancelled_payment_refunds: 0
  - refund_flag_mismatches: 0
  - orders: 3

## Not yet executed

The workspace had no Docker engine or Redis server. A temporary PostgreSQL installation was used for real database verification. Redis download did not complete. The complete Redis/Docker integration suite, Nginx multi-replica behavior, live subscriber recovery, and 300-order simulation must run on your local machine or GitHub Actions. Do not report performance numbers or a passing live benchmark until measured.

## Reproduce

```powershell
npm ci
npm run typecheck
npm test
npm audit --omit=dev
Copy-Item .env.example .env
docker compose up -d --build --scale api=2 --scale worker=2 --scale notifier=2
$env:RUN_INTEGRATION="1"
npm test
Remove-Item Env:RUN_INTEGRATION
$env:SIM_RIDERS="100"
$env:SIM_ORDERS="300"
$env:SIM_SECONDS="120"
npm run simulate
docker compose exec -T --index 1 api node dist/scripts/audit.js
```
