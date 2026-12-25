# Tomato — Role-specific dashboards and grounded AI support

[Home](../README.md) · [API](API_AND_INTEGRATION.md) · [Architecture](../ARCHITECTURE_WALKTHROUGH.md)

## 1. Frontend architecture

The frontend is intentionally lightweight rather than a separate SPA service. TypeScript compiles alongside backend modules; HTML/CSS/static JS served by Express. [scripts/build-assets.ts](../scripts/build-assets.ts) copies OpenAPI, migrations, HTML/CSS, self-hosted Leaflet JS/CSS/images/license and the startup supervisor to dist. No additional frontend deployment or cross-origin backend is needed when served by same host. Swagger assets are served locally from swagger-ui-dist with an external initialization script consistent with CSP.

| File | Purpose |
|---|---|
| frontend/index.html | Login/register and app shell |
| frontend/dashboard.ts | Role screens, session, order cards, menus, address picker, rider controls, ops |
| frontend/maps.ts | Leaflet map picker and live pickup/drop/rider markers |
| frontend/styles.css | Responsive styling and status presentation |
| frontend/demo.html + app.ts | Token-oriented evaluation console |
| frontend/ops.html + ops.ts | Dedicated operations tooling |
| frontend/docs-init.ts | Swagger initialization |
| backend/src/app.ts | API wiring and static file serving |

### Dashboard behavior

- Sign in sends email/password to auth API, stores session token/role in sessionStorage; new registration is customer only. 401 clears session and reloads. Use different browser profiles for each role; tabs can have distinct session storage but may initially copy it.
- API wrapper always sends bearer for signed-in sessions, optional Idempotency-Key, JSON content type for POST; uses no-store; handles error envelope and shows notice. Buttons/forms are disabled during in-flight submissions to reduce duplicate clicks. Server still enforces all idempotency/authorization independent of UI.
- Order polling refreshes every 5s while document visible; active/past filter and offset pages. Generation check ignores stale overlapping order list response; compares snapshot JSON to avoid rebuilding unchanged cards. Full order timeline fetched on opening details. Display short IDs for readability, full ID in details. Separate live stream for tracked order; abort on switching tab/group or tracking another order.
- Server determines what is legal: UI hides unavailable actions, but hiding a button is not a security boundary. APIs reject unauthorized calls even if UI manipulated.
- Use synthetic map positions and demo accounts only in evaluation; geolocation requires HTTPS or localhost and user permission.

## 2. Role walkthrough

### Customer

1. Register or log in, browse restaurants (closed ones disabled for purchase), choose menu with category/description and quantity steppers. Cart gives visible INR estimate, but server prices from menu. Use saved address or map pin, manually enter coordinates, or browser geolocation.
2. Place order using server item IDs and coordinates. Same serialized cart retains request key when attempt fails; new cart or successful checkout uses a new key.
3. Evaluation config enables Pay now for pending PLACED orders. Mock pay uses authenticated customer and stored total, not a client price. Production hides this button; provider callback independent.
4. Active order card shows status/payment/refund, full details and event timeline. Cancel before pickup. Track live starts authorized stream; pickup and delivery pins, optional rider position and ETA update. Terminal orders move to Past and live marker removed.
5. Ask support on order card: where is food, why late, payment, cancel, refund. The answer reflects real order facts.

Saved address API gives list/create/delete scoped to customer. Dashboard currently exposes saving/selecting addresses; use API for deletion. Delivery coordinate picker quantizes displayed pin to six decimal places, independent of rider GEO representation.

### Restaurant

- View own kitchen queue, lanes New/Preparing/Ready, active/past, item quantities, payment status, timestamps and event history. Accept only paid PLACED; mark ACCEPTED order READY, trigger async dispatch.
- Manage menu by SKU, editable name/price/description/category/availability. Inactive entries remain manageable but not purchasable. Price set in major units UI, converted/rounded to integer minor units before API upsert.
- Check delay reason through scoped support endpoint, cancel before pickup. Restaurant should confirm physical preparation; server records state but cannot physically inspect food.

### Rider

