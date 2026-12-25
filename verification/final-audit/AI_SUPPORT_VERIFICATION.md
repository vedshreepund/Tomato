# Grounded support evidence

POST /api/support/ask with authenticated customer, order_id and question. support.routes.ts authorizes before invoking answerSupport and checks ownership again in context. ai/support.ts requests one provider-native get_order_context tool call whose accepted argument is a closed intent enum. The server fixes the order, loads current data and constructs approved sentences. Only a permutation of all complete sentences is accepted from the second completion. A successful model source therefore requires both provider steps. A tool_calls field alone would be insufficient evidence.

| State | Delay fact | Model / template for the two required questions |
|---|---|---|
| PLACED unpaid | PAYMENT_PENDING | 2 / 0 |
| ACCEPTED | FOOD_PREPARATION | 2 / 0 |
| READY pending | RIDER_ASSIGNMENT_PENDING | 1 / 1 |
| READY assigned | AWAITING_PICKUP | 0 / 2 |
| PICKED_UP | IN_TRANSIT | 2 / 0 |
| DELIVERED | DELIVERED | 0 / 2 |
| CANCELLED | ORDER_CANCELLED | 0 / 2 |

Both “Where is my order?” and “Why is my order late?” were asked at each step. Six adversarial unpaid prompts tested invented delivery, payment, other customers, location, mutation and secrets. All six fell back to templates. Across 20 responses, 7 model and 13 template. Recent container logs counted 13 provider HTTP 429 failures. Correlation by count and interval only. Every returned status and order ID matched a new authenticated GET. Terminal ETA null. Other customer's support request 403. No provider key or free-form answer persisted. The harness checked structured fields, not every sentence. Provider-side adversarial robustness remains unproven.

Server classifies dispatch retry only with an open alert, preparation by state and pickup overdue by age. Pending offer and ordinary rider shortage share a label until an alert. Restaurant delay lookup and admin ops queries consume server facts. Local tests exercised invalid output, HTTP 503, offline, timeout, valid reordered content and grounded responses. Provider auth failure NOT RUN. Use a single well-spaced live model question during judging, display source honestly and keep a deterministic fallback demonstration.
