# Tomato — Deployment and operations runbook

[Home](../README.md) · [Testing](TESTING_AND_EVALUATION.md) · [Security](SECURITY_AND_RELIABILITY.md)

## 1. Select the deployment topology

| Configuration | Intended use | Processes/dependencies |
|---|---|---|
| compose.yaml | Local evaluation / multi-replica CI | PG + Redis, migrate, API, separate dispatch/notifier/maintenance, Nginx |
| compose.aws.yaml | Existing AWS evaluation on single VM | db, cache, api supervisor with migration + four children, Caddy |
| compose.production.yaml | Strict production-oriented template | External PG/Redis, migrate, scalable children, loopback Nginx + trusted TLS edge |

Keep environments independent: project names, ports, volumes, DB credentials, CORS, secret, mode. Do not mix Compose project definitions on same volumes or expose local demo DB. This runbook assumes the observed AWS deployment on Ubuntu 24.04, Mumbai, t3.medium (2 vCPU, ~4 GiB RAM) with 25 GiB gp3; current public hostname 3-110-155-2.sslip.io. Re-check EC2 console if IP changed. The current Git checkout includes the permanent Docker permission fix; last explicitly observed live readiness was on 25 Dec 2026 after the GPS fix. Verify actual running image/commit after any later redeploy.

## 2. Local quick start, two options

### Host Node + Docker dependencies

Windows PowerShell:

```powershell
npm.cmd ci
if (!(Test-Path .env)) {
  $secret = node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
  (Get-Content .env.example) -replace '^JWT_SECRET=.*$',"JWT_SECRET=$secret" | Set-Content -Encoding ascii .env
}
docker compose up -d --wait postgres redis
npm.cmd run build
node --env-file=.env dist/scripts/start-all
```

Uses PG and Redis loopback-only host ports. Stop Node supervisor Ctrl+C. Stop dependency containers if desired; persistent volumes survive.

### All containers

```powershell
docker compose build api
docker compose up -d --build
docker compose ps -a
curl.exe -i http://localhost:3000/ready
```

Migration must complete successfully (expected one-shot exit 0); API waits for it and Redis; Nginx publishes port 3000. For local race tests:

```powershell
docker compose up -d --build --scale api=2 --scale worker=2 --scale notifier=2
```

Nginx load balances API instances, SSE buffering disabled; worker claims and PG constraints are shared. Multiple processes have separate pool/client capacity. Do not use host supervisor with these containers on same public port.

## 3. Configuration reference

All variables validated at runtime in [env.ts](../backend/src/config/env.ts). Compose may explicitly override .env values; inspect config quietly, not full interpolated config in screenshots. Defaults below are code/example values and AWS differences where known.

| Variable | Purpose/default |
|---|---|
| NODE_ENV | development/test/evaluation/production, default development; AWS evaluation |
| ENABLE_EVAL | false code default, true in evaluation .env and AWS |
| PORT | 3000 |
| DATABASE_URL | PostgreSQL connection URL (direct sessions for LISTEN) |
| REDIS_URL | Redis connection URL |
| JWT_SECRET | min 32; random 48-byte hex recommended; strict production min 48 chars |
| PAYMENT_WEBHOOK_SECRET | min 16; mandated public test secret in evaluation only; strict prod independent random min 32 chars |
| CORS_ORIGIN | explicit allowed origin(s), comma-separated; no wildcard in production; AWS https://PUBLIC_HOST |
| TRUST_PROXY_HOPS | 0 direct, 1 behind supplied edge; do not trust arbitrary hops |
| DB_POOL_MAX | 8 default, AWS 6 per child |
| DB_STATEMENT_TIMEOUT_MS | 5000 |
| DB_LOCK_TIMEOUT_MS | 2000 |
| REDIS_TIMEOUT_MS | 1500 |
| READY_TIMEOUT_MS | 2000 |
| DISPATCH_RADIUS_KM | 10 |
| WORKER_CONCURRENCY | 8 |
| NOTIFY_CONCURRENCY | 8 |
| OFFER_TIMEOUT_SECONDS | 30 |
| RIDER_OFFLINE_SECONDS | 60 |
| JOB_FALLBACK_POLL_MS | 5000 |
| DISPATCH_ALERT_THRESHOLD | 5 |
| TRACKING_RECONCILE_MS | 30000 |
| ROUTE_BATCHING | true |
| PREP_MINUTES | 15 |
| SURGE_MIN_WAITING | 5 |
| SURGE_AGE_SECONDS | 30 |
| AI_BASE_URL | https://api.openai.com/v1 by default; set provider endpoint |
| AI_MODEL / AI_API_KEY | optional; private tool-capable model/key |
| PUBLIC_HOST | AWS compose host and CORS/TLS target, no scheme |
| DB_PASSWORD | AWS compose interpolation for PG credentials; safe hex avoids URL escaping |
| ADMIN_EMAIL / ADMIN_PASSWORD | operator bootstrap script, not public env |
| DEMO_ADMIN_PASSWORD | evaluation demo seeder; 16–72 chars, private |
| SIM_RIDERS / SIM_ORDERS / SIM_SECONDS | simulator 100/200/120 defaults; evaluation workload override 100/300/120 |
| SIM_REALISTIC | 1 for longer simulated service times/random delivery points |
| API_BASE | simulator/test origin, default http://localhost:3000 |
| RUN_INTEGRATION | 1 executes service-dependent tests |

