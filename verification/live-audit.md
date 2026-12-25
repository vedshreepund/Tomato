# Tomato live audit · 24 December 2026

Target [deployment](https://3-110-155-2.sslip.io/) and [Swagger](https://3-110-155-2.sslip.io/docs). The public [repository](https://github.com/vedshreepund/Tomato) was created on 21 December 2026 at 06:50:41 UTC. Local HEAD matched public main at 998c90f. The deployment revision and brief unlock time were unavailable.

| Area | Evidence |
| --- | --- |
| M1 | Chrome rendered sign-in, three evaluation dashboards and 34 Swagger operations. Required paths appeared in OpenAPI. Anonymous access returned 401, customer access to admin operations and another customer's order returned 403. Validation returned 400 with the same error structure. Admin login remains unverified. |
| M2 | Twelve concurrent creates with one key returned one order ID. Changed payload returned 409. Unpaid acceptance and skipped states failed. Paid cancellation flagged a refund. Cancellation after pickup returned 409. |
| M3 | After 61 seconds the closer silent rider was skipped. In a separate test an assigned rider went offline before pickup, a replacement took over and the original acceptance was rejected. That test took 92.6 seconds including delivery. Redis Lua updates GEO, last seen, latest sample and Pub/Sub together. The optional timestamp has a clock sensitivity described below. |
| M4 | The nearest rider got the first offer. After 30 seconds the second rider got the offer and the first received 409. Fifteen concurrent accepts converged on one assignment. A capacity-one rider received the second order only after delivery. |
| M5 | Continuous SSE showed movement, pickup and delivery. Terminal coordinates cleared and the stream closed. In a separate movement check ETA decreased from 92 to 31 seconds. ETA uses estimated distance. |
| M6 | Evaluator secret worked. Forged and stale signatures returned 401. An exact retry returned HTTP 200 with duplicate=true. Twelve parallel submissions applied once. Confirm whether judges require a non-2xx replay response. |
| M7 | Both prompts returned grounded model responses with tool calls. READY mapped to AWAITING_PICKUP and DELIVERED had no remaining ETA. Restaurant delay lookup worked. |
| G1 and G2 | Race integration tests exist. Simulator defaults to 200 orders and 100 riders. The [live run](live-simulator.json) used 300 orders over a 120-second schedule with accelerated pickup and delivery. All 300 completed in 126 seconds including drain. No observed doubles, maximum load two, zero ping failures. No independent database audit. |
| Batching | Route endpoint reported two active orders, two pickups followed by two distinct drop-offs, 0.564 km total. |
| Surge | Six waiting orders and a rider about 12.3 km away produced an OFFER_CREATED event with surge=true after about 42.5 seconds. Test orders were cancelled afterwards. |
| Rate limits | Order request 61 and support request 101 returned 429. Another customer still reached validation. Invalid bodies avoided extra orders and model calls. |

## Before judging

1. Check client and service clock synchronization. This client ran roughly 5.15 seconds ahead of the Redis timestamp. Three fresh client samples received 409 against the five-second future limit in backend/src/modules/riders/location.service.ts line 11. A server-relative new sample passed and an older sample returned 409. Untimestamped pings worked. Use server-relative samples in backend/tests/v3.test.ts line 24.
2. Compare coordinates within 1e-8 degrees in backend/tests/integration.test.ts line 83. Exact equality timed out when 27.614900000000002 serialized as 27.6149 in a reproduction. The in-memory tolerance rerun passed. Bound the stream lifetime so a failed test cannot hang the runner.
3. Check the admin dashboard with private credentials and compare repository creation with the official unlock time. Evaluation accounts and test records remain on the deployment. No application changes were deployed.

## Walkthrough

READY enqueues a durable dispatch job in the order transaction. A separate worker searches nearby online riders, locks the order and reserves rider capacity under a row lock. Partial unique indexes allow one pending and one accepted offer per order. Acceptance checks database time and capacity again. Expiry releases the reservation and dispatch retries with another rider. Redis keeps the latest position per rider and a sorted last-seen index so pings avoid a PostgreSQL history insert every five seconds.
