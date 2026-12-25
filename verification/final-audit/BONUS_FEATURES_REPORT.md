# Bonus evidence and demonstration

## Batching • PARTIAL

ROUTE_BATCHING true. modules/dispatch/dispatch.service.ts lines 21–46 and modules/riders/route.algorithm.ts lines 9–45. For one capacity-two rider, accept a short order and another to the same destination. GET rider route returned four stops. A third order got zero offers at full load. Cancelling the second freed capacity, the third received an offer and the first was delivered. First ETA rose from 211 to 329 seconds with the batch. Opposing east/west drops about 10 km from pickup routed the second order to a different rider. Local route tests cover both budgets and precedence. The planner optimizes geographic distance for two with pickup before drop. It is advisory.

With riders 0 and about 1.33 km away and capacity two, leave the nearest rider's first offer pending. Make the second compatible order READY. Both AWS and local selected the farther rider. The first rider is excluded by reserved_load=0. The rule protects compatibility because pending orders are not part of the route calculation. It is a scoring risk if eligibility means any unused slot. Among eligible candidates ranking preserves distance. No unrestricted promise of nearest under locks, candidate caps or prior rejection.

## Surge • PARTIAL

003_recovery.sql zone_pressure groups by floor(coordinate × 50). pressurePolicy expands 10 to 15 km and 600 to 900 seconds detour when at least five unassigned READY orders wait with oldest at least 30 s. Create five orders in an empty zone. After 34 seconds place a rider 0.108 degrees north, about 12.01 km. OFFER_CREATED carried surge=true at 45.232 s after the fifth READY. The fifth order got that first offer. Due-time backoff can supersede simple age ordering. Cancelling all five removed the demand. No long-run fairness guarantee. Threshold deactivation timing and exact radius edge NOT RUN. The brief provides no absolute maximum radius. Distinguish base and expanded radius.

## Rate limiting • PARTIAL

modules/auth/rate-limit.ts uses atomic INCR and EXPIRE. 25 auth requests per minute per IP, 60 order creations, 100 support and 240 GPS per minute per actor in their separate buckets. Live after five placements, 55 invalid creates reached validation and two more got 429. A different customer hit ordinary validation. First customer returned to 400 after 62.5 s. Safe judging demonstration uses a disposable customer and checks remaining headers. Do not exhaust a shared IP login bucket. Support isolation passed locally. Caddy overwrites forwarded client IP and Express trusts one hop. Live header manipulation and auth burst NOT RUN. No HTTP rate errors at scale. Provider throttling is separate.

No official weighting supplied. Joint estimate 20/30 reflects three working features with incomplete fairness and policy verification. Do not add independent ten-point awards.