See .env.example and .env.production.example for actual keys. Do not edit price/time/security defaults solely to improve benchmark results; benchmark intended settings and document variations.

## 4. Initial AWS EC2 setup (already completed for live deployment)

1. Select Mumbai ap-south-1. EC2 Ubuntu 24.04 x86_64, one t3.medium, appropriate storage. Create/use key pair private PEM. AWS charges depend on account credits, instance, storage, public IPv4, egress and CPU credits. Check Billing/credits/budgets; not guaranteed free. Encrypt disk on new production setup.
2. Security group: SSH 22 only current operator public IPv4/32; public HTTP 80 (certificate/redirect) and HTTPS 443 for evaluation; no 3000, 5432, 6379 directly exposed. SSH operator IP may change after laptop networking/reboot. Update rule rather than opening 22 to everyone. On Windows `curl.exe -4 https://checkip.amazonaws.com`, confirm EC2 public IP, then:
   ```powershell
   ssh -i "$HOME\Downloads\tomato-key.pem" ubuntu@3.110.155.2
   ```
   If private key bad permissions, restrict ACL to account owner; do not send PEM in chat. Verify host fingerprint.
3. Install Docker Engine and Compose plugin using official Ubuntu instructions: https://docs.docker.com/engine/install/ubuntu/. Enable Docker, optionally grant trusted user docker group (root-equivalent), re-login/newgrp, verify hello-world and versions.
4. Clone repo on VM:
   ```bash
   cd ~
   git clone https://github.com/vedshreepund/Tomato.git tomato
   cd tomato
   git status --short
   ```
5. Generate env only if absent; scope private creation in subshell so umask does not leak:
   ```bash
   (
     umask 077
     if [ ! -e .env ]; then
       cat > .env <<ENV
   DB_PASSWORD=$(openssl rand -hex 24)
   JWT_SECRET=$(openssl rand -hex 48)
   PUBLIC_HOST=3-110-155-2.sslip.io
   AI_API_KEY=
   AI_BASE_URL=https://api.groq.com/openai/v1
   AI_MODEL=openai/gpt-oss-20b
   ENV
     fi
     chmod 600 .env
   )
   umask 022
   git check-ignore .env
   ```
   Set AI key privately with nano .env; no secret printed or committed. DB_PASSWORD used to initialize the persisted PG volume; editing after DB initialization alone does not rotate existing PG user password.
6. Verify DNS points to your EC2 public IP, ports open:
   ```bash
   getent ahostsv4 3-110-155-2.sslip.io
   docker compose -f compose.aws.yaml config --quiet
   docker compose -f compose.aws.yaml pull db cache edge
   docker compose -f compose.aws.yaml build api
   docker compose -f compose.aws.yaml up -d
   docker compose -f compose.aws.yaml ps -a
   ```
   AWS Compose sets NODE_ENV=evaluation, ENABLE_EVAL=true, mandated mock webhook signing secret, ROUTE_BATCHING=true, DB_POOL_MAX=6, TRUST_PROXY_HOPS=1. Do not switch to production while requiring eval hooks. DB/cache health checks precede api; supervisor runs migrate then starts API, dispatch, notify, maintenance. Edge waits for API healthy. Caddy automatic TLS provisions via public DNS/accessible port and persists certs; Caddyfile reverse_proxy api:3000, overwrites X-Forwarded-For and flushes SSE immediately.