- Manual latitude/longitude update or Online switch uses navigator.geolocation.watchPosition; first position sent immediately, then latest cached position every five seconds. Prevent overlapping pings via busy flag; pagehide/disable clears timer/watch. Permission error stops online and shows message. Turning off does not directly set offline, freshness expiration occurs after server timeout.
- Offer list only pending and unexpired; countdown calculated with expiry timestamp; disables accept/reject at zero. Browser clock may differ, database deadline authoritative. Offer refresh every 5s unless document hidden; manual refresh available.
- Accept or reject, view route with pickup/dropoff stops and straight-line total distance. Perform pickup then delivery, capacity released by backend; delivery not inferred from map movement.
- Location polling in hidden/background tabs can be throttled by browsers. A real mobile client needs background-location capability with consent and platform lifecycle controls. No automatic real background location guarantee.

### Admin

- Provision customer, restaurant (name/address/coordinates) or rider (capacity) using protected API. No public self-created admin.
- View operations counts, pressure zones, dispatch alerts, delayed orders/reasons, payment-review count, pending refunds; confirm external refund reference only after actual reversal. Full order listing and lifecycle override where backend allows; admin actions still observe payment and assignment constraints.
- Health/readiness/metrics panel; API docs link. Operations dashboard does not replace alerting, audit, or payment provider reconciliation.

## 3. Maps and SSE UI

Leaflet maps use HTTPS OpenStreetMap tiles with contributor credit. Map click/drag/center lets customer choose drop coordinates; controls update numeric inputs and marker. Live map fits pickup/drop/rider, updates rider marker from SSE payload, pans if marker leaves visible bounds, removes marker when location hidden. Tile access requires internet, manual coordinates remain available. Tile usage policy: https://operations.osmfoundation.org/policies/tiles/. No road directions or turn-by-turn routing provider is included.

Tracking uses fetch with Authorization, not raw EventSource URL with token. TextDecoderStream handles UTF-8, maintains leftover chunk, parses complete data lines. On unexpected disconnect/error show reconnecting, wait exponential 1–30s, reset delay on events. Stop on terminal event, abort previous stream when another order selected. Server heartbeat is comment, data is current authoritative snapshot. SSE is one-way; rider updates use ordinary POST, restaurant changes use POST. A reload can fetch current snapshot, not replay complete historical telemetry.

## 4. AI support design: actions stay outside the model

Source: [ai/support.ts](../ai/support.ts), [support.routes.ts](../backend/src/modules/support/support.routes.ts).

The problem is not generic conversation. The model must not hallucinate a promised arrival, invent traffic, change a status, initiate refund or expose other customers. Tomato determines the order server-side and creates a constrained read-only tool loop.

```mermaid
sequenceDiagram
  participant U as Customer
  participant A as Support endpoint
  participant M as Model provider
  participant T as get_order_context
  participant D as PostgreSQL / Redis
  U->>A: JWT + order ID + question
  A->>D: Ownership validation
  opt Provider configured
    A->>M: Question + only allowed tool schema
    M-->>A: get_order_context(intent)
  end
  A->>T: Server-selected authorized order
  T->>D: Load current status, payment, refund, freshness, route/alert
  D-->>T: Actual state
  T-->>A: Fact context
  A->>A: Deterministic reason + approved sentences
  opt Valid provider tool call
    A->>M: Approved fact sentences as tool result
    M-->>A: Reordered sentences
  end
  A->>A: Validate exact sentence coverage or template fallback
  A-->>U: Answer + machine-readable source and reason
```

### Exact request path

