# Tomato · 25 December 2026

**114/130 estimated, up from 108/130. Eligibility remains unverified.** The prior audit's category weights are retained. Bonus allocation is an estimate. No organizer scoring executable or authoritative hidden assertions were available.

| Area | Prior | Current | Maximum | Evidence and limits |
|---|---:|---:|---:|---|
| M1 API and authorization | 9 | 9 | 10 | Schema fixes and cross-role rejection verified. Positive admin session unavailable |
| M2 Orders | 14 | 14 | 15 | Concurrent replay, server pricing, state and cancellation races passed. Timeout boundaries incomplete |
| M3 GPS | 9 | 9 | 10 | Ordered samples and offline recovery passed. Near-tie precision untested |
| M4 Dispatch | 17 | 19 | 20 | Pending compatible route fixed. Crash fencing untested live |
| M5 SSE and ETA | 13 | 14 | 15 | Freshness fixed, reconnect and terminal privacy passed. Slow readers untested |
| M6 Payments | 10 | 9 | 10 | Integrity and duplicate suppression passed. Signed wrong amount and unknown order not freshly exercised |
| M7 AI | 8 | 8 | 10 | Grounded model and fallback verified. Throttling remains |
| Engineering | 8 | 9 | 10 | Timed simulation, logs and worker monitoring improved. Failure drills incomplete |
| Core | 88 | 91 | 100 | |
| Bonuses | 20 | 23 | 30 | Batching 8, surge 7, limiting 8. Fairness, control comparisons and distributed limits incomplete |
| Total | 108 | 114 | 130 | Conditional estimate |