7. Verify:
   ```bash
   docker compose -f compose.aws.yaml exec -T db pg_isready -U tomato -d tomato
   docker compose -f compose.aws.yaml exec -T cache redis-cli ping
   docker compose -f compose.aws.yaml exec -T api node -e "fetch('http://localhost:3000/ready').then(async r=>console.log(r.status,await r.text()))"
   docker compose -f compose.aws.yaml logs --tail=100 edge
   curl -i --max-time 15 https://3-110-155-2.sslip.io/ready
   ```
   External browser/PowerShell verifies actual public reachability; /ready=200, /docs=200, http→HTTPS redirect. Docker API/default PG/Redis and Caddy admin ports are not published. Keep VM running independently of laptop.

### Seed demo accounts on AWS only when needed

Never expose an actual administrator password. Do not assume desktop seed credentials exist on EC2. Operator can pass DEMO_ADMIN_PASSWORD privately to container through stdin shell, not command-line argument or logs. Example interactive shell:

```bash
docker compose -f compose.aws.yaml exec api sh
```

Inside container:
```sh
printf 'Private demo admin password: '
stty -echo
IFS= read -r DEMO_ADMIN_PASSWORD
stty echo
printf '\n'
export DEMO_ADMIN_PASSWORD
node dist/scripts/demo.js
unset DEMO_ADMIN_PASSWORD
exit
```
Existing demo accounts must match retained credentials; script refuses conflicts rather than silently resetting. Demo addresses/menu are synthetic. Shared demo credentials are public evaluation-only. Prefer dedicated admin created with scripts/admin.ts for genuine operations; keep credentials private.

Optional separate Lightsail workflow: scripts/lightsail.mjs includes create/deploy/status/audit actions, default Singapore configuration, AWS CLI/OpenSSH prerequisites. Review source and costs; do not create Lightsail if EC2 already running. It generates private remote DB/JWT/admin values and deploys a committed revision. Use same compose architecture, not two simultaneous public deployments. This guide uses existing EC2.

## 5. Persistence and backups

| Resource | AWS named volume | Meaning |
|---|---|---|
| DB | dbdata | Orders/data/jobs/migrations |
| Redis | cachedata | AOF latest telemetry/cache and quota state |
| Caddy | certs | ACME certificate/account storage |

Volumes live on EC2 EBS and persist container recreation. They are not off-server backups and are lost by deletion/volume prune or host/storage failure. Redis configured AOF, maxmemory 160MB, noeviction: write failure if full rather than silently evict correctness-related location/rate keys. Monitor Redis used_memory and errors. DB is durable business data, do not restore blindly over live.

Before risky updates:

```bash
cd ~/tomato
mkdir -p ~/tomato-backups
chmod 700 ~/tomato-backups
(
  set -e
  umask 077
  backup="$HOME/tomato-backups/tomato-$(date +%Y%m%d-%H%M%S).dump"
  docker compose -f compose.aws.yaml exec -T db \
    pg_dump -U tomato -d tomato -Fc > "$backup.partial"
  docker compose -f compose.aws.yaml exec -T db \
    pg_restore -l < "$backup.partial" > /dev/null
  mv "$backup.partial" "$backup"
  echo "Verified readable archive: $backup"
)
umask 022
```

.backup.partial indicates incomplete/unverified. Listing archive is not full restore verification. Restore to separate staging database (never overwrite live without approved outage, compatibility check and recovery plan), verify counts and invariant audit. Store encrypted off-instance copy for real durability; don't upload database/keys to public repo. Regular retention based on business RPO/RTO; app image tags aren't DB backups and vice versa.

Check storage:

```bash
df -h /
docker system df -v
du -sh ~/tomato-backups
ls -lh ~/tomato-backups
docker image ls
```

