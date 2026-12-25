# Deployment verification • 25 December 2026 UTC

## Identity and provenance

Anonymous GitHub API reported public, created 2026-12-21T06:50:41Z. Main, local HEAD and the successful latest Actions run agreed on e1d1299de00e206762fb579d6572d7996721b805. Its eight changes are documentation only. Latest packaging change 1498c6a79501148d5793dca0a8970f3278779c94. Latest application change and clean EC2 checkout 4989ec678ffed749368b1f60ad047fe767420b9c. Public brief unlock remains BLOCKED pending authoritative timestamp.

Verified SSH host key. Running API image sha256:c231b6907aed8a3374ad98cdbd19c467196d8de3e58fe62c9eedaccf12a5579d built 2026-12-25T05:16:15.066826789Z. All 116 dist files matched a clean main build with LF checkout, byte for byte by sorted sha256sum manifest digest 8cf128dbf4aef5ea4f31f95614bb45c49eb1d10955a19dfec41ecadb8f585c29. This verifies application output equivalence. Exact build commit, Dockerfile and runtime dependency tree provenance remain unverified. A Windows archive differed in 21 files before CRLF normalization. All four live SQL file hashes equal the stored migration checksums and EC2 files. Do not change checksums in place.

Dockerfile builds on Node 22, installs production dependencies separately, copies dist and runs chmod -R a+rX before USER node. Both images executed as UID 1000 with zero unreadable dist files. Live JSON parsed to 31 paths. No /app/.env. Explicit COPY and .dockerignore exclude root environment files. No forensic layer scan. Re-running migration on the matching isolated DB succeeded. Rollback image eb193f69838b present, compatibility untested. One readable 343206-byte backup candidate and 131 pg_restore list lines. Restore NOT RUN.

## Host and services

At 06:14 UTC, API up 57 min, other three containers up 15 h. API, PostgreSQL and Redis healthy. Caddy running. All four unless-stopped, zero restart counts and no OOM flags. Server, dispatch, notification and maintenance processes confirmed by process listing under scripts/start-all. No error/fatal/crash matches in initial 100 API log lines. API json-file rotation 10 MB × 3, no explicit limits on other services. 2.8 GiB available of 3.7 GiB, no swap, 17% root filesystem used, 20 GiB free. Load 0.25/0.14/0.10. Docker images 986.7 MB, local volumes 70.53 MB. Persistent DB, cache and Caddy data mounts. Only TCP 80 and 443 published, no DB/cache host port mappings. AWS account, region, security groups and independent external port reachability not inspected. Mumbai EC2 attribution from operator and runbook.

Postgres accepted connections. 001_initial, 002_hardening and 003_recovery applied Dec 24 at 15:36 UTC, 004_customer at 15:38. 67 validated public constraints and 43 valid indexes. Redis PONG, AOF enabled, last write OK, 160 MiB noeviction, initial used memory 1,538,072 bytes. Protect the memory ceiling or writes fail.

## Effective parsed environment

Evaluation mode and hooks enabled. Required test webhook value matched by equality check. Secret values omitted. 30 s offers, 60 s online cutoff, 10 km radius, route batching true, 15 min prep. Surge 5 waiting and oldest 30 s. Dispatch 8 plus two expiry handlers, notification 8, DB pool 6 per process, statement 5000 ms, lock 2000 ms, Redis 1500 ms, readiness 2000 ms. Fallback polling 5000 ms, alert threshold 5, reconciliation 30000 ms. One trusted proxy and CORS origin https://3-110-155-2.sslip.io. Groq https://api.groq.com/openai/v1 with openai/gpt-oss-20b and key present.

## Network and local validation

See LIVE_API_TEST_RESULTS.json for exact responses. Verified TLS peer 3.110.155.2, expiry 24 March 2027, HTTP 308 to HTTPS. Public Swagger rendered 34 operations. GET /metrics public in evaluation. Local Node 22.13.1 clean archive npm ci, typecheck, build and audit --omit=dev succeeded, zero reported vulnerabilities. Strict TypeScript with skipLibCheck. Default npm test 15 passed and 13 skipped. RUN_INTEGRATION=1 against fresh loopback Compose with PostgreSQL 16, Redis 7 and Nginx yielded 28 passed, zero failed or skipped. Temporary Compose changed host ports and image tag only. No live deployment action.