1. POST /api/support/ask authenticates; rate limit uses actor ID, 100/min. Customers and admins only. Question from question/message max 1,000 chars. Customer may omit order ID to select latest owned order; admin must provide ID. Validate UUID and check order access before network provider call.
2. Local intent classifier recognizes refund/cancel/delay/payment/tracking/other. If both key and model configured, call chat completions endpoint (OpenAI-compatible). System instruction treats question as untrusted; force get_order_context with enum intent and no extra arguments. Temperature 0, a shared default 6s timeout for provider calls. Reject missing/multiple/wrong tool calls or invalid intent. Provider cannot return another order ID as authority.
3. Execute authorized local tool exactly once, even on provider failure. Read order, freshness/position only nonterminal, active retry alert; re-read if needed and check access. Compute route-aware ETA and facts. Tool errors propagate instead of fabricating success.
4. Deterministically create approved sentences: intent-specific relevant answer, current state, evidence-based reason, estimate/end-of-tracking. Dedupe identical sentences. Send only approved sentences and intent as tool result, not raw full order/item/coordinate JSON. Provider sees user question; avoid sensitive data in question.
5. If accepted tool call, second completion must copy all approved sentences verbatim, exactly once, optionally reorder. Normalize whitespace; consume approved complete sentences from start to finish, deleting matched line; reject any unknown, repeated or omitted sentence. A plausible-looking hallucination, negation, extra invented cause or fabricated location cannot pass this validator unless already present in approved facts.
6. Invalid output, provider HTTP non-OK, timeout, malformed response or missing key/model uses deterministic template. source=model only on validated wording; template otherwise. Return grounded=true for server-computed facts, tool_calls=[get_order_context, authorized order ID], and status/ETA/reason. Grounded=true does not prove provider succeeded; inspect source and logs. Do not claim LLM reasoning about real traffic.

### Delay classification (ordered)

| Reason | Evidence used |
|---|---|
| ORDER_CANCELLED | Terminal CANCELLED |
| DELIVERED | Terminal DELIVERED |
| PAYMENT_PENDING | Not PAID |
| RESTAURANT_ACCEPTANCE_PENDING | Paid PLACED |
| FOOD_PREPARATION | ACCEPTED |
| DISPATCH_RETRYING | READY, unassigned, active dispatch alert |
| RIDER_ASSIGNMENT_PENDING | READY, unassigned without alert |
| RIDER_LOCATION_STALE | Assigned rider freshness missing/stale |
| PICKUP_OVERDUE | Online assigned READY, >10min since assignment |
| AWAITING_PICKUP | Online assigned READY, not overdue |
| IN_TRANSIT | PICKED_UP with current context |
| UNKNOWN | Insufficient matching evidence |

Earlier matching reason wins. "Why is it late?" is not proof of actual lateness; classifier shows recorded phase/alert/elapsed threshold, not unverifiable causality. Ops admin list detects potentially delayed orders by configured prep and fixed pickup/transit windows, then invokes same classifier. Restaurant/admin may request per-order delay route. Payment and refund intents use actual orthogonal status; cancel intent tells user to use dashboard if cancellation legal, never performs it.

### Configure the provider

Use private environment values from your provider. Deployment was configured with Groq's OpenAI-compatible endpoint and `openai/gpt-oss-20b`; credentials stay private; model availability and free quotas depend on provider. The previous provider's HTTP 403 was an example of external dependency failure, not a reason to bypass access restrictions.

```dotenv
AI_BASE_URL=https://api.groq.com/openai/v1
AI_MODEL=openai/gpt-oss-20b
AI_API_KEY=
```

Fill key privately, recreate app container. Provider optional; no key -> template works. Key configured boolean alone is not successful inference. Verify /api/support/ask on real synthetic order, inspect source and tool_calls, and provider-failure logs; if source template, determine whether provider unavailable/invalid model wording. Do not log key or full customer questions.

### AI tests

Unit test asserts fake prompt cannot invent delivery, terminal support hides ETA, reason classification. Provider mock exercises valid tool call, rejected fabricated answer, HTTP 503, offline, timeout and exact-approved-sentence model source. This proves controlled behavior under mocked provider, not availability of external cloud provider. Run live support separately using current configured model.

## 5. Known experience limits

- No push notifications or native mobile background tracking; browser polling for offers and ordinary REST requests for actions.
- Map pins are not proof of real-world rider identity; GPS spoofing and mobile background behavior need additional product controls.
- ETA is distance estimate, not road/traffic prediction. No guaranteed arrival minute.
- AI cannot handle unrestricted general knowledge, modify orders or claim customer compensation. It answers supported facts and falls back safely.
- UI does not replace OpenAPI, authorization enforcement or concurrency tests. Production user experience requires stronger account lifecycle, accessibility review, localization, payment gateway and user privacy controls.