Docker shares layers, additional tag for same image does not duplicate data; old image unique layers and dumps consume space. Keep at least current + previous known-good app image and verified DB backups. Delete exact obsolete image tag only after newer release confirmed, e.g. docker image rm tomato-rollback:OLD_COMMIT (replace placeholder). Review and remove exact old dump only after retention/off-server backup. Never use down -v, volume prune or system prune --volumes on live stack. Build cache can be cleaned intentionally if space tight after considering future rebuilds.

## 6. Safe application-only redeployment

```bash
cd ~/tomato
umask 022
git status --short
git branch --show-current
docker compose -f compose.aws.yaml ps -a
```

Stop if local tracked changes conflict. Preserve currently running image (ensure tag maps to deployed commit, not merely current Git HEAD if earlier rollout failed):
```bash
old_commit=$(git rev-parse --short HEAD)
old_image=$(docker inspect --format '{{.Image}}' tomato-evaluation-api-1)
docker image tag "$old_image" "tomato-rollback:$old_commit"
git fetch origin
git log HEAD..origin/main --oneline
git diff --stat HEAD origin/main
git pull --ff-only origin main
git log -1 --oneline
```

Review modified files; if Compose/Caddy/environment/SQL changed, plan that explicitly. For code only:
```bash
docker compose -f compose.aws.yaml config --quiet
docker compose -f compose.aws.yaml build api
docker run --rm --entrypoint node tomato-evaluation-api:latest \
  -e "console.log('UID:',process.getuid()); JSON.parse(require('fs').readFileSync('/app/dist/backend/src/openapi.json','utf8')); console.log('OpenAPI file readable and valid')"
docker compose -f compose.aws.yaml up -d --no-deps --wait --wait-timeout 180 api
docker compose -f compose.aws.yaml ps -a
docker compose -f compose.aws.yaml logs --tail=80 api
curl -i --max-time 15 https://3-110-155-2.sslip.io/ready
```

UID must be nonzero, JSON valid. Only API recreated, DB/cache/edge retain uptime and volumes. Supervisor applies migrations before children, though new schema changes always require compatibility/backup planning. Old API available during build, brief downtime/SSE disconnect at replacement; no zero-downtime claim on single replica. After smoke/regression tests, tag known-good running image:
```bash
docker image tag "$(docker inspect --format '{{.Image}}' tomato-evaluation-api-1)" "tomato-release:$(git rev-parse --short HEAD)"
```
Record deployed commit and test evidence. If rollback necessary, confirm DB schema compatible; preserve failing image for diagnosis; tag previous image as tomato-evaluation-api:latest, then:
```bash
docker compose -f compose.aws.yaml up -d --no-deps --no-build --force-recreate api
```
Do not rerun build of failed source before recovery. After migrations that are incompatible, old image may refuse checksum or schema; rollback may require planned forward fix or restore into isolated DB and explicit cutover. Restoring loses more recent writes; never do impulsively.

### Real incident: file permissions

A redeployment built successfully but container restarted with EACCES opening /app/dist/backend/src/openapi.json. PostgreSQL and Redis healthy, no OOM. Restricted backup umask 077 had remained active before git pull, likely creating unreadable assets for the runtime non-root node user. Correct affected source permissions to 644 (not .env), set umask 022, rebuild and test image readability. The committed permanent Dockerfile fix adds RUN chmod -R a+rX /app/dist after COPY and before USER node. Keep root-owned application assets readable, not world-writable; do not run application as root or chmod 777. Backup umask confined to subshell. The later healthy container and public 200 confirmed recovery; source checkout contains permanent fix. This demonstrates compile success is not runtime readiness.

## 7. Operational troubleshooting

