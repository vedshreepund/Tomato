# Tomato • final submission audit

**25 December 2026 UTC | Independent estimate 108/130, conditional on eligibility**

The public deployment completed the required workload with zero observed duplicate assignments or capacity violations. Repository eligibility is still BLOCKED. Anonymous GitHub metadata records creation at **2026-12-21 06:50:41 UTC**. The official unlock time is missing. Creation must be strictly later. No technical test resolves that comparison.

## Submission details

- Project **Tomato** · [Public GitHub repository](https://github.com/vedshreepund/Tomato) · [Main](https://github.com/vedshreepund/Tomato/tree/main) · [Actions](https://github.com/vedshreepund/Tomato/actions)
- [Live application](https://3-110-155-2.sslip.io/) · [Swagger](https://3-110-155-2.sslip.io/docs) · [OpenAPI](https://3-110-155-2.sslip.io/openapi.json) · [Readiness](https://3-110-155-2.sslip.io/ready)
- [README](https://github.com/vedshreepund/Tomato/blob/main/README.md) · [Architecture](https://github.com/vedshreepund/Tomato/blob/main/ARCHITECTURE_WALKTHROUGH.md) · [Documentation](https://github.com/vedshreepund/Tomato/tree/main/docs)
- Main e1d1299de00e206762fb579d6572d7996721b805. Clean LF build matched the entire live dist manifest. EC2 checkout 4989ec6. Exact image source commit unverified. See [deployment evidence](DEPLOYMENT_VERIFICATION.md).

## Live benchmark

All four runs used the public HTTPS API from the Windows client. Separate synthetic geographies, signed payments, moving riders at five-second intervals, capacity two, 20 concurrent HTTP request limit to headers and one SSE subscription per 30 orders rounded up. Staggered offer polling every two seconds at scale. Active health and memory monitoring. No live failures injected. Absolute client and server clocks differed. Durations use a single clock per calculation.

| UTC start | Riders | Submission window | Attempted / created / paid / READY | Assigned / picked / delivered by window | Final assigned / delivered | Drain | Assignment P50 / P95 / P99 / max ms |
|---|---:|---:|---|---|---|---:|---|
| 06:22:49.829 | 4 | 10 s | 6 / 6 / 6 / 6 | 6 / 5 / 4 | 6 / 6 | 1.958 s | 532 / 642 / 642 / 642 |
| 06:23:06.451 | 10 | 30 s | 20 / 20 / 20 / 20 | 20 / 19 / 18 | 20 / 20 | 1.786 s | 309 / 660 / 686 / 686 |
| 06:23:43.474 | 100 | 90 s | 200 / 200 / 200 / 200 | 196 / 196 / 191 | 200 / 200 | 3.216 s | 1025 / 1997 / 2049 / 2274 |
| 06:25:22.182 | 100 | 120 s | 300 / 300 / 300 / 300 | 296 / 295 / 291 | 300 / 300 | 3.573 s | 1090 / 1957 / 2068 / 2178 |

**At 120 seconds** assignment was 98.67% and delivery 97%. Nine orders remained undelivered. Last delivery response at 123.573 seconds from scheduled start, excluding setup and teardown. If judges require all deliveries by 120 s, this run misses that stricter condition. The brief supplied describes a submission window plus drain.

| Metric | 300-order evidence |
|---|---|
| Offers created / accepted | 300 / 300, 100% eventual assignment and delivery, no cancellations |
| HTTP | 10,857 responses including probes, 100% 2xx, zero network errors and timeouts. P50/P95/P99/max 55/107/393/921 ms to headers |
| GPS | 2,473 successful updates including drain, approximately 20/s. P50/P95/P99/max 57/114/420/813 ms |
| SSE | 10/10 subscriptions reached DELIVERED. Separate four-ping movement case measured 22, 12, 1 and 12 ms from HTTP acknowledgement to event receipt |
| Duplicates, double assignments, capacity overruns, payment event-count violations | 0 / 0 / 0 / 0, maximum observed active load 2 |
| Queue | Sampled pending peak 78 including future expiry jobs, due peak 2, oldest due peak 243 ms, notifications peak 3. Zero workload jobs remaining at SQL audit |
| API process group | 23 host samples, peak sampled Docker CPU 79.15%, memory 273 MiB, zero restarts. Minimum host MemAvailable 2,837,620 KiB |
| Dependencies | Redis peak sampled 1,828,576 bytes. Peak 17 DB sessions including sampler. Redis cumulative EVAL and GEOSEARCH averages 61.33 and 61.51 microseconds, not isolated to the run |

[Load observations](LOAD_TEST_RESULTS.json) · [API results](LIVE_API_TEST_RESULTS.json) · [Invariants and methods](CONCURRENCY_AND_INVARIANTS.md)

## Technical conclusions

The nearest unreserved rider won the simple near/far probe. With a pending reservation on the nearest rider, a second compatible order went about 1.33 km farther despite nominal spare capacity. The selection policy excludes pending routes. Surge also extended a 10 km base radius to 15 km. Clarify eligibility before changing either policy. A fixed 10 km ceiling is absent from the supplied mandatory brief.

SSE transmitted real movement, assignment and delivery, including two heartbeats through Caddy. Location became ineligible after 60 seconds, but an open stream retained its prior display until about 89 seconds in the silence test. The customer saw no terminal coordinates. Real Groq responses were confirmed in seven out of twenty calls. The other thirteen returned templates amid upstream throttling. No guarantee every judge prompt will hit the model.

### Scale and bottlenecks

50,000/86,400 = 0.579 orders/s daily average. The 2.5/s run offered 4.32× that average. A quarter of daily demand in one hour would mean 3.47/s even before synchronized READY bursts. At 2.5/s and a hypothetical 20-minute delivery duration, Little's law implies about 3,000 in-flight orders. This short synthetic test used 2.7 seconds between assignment response and simulated completion actions. It cannot establish staffing capacity, full-day durability or thousands of simultaneous subscribers. Continuous 100-rider GPS equals 1.728 million updates per day. AI, retries and notification fanout add independent traffic.

Redis maintains current state rather than a ping history. GEO and sorted-set writes are logarithmic, candidate search cost grows with density and response count. Pruning and Lua execute on shared Redis capacity. The DB uses partial active-order, offer and queue indexes, but pressure aggregation, sorting due jobs by order age and large candidate joins deserve peak profiling. Long lock waits, transaction latency and six connections per process can dominate tail behavior. LISTEN/NOTIFY reduces idle polling, while short leases and retry jitter sustain recovery. Track oldest due age separately from future scheduled expirations.

Scale API replicas behind the existing buffering-disabled proxy, budget database pools and listener connections across processes, and scale workers against measured lag. SSE groups share per-order refreshes within one process, with limits of 2,000 clients per instance and 32 per order. Each replica needs shared Pub/Sub and reconciliation. Monitor noeviction memory, backoff, worker health, disk growth, provider quotas and backup recovery. Separate the database and cache failure domains when availability needs justify it. No new infrastructure was provisioned.

## Demonstration and documentation

Playwright live Chrome verified 1280 px and 390 px layouts, Swagger, demo and operations shells. Synthetic UI payment, restaurant acceptance, READY, rider acceptance, pickup and delivery ended DELIVERED. This public order was placed via API. No horizontal overflow observed. A desktop console error and favicon 404 remain. [Desktop](screenshots/home.png) · [Mobile](screenshots/mobile.png) · [Kitchen](screenshots/restaurant.png) · [Rider](screenshots/rider.png). Inputs are deliberately masked.

Local dashboard smoke passed with customer signup, cart, Leaflet, support, payment, delivery, past orders, inventory, cancellation, location and synthetic admin views. Public admin login and full UI failure matrix remain unverified. All 99 Markdown relative file targets resolved and eight Mermaid diagrams rendered locally using Mermaid 11. Singapore Lightsail is explicitly optional. Current deployment instructions identify Mumbai. Earlier benchmark claims were not reused. All tracked files were inventoried and programmatically read, with targeted manual review of critical paths. No claim of exhaustive line-by-line assurance.

## Decisions before submission

1. Resolve the official unlock time. The public repository date is verified.
2. Review [prioritized issues and regression proposals](ISSUES_AND_RECOMMENDED_FIXES.md), especially pending capacity, stale display and provider throttling. No behavior changes or redeployment authorized or made.
3. Use the [judges' walkthrough](JUDGES_WALKTHROUGH.md) and [checklist](FINAL_SUBMISSION_CHECKLIST.md). The synthetic cohort left 531 delivered and 17 cancelled orders and 17 pending mock refund records. Public synthetic restaurants remain visible. One global scheduled job and alert were outside the cohort and untouched.
4. Review [scorecard](EVALUATION_SCORECARD.md), [traceability](REQUIREMENT_TRACEABILITY.md), [security](SECURITY_AUDIT.md), [AI](AI_SUPPORT_VERIFICATION.md) and [bonus evidence](BONUS_FEATURES_REPORT.md). Untested cases are listed in the issues register. Local audit containers were stopped and volumes retained. Existing user files were preserved.

NOT READY — SUBMISSION BLOCKERS REMAIN
