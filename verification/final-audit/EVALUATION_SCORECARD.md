# Independent estimate • Tomato

This is an evidence-weighted engineering estimate, conditional on competition eligibility. The judges may apply different weights or an eligibility gate.

| Category | Maximum | Estimated earned | Status | Evidence | Deductions |
|---|---:|---:|---|---|---|
| API design and auth | 10 | 9 | PARTIAL | 4 contract and Swagger, 3 role isolation, 2 validation and login | 1 schema drift and live admin gap |
| State machine and idempotency | 15 | 14 | PARTIAL | 5 lifecycle, 4 concurrent reuse, 3 server pricing, 2 cancellation | 1 timeout and exact race coverage |
| Location store | 10 | 9 | PARTIAL | 3 atomic data, 3 skew and ordering, 3 freshness and scale | 1 boundary and near-tie uncertainty |
| Dispatch concurrency | 20 | 17 | PARTIAL | 5 atomic queue, 5 capacity and uniqueness, 4 load and latency, 3 expiry and fencing | 2 strict proximity ambiguity, 1 crash timing coverage |
| Realtime tracking and ETA | 15 | 13 | PARTIAL | 5 real SSE, 4 motion and ETA, 4 access and terminal privacy | 2 stale display interval and slow-client coverage |
| Payment webhook | 10 | 10 | PASS | 3 raw authentication, 3 replay and payment gate, 2 amount checks, 2 reconciliation | Signed mismatch and unknown order isolated locally |
| AI support | 10 | 8 | PARTIAL | 3 authorized context, 3 bounded facts, 2 live tool path | 2 provider throttling and template-only adversarial responses |
| Engineering | 10 | 8 | PARTIAL | 3 tests, 2 builds and CI, 2 deploy and recovery, 1 observability | 2 worker blind spot and restore uncertainty |
| Bonus | 30 | 20 | PARTIAL | Working batch, surge and rate-limit evidence considered together | 10 held for policy ambiguity, fairness and unknown allocation |
| TOTAL | 130 | 108 | PARTIAL | 88/100 mandatory and 20/30 bonus | Eligibility BLOCKED |

Consult REQUIREMENT_TRACEABILITY.md for route and test references, CONCURRENCY_AND_INVARIANTS.md for SQL methods and both JSON files for observations. Scores measure demonstrated behavior. A blocked eligibility gate can override the whole estimate.
