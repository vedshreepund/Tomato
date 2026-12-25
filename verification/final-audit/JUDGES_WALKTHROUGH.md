# Five-minute demonstration

Use fresh customer, restaurant and rider sessions in separate profiles with the evaluation API. Keep credentials and bearer headers off screen. Use an isolated pickup location, one rider initially beside pickup and another clearly farther away. Keep pings current. Show only your own synthetic rows. Avoid submitting real addresses.

1. **0:00–0:40** Open /docs and /ready. Show the evaluation actor contract and the menu for your restaurant. Explain the temporary signing arrangement.
2. **0:40–1:30** Place a meal with a fresh idempotency key. Repeat once, compare IDs and total. Show unpaid acceptance denied. Pay through the signed webhook using the exact order total.
3. **1:30–2:20** Subscribe with authenticated fetch to the tracking route. Accept in kitchen, mark READY, show the rider offer and accept within 30 s. Compare order events and rider route.
4. **2:20–3:20** Pick up, send two positions five seconds apart and observe ETA. Ask one support question. Show source and delay reason. Explain fallback if throttled.
5. **3:20–4:10** Deliver, confirm zero ETA and no coordinates on the last snapshot. Show the delivered order in history.
6. **4:10–5:00** Show the benchmark window and drain, database counters and the pending-reservation caveat. Avoid triggering a new large load run.

## Questions and answers

Paths use backend/src for services and workers. See REQUIREMENT_TRACEABILITY.md for test names and exact handler locations. Constraints below are from db/migrations. UI, infrastructure and provider calls have no independent SQL constraints.

1. **Double assignment.** modules/dispatch/dispatch.service.ts locks order and offer. Partial unique indexes one_pending_offer_per_order and one_accepted_offer_per_order protect separate states. The live acceptance race produced two idempotent owner replies and one assignment.
2. **Late acceptance.** acceptOffer checks the DB clock after locking and again on update. expire frees the reservation and requeues. The 30.008 s expiry test returned 409 on the old offer.
3. **GPS volume.** modules/riders/location.service.ts combines GEOADD, sorted freshness, metadata and publish in one Redis script. No per-ping SQL history. The 300 stage logged 2473 updates including drain.
4. **Capacity.** riders checks enforce nonnegative counters and active plus reserved within capacity. Reservation becomes active atomically. Live maximum two and zero counter mismatches.
5. **Why asynchronous.** modules/orders/order.service.ts changeStatus commits READY with durable jobs. Dispatch search and lock contention happen later. The jobs_ready_idx supports polling. See server assignment percentiles.
6. **Checkout retries.** createOrder locks a customer/key hash, checks normalized request hash and relies on unique(customer_id,idempotency_key). Ten concurrent calls gave one creation and nine replays.
7. **Worker crash.** workers/queue.ts renews 45 s leases at 15 s intervals. processDispatchJob rejects a superseded token. The isolated lease test committed once and rejected replay.
8. **Redis outage.** db/index.ts disables offline buffering and bounds commands. GPS and rate-limited requests can fail. Jobs retry and persistent order state survives. Local readiness went 503 then 200.
9. **Database outage.** Pool deadlines fail requests, transaction rollback protects partial writes, listeners reconnect and poll. A lost commit reply requires an idempotent retry. Local outage returned 503 then 200.
10. **Forgery.** modules/payments/payment.routes.ts validates timestamp and raw HMAC before parsing. Wrong secret and mutation returned 401. The public evaluation key cannot authenticate real money.
11. **Duplicate payment.** payment_events primary key and unique capture_id protect replay, with order locking. Three concurrent copies applied once. Another actual capture requires review or refund.
12. **Late money.** applyPayment and flagRefunds use unique refund_requests.event_id. Late signed success produced REQUIRED. A refund_receipts reference records operator confirmation only.
13. **SSE.** modules/tracking/tracking.service.ts groups by order, multiplexes Redis subscriptions, rereads authoritative state and reconciles every 30 s. Two live heartbeats and successful reconnect observed.
14. **ETA.** modules/tracking/payload.ts adds remaining preparation, legal route legs using Haversine km × 1.25 at 22 km/h, and pickup time. Seconds fell 258 to 94 to 3 and rose to 213 on moving away.
15. **Privacy.** trackingPayload clears terminal positions. Gateway ends the group and checks rider identity on send. Live terminal snapshot null, zero clients on final scrape.
16. **Grounding.** modules/support/support.routes.ts authorizes order facts. ai/support.ts accepts a bounded intent and only complete approved sentences. All 20 status checks matched.
17. **Provider loss.** One bounded provider interaction budget falls back to template using authorized facts. Mock 503, network failure and timeout passed. Live throttling exercised fallback.
18. **Batching.** modules/riders/route.algorithm.ts compares both deliveries to solo travel, preserving pickup precedence. Four stops observed. Pending reservations exclude even spare capacity.
19. **Surge.** zone_pressure counts unassigned READY orders. dispatch.service.ts expands radius and detour. Five waiting produced a surge offer at 12 km. Age is prioritized among due jobs.
20. **50,000 daily.** Use indexed active sets, pooled workers and grouped SSE. The 2.5/s experiment is short. Model peak concurrency, dwell and retry load separately. See final report.
21. **AWS.** compose.aws.yaml and infra/Caddyfile expose HTTPS over a private app, PostgreSQL and Redis. scripts/start-all supervises processes. Running dist matched main. See deployment checks.
22. **Safe updates.** Follow docs/DEPLOYMENT_RUNBOOK.md. Verify backup, old image, checksum compatibility and additive migrations. Recreate only the API after approval, then verify readiness, a synthetic order and audit. Preserve volumes and test rollback compatibility first. Local migration repeat succeeded.
23. **Limits.** Single host, external model quotas, approximate routes, delayed stale UI, cross-store freshness gaps, partial saturation evidence and no restore drill. See issues and dashboard evidence.
