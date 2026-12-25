# Security and payment review

## Trust boundary

Evaluation is public and temporary. Actor generation returns bearer credentials by design. Published webhook signing material and the owner-only mock payment route permit synthetic payments. Never connect this deployment to real payment rails. Production validation rejects enabled eval, wildcard CORS, shared or weak signing secrets and common placeholders. Metrics require admin only in production. Root environment dumps and token-bearing results excluded.

## Observations

- Live customer register 201, login 200, invalid credentials 401. Only id, role and token returned. Local valid and invalid logins for all four roles, expired token 401, admin summary 200. No live administrator credentials used. bcrypt cost 12, 72-byte ceiling. JWT HS256 with subject, role, audience, issuer and 24 h expiry. No immediate revocation mechanism observed. Session storage remains accessible to browser scripts.
- Live missing, malformed and invalid signatures rejected. Other customer order, support and stream, other kitchen, wrong rider location, acceptance and pickup, and four non-admin operations reads denied. Invalid identifier, offset, coordinates, quantity, time, JSON, status and key cases returned structured errors. Oversize body 413. Local foreign menu and SQL-like SKU rejected. Parameterized queries use fixed server-selected clauses. No claim of a penetration test.
- Live client total 1 produced 199 for a meal. Integer minor-unit arithmetic converts to major currency units for order.total and webhook amount. Capture raw body before JSON parsing. HMAC-SHA256 over timestamp, dot and transmitted bytes, constant-time comparison, ±300 s. Absent, invalid hex, wrong secret, modified body and out-of-window signatures rejected, negative amount rejected. Payment remained PENDING. Unpaid acceptance 409.
- Three concurrent identical payments produced one original and two duplicates. Subsequent retries acknowledged after status changes. A reused ID on another same-price order returned 409 and left it pending. A second distinct capture flagged a refund once. Late payment on cancellation and a simultaneous payment/cancel produced REQUIRED. Local signed mismatch 409 and unknown order 404 were isolated because they persist payment_review rows. Unsupported type 400 locally. Refund requests and confirmation receipts record reconciliation only. No real transfers.
- Review backend/src/modules/payments/payment.routes.ts lines 36–54. Duplicate checks compare capture, order and amount, not full body hash equality. Legitimate serialization differences can be acknowledged. Different capture IDs can represent additional money. Reconcile those separately.
- Logs use request IDs and route templates, not raw auth headers. Error messages can contain upstream detail. No general redaction proof. CSP and Caddy header replacement are configured. No live proxy spoof testing. Evaluation seeding has no per-route limiter and can grow actors and public restaurant directory. Restrict exposure after judging.

## Coverage limits

NOT RUN for prototype mutation, broad bypass attempts, direct expiry of a live 24 h token, separate malformed timestamp mutation, live admin provisioning or receipt confirmation. No tests against third-party records. See LIVE_API_TEST_RESULTS.json for status arrays and local evidence. Any unlisted case is NOT RUN.
