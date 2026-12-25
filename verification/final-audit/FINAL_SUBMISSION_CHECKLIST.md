# Tomato submission checklist

| Check | Status | Evidence or remaining action |
|---|---|---|
| Public repository | PASS | [GitHub](https://github.com/vedshreepund/Tomato) anonymous metadata |
| Created after brief unlock | BLOCKED | Compare official unlock in UTC against 2026-12-21T06:50:41Z. Must be strictly earlier than creation |
| CI, clean build and integration | PASS | [Actions](https://github.com/vedshreepund/Tomato/actions), 28 local passes |
| HTTPS and required routes | PASS | [Application](https://3-110-155-2.sslip.io/), [Swagger](https://3-110-155-2.sslip.io/docs), [specification](https://3-110-155-2.sslip.io/openapi.json), [readiness](https://3-110-155-2.sslip.io/ready) |
| Effective evaluation settings | PASS | Enabled, signing setting matched, 30/60 s |
| Running artifact | PARTIAL | Exact dist match, immutable image-to-commit attestation unavailable |
| Scope, pricing, transitions, signed payments | PASS | See targeted results and local supplementary cases |
| Nearest policy | PARTIAL | Explain pending capacity, detour and expanded radius. Decide whether stricter policy is required |
| Official-scale public run | PASS | 300 created, 296 assigned, 291 delivered by window, all delivered after drain. No hard completion deadline assumed |
| Database checks | PASS | No synthetic pending jobs. 17 pending mock refunds are intentional test side effects |
| Tracking | PARTIAL | Movement and terminal privacy pass, stale display can trail server cutoff |
| AI | PARTIAL | Real model responses and rate-limited fallback recorded |
| Demo | PARTIAL | Local four roles and public three-role checkout. Live admin BLOCKED |
| Recovery | PARTIAL | Local outages and fencing pass, backup restore NOT RUN |
| Documentation | PARTIAL | All relative file links resolved and diagrams rendered. See API-01 |
| Operational safety | PASS | No live restart, redeploy, infrastructure change, volume deletion, push or application edit |

Before judging, keep the temporary evaluation configuration intact. Use freshly created synthetic actors. Do not show bearer credentials or private dashboards. Recheck public availability near submission. Resolve EL-01 before certifying eligibility. Changes and deployment require separate authorization.