| Symptom | First checks/action |
|---|---|
| SSH timeout | Instance running/status, current IPv4, inbound SSH restricted to current operator IP; do not open global SSH |
| Image built but service not running | docker compose up -d; build alone does not start containers |
| Cannot pull local app | Build local image first; repo name unrelated to image tag; verify Compose filename and local image |
| API restarting/unhealthy | ps -a, logs --tail=150 api, docker inspect State/Health, DB/cache checks; diagnose before restart |
| EACCES OpenAPI/assets | Non-root image smoke, Dockerfile normalization and umask, preserve secrets 600 |
| /ready 503 | PG and Redis health, credentials, timeout, pool saturation; do not fake healthy response |
| No offer | READY + paid + unassigned, fresh online rider near restaurant, capacity/reservation, worker logs/backlog, alerts, cooldown |
| Accept rejected | Offer ownership, expires_at, DB clock, current order status, location/offline check |
| GPS stale | Actual current timestamp in ms or omit; 15s future tolerance; avoid older/replayed samples |
| SSE missing events | Auth, CORS, response Content-Type, buffering disabled, pub/sub, reconcile, terminal close, client reconnect |
| AI template | Confirm key boolean/model/base URL, provider logs, live inference; approved-output validator may intentionally reject words |
| TLS failure | DNS, port 80/443 reachability, Caddy logs, cert quota; do not use insecure curl to claim success |
| Disk full | df, docker system df, backup sizes, logs, Redis/AOF, PG storage; remove safe obsolete artifacts only |
| Changed EC2 public IP | Update DNS/PUBLIC_HOST and CORS, recreate relevant containers/cert validation; consider static IP cost |

Useful read-only commands:
```bash
docker compose -f compose.aws.yaml ps -a
docker compose -f compose.aws.yaml logs --tail=100 api
docker inspect --format 'Status={{.State.Status}} Restarts={{.RestartCount}} OOMKilled={{.State.OOMKilled}}' tomato-evaluation-api-1
docker compose -f compose.aws.yaml exec -T db psql -U tomato -d tomato -c 'SELECT version,applied_at FROM schema_migrations ORDER BY version;'
docker compose -f compose.aws.yaml exec -T api node dist/scripts/audit.js
docker stats --no-stream
free -h
df -h /
```
Audit reports global DB consistency plus review items requiring attention; use correct environment, not destructive cleanup. Do not print .env; inspect only variable names or configured boolean.

## 8. Real production topology: what's provided, what's not

compose.production.yaml expects .env.production with strict config and **external PostgreSQL/Redis**. Supply secure network URLs, TLS/SSL settings as appropriate, independent keys and explicit HTTPS CORS. Trusted ingress can route to Nginx loopback port 8080 (adapt private network design); app port must not be publicly reachable. Use direct/session-affine DB for LISTEN, non-default user credentials with required migration permissions separated as appropriate.

```bash
docker compose --env-file .env.production -f compose.production.yaml up -d --build --scale api=2 --scale worker=2
```

This is a template, not evidence of deployed HA. Plan migration compatibility, multi-AZ data services/failover, health-based load balancing and graceful rolling updates, alerts, restore exercises, capacity and security tests, provider and account lifecycle before real traffic. Multiple containers on same VM do not protect against VM failure. EC2 evaluation URL can use a static IP or custom domain at extra cost; current hostname is IP-derived and changes when IP changes. Billing continues while instance runs; storage/public addresses can still incur charges; retire evaluation deliberately after submitting and exporting needed data.


## Worker health and release checks

Run migrations before starting consumers. Migration 005 adds one heartbeat row per queue kind. A successful polling loop updates its timestamp at most once every five seconds. GET /ready checks PostgreSQL and Redis. GET /ready?workers=1 additionally requires dispatch, expiry and notification activity in the past 30 seconds. The AWS container health check uses this stricter probe. Monitor the probe externally and alert on sustained queue age. Docker health status alone does not restart a stalled process.

Build from a clean LF checkout. Set SOURCE_REVISION to the output of git rev-parse HEAD before building compose.aws.yaml. Check the resulting org.opencontainers.image.revision label and image digest when recording the release. The label is operator supplied. Compare the dist manifest if provenance is uncertain. Keep existing migration bytes and stored checksums immutable. All four AWS services have bounded log rotation on recreation.

For a recovery drill, restore a custom-format pg_dump to a new isolated database with pg_restore --exit-on-error. Compare migration checksums and order counts, then run the invariant audit against the restored database. Keep real data within authorized infrastructure. Monitor evaluation actor creation and pending mock refunds, preserve evaluator hooks while judging and retire the public evaluation environment after judging with owner approval.
