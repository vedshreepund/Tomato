# Tomato post-fix evaluation · 25 December 2026 UTC

**HOLD for eligibility and evaluator confirmation.** The deployed application completed the technical workload. [Estimated scorecard](EVALUATION_SCORECARD.md) gives 114/130. The [prior audit](../final-audit/ISSUES_AND_RECOMMENDED_FIXES.md) supplied the comparison and test cases only.

[Application](https://3-110-155-2.sslip.io/) · [GitHub](https://github.com/vedshreepund/Tomato) · [Swagger](https://3-110-155-2.sslip.io/docs) · [OpenAPI](https://3-110-155-2.sslip.io/openapi.json) · [Readiness](https://3-110-155-2.sslip.io/ready) · [Workers](https://3-110-155-2.sslip.io/ready?workers=1) · [Metrics](https://3-110-155-2.sslip.io/metrics)

## Deployment and prior findings

- EL-01 remains open. Anonymous GitHub API showed public visibility and creation at 2026-12-21 06:50:41 UTC. The prior audit requires creation strictly after unlock. No official unlock timestamp was available. GitHub main, successful Actions SHA, local HEAD and clean tracked EC2 checkout agreed on [b1db715](https://github.com/vedshreepund/Tomato/commit/b1db715f1c16ae9f73055b6e012fefd30fc0fe52). All 122 runtime dist files matched local outputs allowing CRLF normalization. Raw directory digests differed. This comparison does not establish signed build provenance.
- OP-01 improved. Plain readiness checks PostgreSQL and Redis. Worker readiness additionally requires all three polls within 30 seconds. Final SQL ages were 4.16 s for dispatch and expiry and 1.40 s for notifications. Readiness stayed available under load. No live outage was induced to force 503.
- OP-02 improved. All five migration blobs and repository attributes use LF. Local 004_customer.sql still has mixed working-copy endings. A fresh Windows checkout and rebuild were not exercised.
- OP-03 improved. Running API user node, zero restarts, OOM false, json-file rotation at 10 MB with three files. Backup catalog contained 17 table-data entries. Restore untested.
- UI-01 partial. Chrome completed customer payment, restaurant acceptance and rider delivery. Desktop and mobile home showed no overflow or errors. Swagger rendered 34 operations with one console error. Direct favicon request still gave 404. See [browser](browser.mjs.json) and [public checks](public.json).
- EV-01 persists by design. Evaluation is on and actor creation is public. Keep this isolated from real business data. SC-01 remains open for sustained peak load and recovery. The README topology and documented accelerated simulation agree with observed behavior. Documentation review was targeted.

## Fresh HTTPS contracts

All six public links returned 200 on the final check. HTTP redirected with 308, TLS validated and live OpenAPI matched parsed repository JSON. API-01 improved. Actor counts above 500 and capacity 21 returned 400, ISO GPS time returned 400, omitted quantity defaulted to one and missing item reference returned 400. See [final probes](final.json), [answers and defaults](contracts.mjs.json), [timed cases](timed.mjs.json) and [races](edge.mjs.json). Exact hidden judge compatibility cannot be certified from public routes alone.

- M1 and M2. Registration 201, login 200, invalid credentials and missing or invalid tokens 401. Foreign order, stream, AI, GPS and operations access denied. Ten concurrent creates yielded one 201, nine 200s and one ID. Client total 1 became 199. Changed payload 409, separate customer distinct. Unpaid acceptance 409. Skips, reversal and restart rejected. Cancellation and acceptance race ended cancelled.
- M3 and M4. Old, duplicate and far-future GPS rejected. Silent riders received zero offers after cutoff and recovered on ping. [Replacement](replacement.mjs.json) occurred after 99.384 s before pickup, old acceptance 409 and replacement delivered. A separate offer expired after 30 s, late acceptance 409, second rider accepted twice idempotently. DS-01 fixed in the reported case. Two compatible pending orders went to the nearest capacity-two rider. An incompatible route went farther. [Batching](track.mjs.json) yielded four stops, blocked a third offer and released capacity on cancellation.
- M5 and RT-01. [Silent rider stream](offline.mjs.json) cleared coordinates about 60.1 s after initial client receipt versus about 89 s previously. Server and client clocks differed, so this is elapsed client time. Post-pickup ownership persisted, stale delay appeared, resumed GPS restored location and delivery cleared it. Movement ETA sequences were 258, 94, 3 and 213 seconds. Terminal stream closed with ETA zero. Reconnect and concurrent streams exercised.
- M6. Missing, forged, tampered and stale signatures rejected. Three concurrent valid submissions applied once. Exact retries acknowledged 200 duplicate=true. A reused event on another order returned 409. Extra and late payments required refunds. Confirm replay status if judges demand non-2xx. Signed unknown and mismatched payments would create persistent review records and were omitted.
- M7 and AI-01. Seven states with both required prompts plus six adversarial prompts yielded 7 model and 13 template results, the same fallback count as before. All 20 matched order ID and status and reported grounded. Delivered and cancelled ETA were null. Three additional answer samples showed two model replies describing pending payment and a safe template for invented delivery, all with get_order_context. Runtime totals reached 9 model, 14 template, 2 throttled and 11 cooldown. Evidence comes from application output, counters and source, without independent provider account logs. The burst recorded structured facts, not every answer verbatim.
- [Other bonuses](bonus.mjs.json). Five waiting orders produced a surge-marked offer at about 42 s for a rider roughly 12 km away. Of 57 invalid submissions, 55 reached validation and two returned 429. Another customer and the original customer after reset reached validation.

## QA-01 and independent database checks

[Smoke](smoke.json) ran first with five riders and ten orders over 12 s. Seven delivered by cutoff, all ten after 2.039 s drain. [Scale](scale.json) used the repository simulator, 100 moving capacity-two riders, 300 orders over 120 s, accelerated pickup and delivery, separate latitude 24.2183. Synthetic fixtures remain. No application changes, service restarts or redeployment.

| Metric | Prior custom run | Current simulator |
|---|---:|---:|
| Delivered by cutoff | 291 | 287 |
| Delivered after drain | 300 | 300 |
| Drain seconds | 3.573 | 4.052 |
| SQL ready to assignment p50 ms | 1090 | 942 |
| p95 ms | 1957 | 2105 |
| p99 ms | 2068 | 2542 |
| Maximum ms | 2178 | 4097 |

At cutoff 300 created, 299 paid, 297 ready, 296 assigned and 293 picked up. All completed by 124.052 s, process finished at 124.339 s. Zero errors, 2,500 GPS updates, zero ping failures, ten of ten tracked. Tail latency worsened in this sample. Different harnesses and a single run limit attribution. Only 11 riders received assignments around the clustered destination. This workload does not demonstrate even distribution.

[Independent read-only SQL](invariants.sql) selected the 300 orders by time and destination. All 300 had delivery timestamps and exactly one applied payment. SQL percentiles agreed to rounding. Reconstructed reservation-to-delivery intervals peaked at two with zero overloads. No inverted lifecycle timestamps. Global duplicate accepted orders, applied payments, refund requests and refund receipts were zero. The final built-in audit over 1,210 orders returned zero for all violation, stranded, review and missing-refund counters. These checks cover recorded database effects, not external bank settlement.

## Limits

No designated synthetic admin, official private evaluator or unlock record was available. No destructive recovery tests, forced worker outage, backup restore, live auth flood, long soak, forced slow SSE clients, every disconnect interleaving, browser permission/session matrix or staging-only lease manipulation. Those remain unverified. Existing data was preserved.
