# TorobPay Payment Gateway Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add TorobPay installment payment as a second online checkout option beside Zarinpal, with eligible-only display, server-side verify/settle, resilient callbacks, and Torob API installment metadata.

**Architecture:** A new dependency-free CommonJS client in `panel/torobpay.cjs` owns OAuth token caching, HTTP timeouts and TorobPay API calls. `panel/server.cjs` gains gateway selection on the existing `/api/payment/request`, a new eligibility endpoint and a form-urlencoded POST callback, plus lazy status reconciliation. The React checkout adds the option when eligible and a pending-result state; Zarinpal remains the default and unchanged in behavior.

**Tech Stack:** Node 22 + Express 4 (CommonJS, panel), built-in `fetch`/`node:test`, React + Vite + TypeScript (frontend), existing FTP GitHub Actions deploy.

**Spec:** `docs/superpowers/specs/2026-12-26-torobpay-payment-gateway-design.md`

## Global Constraints

- No new npm dependencies in panel or root.
- Exact server env names: `TOROBPAY_CLIENT_ID`, `TOROBPAY_CLIENT_SECRET`, `TOROBPAY_USERNAME`, `TOROBPAY_PASSWORD`; optional `TOROBPAY_BASE_URL` (default `https://cpg.torobpay.com`) and `TOROBPAY_ENABLED` (off only when exactly `"false"`). Never log, return, commit or print values or `access_token`/`paymentToken`.
- Amounts sent to TorobPay are integer Rial = Toman × 10. Eligibility Rial bounds: `200000` to `1000000000` inclusive.
- Zarinpal is the default gateway and its request/callback behavior must not change. Any invalid/missing/ill-timed TorobPay state must leave Zarinpal usable.
- TorobPay option is shown only on `eligible === true`; errors/timeouts/`false`/not-configured hide it (fail-closed).
- `POST /api/payment/torobpay/callback` must accept `application/x-www-form-urlencoded` without auth/CORS/JSON middleware, never trust callback `state`/`amount`, and never put `authority`/`paymentToken` in any redirect URL.
- All `orders.json` mutations go through `updateOrders`; `updateOrders` serializes and file-locks, but never hold it across a network call.
- Persian RTL copy in UI; tests use a local mock server via `TOROBPAY_BASE_URL` and never call real TorobPay.

## Review Focus

- **Verify timeout/5xx or ambiguous `1053`:** must never mark an order failed; check `status`; if still unknown leave `pending`, set `verify_error`, redirect `payment=pending`, and recover later via lazy reconciliation.
- **Duplicate/concurrent callbacks:** one verify/settle/notify only; a concurrent second callback waits for the first claim's result and redirects consistently.
- **Token leakage:** no `authority`/`paymentToken` in success/pending/fail redirect URLs, public tracking output, logs, or public API responses. Only server-side orders/admin/auth-protected data may hold it.
- **Hostile/malformed callbacks:** missing fields, unknown `transactionId`, wrong-content-type/form body, or mismatched `amount` must not call verify or change an order; absent matching order redirects to fail.
- **Zarinpal regression:** request with no `gateway` still takes the Zarinpal branch and its missing-config error is unchanged; TorobPay eligibility failure never removes Zarinpal from checkout.
- **OAuth edge:** cached token expiry and a 401/`1000` response refresh the token once; concurrent calls share one token fetch.

## File Structure

- Create `panel/torobpay.cjs` — TorobPay HTTP client only (OAuth cache, eligibility, create payment, verify, settle, status, error normalization).
- Create `panel/test/torobpay.test.cjs` — module tests plus panel HTTP integration tests against a local mock TorobPay server.
- Modify `panel/server.cjs` — env/config helpers, rate limit, eligibility route, shared checkout-order builder, gateway branch in `/api/payment/request`, callback route, paid/failed/settle/reconcile helpers, tracking/admin reconciliation hooks, Torob `installment_providers`.
- Modify `panel/test/torob.test.cjs` — installment provider assertions for configured vs unconfigured server.
- Create `src/lib/torobpay.ts` — frontend eligibility client.
- Modify `src/lib/zarinpal.ts` — optional `gateway` request field and response passthrough.
- Modify `src/pages/Checkout.tsx` — eligibility-driven method picker, gateway-aware submit, `payment=pending` return view.
- Modify `.github/workflows/deploy-panel.yml`, `.env.example`, `deploy/README.md` — ship module and document env names only.

---

### Task 1: TorobPay HTTP client module

**Files:**
- Create: `panel/torobpay.cjs`
- Test: `panel/test/torobpay.test.cjs`

**Interfaces:**
- Consumes: nothing from earlier tasks; built-in `fetch`, `AbortSignal.timeout`.
- Produces: `createTorobPayClient({ baseUrl, credentials: { clientId, clientSecret, username, password }, fetchImpl, now, timeoutMs })` returning:
  - `eligible(amountRial)` → `{ ok, eligible, title, description, error? }`
  - `createPayment(payload)` → `{ ok, paymentToken?, paymentPageUrl?, error? }`
  - `verify(paymentToken)` → `{ ok, transactionId?, error? }`
  - `settle(paymentToken)` → `{ ok, transactionId?, error? }`
  - `status(paymentToken, { timeoutMs? }?)` → `{ ok, status?, amount?, transactionId?, error? }`; `status` ∈ `PENDING|VERIFY|SETTLE|REVERT`.
  - `error` shape: `{ code: number|string, message: string, transient: boolean }`.

- [ ] **Step 1: Write failing module tests**

Start a local mock HTTP server on an ephemeral port (`server.listen(0, '127.0.0.1')`) in `panel/test/torobpay.test.cjs`; record method, path/query, headers and JSON body. Token endpoint route: `POST /api/online/v1/oauth/token`, assert `authorization === 'Basic ' + Buffer.from('cid:csecret').toString('base64')` and body `{username:'tuser',password:'tpass'}`, return `{access_token: jwtWithExp(3600)}`. Assert these tests by name/assertions:
- `eligible maps response and caches token`: `GET /api/online/offer/v1/eligible?amount=120000` with `Bearer <token>`; result `{ok:true, eligible:true, title:'خرید قسطی', description:'توضیح'}` from `response.title_message`/`response.description`; a second eligible call keeps token-call count at 1.
- `refreshes expired cached token`: mutable injected `now`; first token has `exp` 3600s ahead; after advancing `now` past `exp - 60s`, next call fetches token #2 and uses it; expired token is not reused.
- `concurrent calls share one token fetch`: fire 3 `eligible` calls together; token endpoint count is 1.
- `refreshes token once on 401 code 1000`: first API call answers HTTP 401 `{successful:false,error:{code:1000,message:'Merchant is not authenticated'}}`; next token fetch returns a different token; retried call succeeds; token calls = 2.
- `createPayment verify settle and status use documented endpoints/fields`: mock `/api/online/payment/v1/token`, `/verify`, `/settle`, `/status`; assert POST JSON bodies `{paymentToken}` and status query `?paymentToken=tok`; map `paymentToken`/`paymentPageUrl` and `response.transactionId`; status maps `{status:'VERIFY',amount:120000,transactionId:'txn-1'}`.
- `normalizes transient and definitive failures`: mock 503 for one route and HTTP 400 `{successful:false,error:{code:1003,message:'invalid input'}}` for another; assert first `ok:false`, `error.transient === true`; second `error.code === 1003`, `error.transient === false`; no returned object contains the access token or credentials.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test panel/test/torobpay.test.cjs`
Expected: FAIL with `Cannot find module '../torobpay.cjs'`.

- [ ] **Step 3: Implement `panel/torobpay.cjs`**

- `request(path, { method, body, timeoutMs, retryAuth = true })` builds URL from trimmed `baseUrl`, sends JSON/`Accept`, and uses `AbortSignal.timeout(timeoutMs ?? clientTimeoutMs)`.
- `getAccessToken(force)` caches token in memory until decoded JWT `exp * 1000 - 60000` (fallback `now() + 50*60*1000`), with one in-flight Promise. OAuth call uses Basic `base64(clientId:clientSecret)` and JSON `{username,password}`; parse `access_token`; failure → `transient` true for network/5xx, false for 401/403/404 with error envelope; never include token in error message.
- Any `/api/online/...` call receiving HTTP 401 or error code `1000` invalidates token once, fetches a fresh token and retries once.
- Parse JSON error envelope `{successful:false,error:{code,message,...}}`; success requires HTTP 2xx and `successful === true` (OAuth endpoint only needs `access_token`). Network errors, aborts, invalid JSON, HTTP 429/5xx → `transient:true`; other HTTP 4xx or `successful:false` → `transient:false`.
- Use exact paths: `/api/online/offer/v1/eligible?amount=...`; `/api/online/payment/v1/token`; `/api/online/payment/v1/verify`; `/api/online/payment/v1/settle`; `/api/online/payment/v1/status?paymentToken=...`.

- [ ] **Step 4: Run tests to verify pass and syntax**

Run: `node --test panel/test/torobpay.test.cjs`; then `node --check panel/torobpay.cjs`.
Expected: all Task 1 tests PASS; syntax check exits 0.

- [ ] **Step 5: Commit**

```bash
git add panel/torobpay.cjs panel/test/torobpay.test.cjs
git commit -m "feat(torobpay): add server HTTP client for TorobPay API"
```

---

### Task 2: TorobPay configuration and eligibility endpoint

**Files:**
- Modify: `panel/server.cjs` (config constants near top; rate limits near `paymentRateLimit`; new route near `/api/payment/request`)
- Test: `panel/test/torobpay.test.cjs` (append integration setup/tests)

**Interfaces:**
- Consumes: `createTorobPayClient` from `./torobpay.cjs`; existing `startServer` helper; existing `rateLimit({name, windowMs, max, message})`.
- Produces:
  - `isTorobPayConfigured()` → boolean: env enabled (not exactly `"false"`) and all four credential strings non-empty.
  - `getTorobPayClient()` → cached client instance or `null`; reads `TOROBPAY_BASE_URL` and the four env vars.
  - `GET /api/payment/torobpay/eligible?amount=<Toman>` → `200 {ok:true, eligible:boolean, title?:string, description?:string}`.

- [ ] **Step 1: Add failing integration tests**

Start a mock TorobPay server and a panel server with dummy `TOROBPAY_CLIENT_ID='cid'`, `TOROBPAY_CLIENT_SECRET='csecret'`, `TOROBPAY_USERNAME='tuser'`, `TOROBPAY_PASSWORD='tpass'`, `TOROBPAY_BASE_URL` pointing at mock, `API_PUBLIC_URL:'https://api.example.test'`, `FRONTEND_BASE_URL:'https://shop.example.test'`. Add tests:
- `eligible converts Toman to Rial and returns display copy`: `GET /api/payment/torobpay/eligible?amount=120000` → HTTP 200, body `{ok:true, eligible:true, title:'خرید قسطی با ترب‌پی', description:'در ۴ قسط'}`; mock eligibility request had query `amount=1200000` and Bearer token.
- `eligible fails closed for bad/out-of-range amounts and upstream errors`: cases `amount=10000` (min is 20000 Toman), `amount=100000001` (max 100000000 Toman), `amount=abc`, missing amount → HTTP 200 `{ok:true, eligible:false}` and mock call count does not increase; when mock returns `{successful:true,response:{eligible:false,...}}` → `eligible:false`; when mock returns HTTP 500 → HTTP 200 `{ok:true,eligible:false}`.
- `unconfigured server reports not eligible without calling upstream`: a server started with `TOROBPAY_CLIENT_ID:''`, `TOROBPAY_CLIENT_SECRET:''`, `TOROBPAY_USERNAME:''`, `TOROBPAY_PASSWORD:''` (explicit empty env overrides local `.env`) returns `{ok:true,eligible:false}` without calling mock.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test panel/test/torobpay.test.cjs`
Expected: new eligibility tests FAIL (404 on `/api/payment/torobpay/eligible`).

- [ ] **Step 3: Implement config, client singleton, rate limit and route**

- Add constants after Zarinpal config:
  `TOROBPAY_CLIENT_ID`, `TOROBPAY_CLIENT_SECRET`, `TOROBPAY_USERNAME`, `TOROBPAY_PASSWORD`, `TOROBPAY_ENABLED = process.env.TOROBPAY_ENABLED !== 'false'`, `TOROBPAY_BASE_URL = (process.env.TOROBPAY_BASE_URL || 'https://cpg.torobpay.com').replace(/\/+$/, '')`; require `./torobpay.cjs` at top.
- Implement `isTorobPayConfigured()` and lazy singleton `getTorobPayClient()` using `createTorobPayClient({ baseUrl, credentials })`; return `null` if not configured. Keep declarations function-hoisted or place before first use.
- Add `torobpayEligibleRateLimit = rateLimit({ name:'torobpay-eligible', windowMs:60*1000, max:60 })` beside `paymentRateLimit`.
- Route remains public via existing `/api/payment/` prefix. Parse `amount` with `Number(req.query.amount)`; require finite positive; compute `const rial = Math.round(amount) * 10`; require `Number.isInteger(rial) && rial >= 200000 && rial <= 1000000000`; otherwise return `{ok:true, eligible:false}`.
- If `!getTorobPayClient()` return `{ok:true,eligible:false}`. Call `client.eligible(rial)`; on `ok && eligible` return 200 `{ok:true, eligible:true, title: result.title, description: result.description}`; otherwise log only upstream code/message and return `{ok:true,eligible:false}`. Catch all errors and return `{ok:true,eligible:false}`.

- [ ] **Step 4: Run tests and syntax check**

Run: `node --test panel/test/torobpay.test.cjs`; `node --check panel/server.cjs`.
Expected: all Task 1–2 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add panel/server.cjs panel/test/torobpay.test.cjs
git commit -m "feat(torobpay): add eligibility endpoint and server configuration"
```

---

### Task 3: Shared checkout order builder and TorobPay payment request

**Files:**
- Modify: `panel/server.cjs` (`/api/payment/request` around lines 1988–2207; extract shared helper)
- Test: `panel/test/torobpay.test.cjs`

**Interfaces:**
- Consumes: `isTorobPayConfigured()`, `getTorobPayClient()`, existing `calculateOrderTotal`, `shippingInfo`, `updateOrders`, `generateTrackingCode`, `apiPublicBase`, `DATA_FILES.products`.
- Produces:
  - `async function buildCheckoutOrder(req, { gateway, callbackUrl })` → `{ ok:false, status, body }` for validation/shipping response or `{ ok:true, order, priced, shipping, payable }`; inserts the order with `tracking_code`, `payment_gateway`, `callback_url` and (for torobpay) `gateway_transaction_id = tracking_code` plus nullable TorobPay tracking fields.
  - `POST /api/payment/request` accepts optional `gateway`: `"zarinpal"` (default when absent/empty) or `"torobpay"`; invalid → HTTP 400 `{ok:false,error}`.
  - TorobPay success response: `{ok:true, gateway:'torobpay', authority: paymentToken, url: paymentPageUrl, orderId, trackingCode, amount, itemsTotal, shippingCost, message}`; Zarinpal response keeps existing fields plus `gateway:'zarinpal'`.

- [ ] **Step 1: Add failing integration tests**

Mock `/api/online/payment/v1/token` returns `{successful:true,response:{paymentToken:'pay-tok-1',paymentPageUrl:'https://cpg.example/pay/pay-tok-1'}}`. Read `srv.dataDir/orders.json` for persisted orders. Use a valid body with a real catalog product (e.g. id `'2'`, `weight:null`, `quantity:1`), valid customer fields and `shipping_method:'post'`. Add tests:
- `torobpay request creates order and sends correct Rial cart payload`: POST `/api/payment/request` with `gateway:'torobpay'`; assert HTTP 200, `ok:true`, `authority:'pay-tok-1'`, `url:'https://cpg.example/pay/pay-tok-1'`, `gateway:'torobpay'`. Captured upstream body asserts:
  - `amount === order.amount * 10`; `paymentMethodTypeDto === 'ONLINE_CREDIT'`; `returnURL === 'https://api.example.test/api/payment/torobpay/callback'`; `transactionId === order.tracking_code`; `gateway_transaction_id === order.tracking_code` stored.
  - `customer_full_name`, `address`, `postalCode`, `city`, `province`, `registration_phone_number` equal order customer values.
  - `cartList.length === 1`; cart `cartId === order.id`, `totalAmount === order.amount * 10`, `shippingAmount === order.shipping.cost * 10`, `taxAmount === 0`, `isTaxIncluded === false`, `isShipmentIncluded === true`; cart item has `id:'2'`, `count:1`, `name` matching product, `category` matching catalog product category, `amount === order.items[0].unit_price * order.items[0].quantity * 10`.
  - Persisted order: `payment_gateway:'torobpay'`, `status:'pending'`, `authority:'pay-tok-1'`, `ref_id:null`.
- `torobpay create failure marks order failed and returns ok false`: mock token endpoint returns HTTP 400 `{successful:false,error:{code:1003,message:'invalid input'}}`; response HTTP 200 `{ok:false,gateway:'torobpay',message:...}`; persisted order `status:'failed'` with non-empty `fail_message`.
- `invalid gateway returns 400 without creating an order`: `gateway:'card'` → 400 and no new order.
- `default gateway stays zarinpal and misses config as before`: server with no `ZARINPAL_MERCHANT_ID`, body without `gateway` or with `gateway:'zarinpal'` → HTTP 500 error includes `ZARINPAL_MERCHANT_ID`, no order created.
- Task 3 `unconfigured torobpay request returns 503`: unconfigured server with explicit empty `TOROBPAY_*` env and valid body + `gateway:'torobpay'` → HTTP 503 `{ok:false,error}`.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test panel/test/torobpay.test.cjs`
Expected: TorobPay request tests FAIL (gateway ignored/validation/Zarinpal error path).

- [ ] **Step 3: Refactor and implement gateway branch**

- Extract the current `/api/payment/request` validation and order construction (lines ~1997–2126) into `buildCheckoutOrder(req, { gateway, callbackUrl })`:
  - Keep field validation, `calculateOrderTotal`, `shippingInfo`, client amount mismatch warning, UUID/`now`, order fields, tracking code generation and `updateOrders` insertion behavior identical.
  - Set `payment_gateway: gateway`, `callback_url: callbackUrl`, existing `authority:null`, `ref_id:null`, `paid_at:null`.
  - For `gateway === 'torobpay'`, after `order.tracking_code = generateTrackingCode(orders)` set `order.gateway_transaction_id = order.tracking_code`, and initialize nullable `settlement_status`, `settled_at`, `settle_error`, `verify_started_at`, `verify_error`, `last_reconciled_at`.
  - Return validation/shipping error bodies directly as `{ok:false,status,body}` instead of sending inside helper; pricing errors may still throw to route catch.
- In route: parse gateway (`undefined`/empty → `'zarinpal'`; only exact `'zarinpal'`/`'torobpay'` accepted). Config checks after gateway validation: Zarinpal keeps existing 500 message; TorobPay unconfigured → 503 `{ok:false,error:'درگاه ترب‌پی پیکربندی نشده است'}`.
- Zarinpal branch calls helper with callback `${apiPublicBase(req)}/api/payment/verify` and retains existing request/response code, adding `gateway:'zarinpal'`.
- TorobPay branch calls helper with callback `${apiPublicBase(req)}/api/payment/torobpay/callback`; build payload using catalog category lookup from `readJson(DATA_FILES.products)` (fallback category `'other'`) and call `getTorobPayClient().createPayment(payload)`. On failure mark order failed with `fail_message` and return HTTP 200 `{ok:false,gateway:'torobpay',message}`; on success update `authority` and `updated_at` via `updateOrders`, then return the success response above (same totals fields as Zarinpal).

- [ ] **Step 4: Run tests**

Run: `node --test panel/test/torobpay.test.cjs`; `node --check panel/server.cjs`.
Expected: all Task 1–3 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add panel/server.cjs panel/test/torobpay.test.cjs
git commit -m "feat(torobpay): create TorobPay payments with shared order builder"
```

---

### Task 4: Callback, verify/settle, idempotency and lazy reconciliation

**Files:**
- Modify: `panel/server.cjs` (add callback near `/api/payment/verify`; make `/api/orders/track` and `/api/orders` async with hooks)
- Test: `panel/test/torobpay.test.cjs`

**Interfaces:**
- Consumes: `getTorobPayClient()`, `apiPublicBase`, `frontendBase`, `updateOrders`, `readJsonOrders`, `notifyPaidOrder`, built order fields from Task 3.
- Produces:
  - `POST /api/payment/torobpay/callback` (route middleware `express.urlencoded({ extended: false })`) → always `302` redirect.
  - `async function markTorobPayOrderPaid(orderId, { refId })` → `{ order, transitioned } | null`; non-blocking `notifyPaidOrder` only when `transitioned`.
  - `async function markTorobPayOrderFailed(orderId, { message, verifyCode } = {})` → order or null; never downgrades `paid`.
  - `async function settleTorobPayOrder(orderId)` → updates `settlement_status`/`settled_at`/`settle_error`, never changes `paid` back.
  - `async function reconcileTorobPayOrder(orderId, { force = false } = {})` → latest order or null; calls `status`, applies state, throttled 60s by `last_reconciled_at`.

- [ ] **Step 1: Add failing callback tests**

Use a configurable mock with counters and deferred response support; start server with `ORDER_WEBHOOK_URL` pointing to a mock webhook server that counts requests. Create fresh pending orders through real `/api/payment/request` calls. Tests:
- `OK callback verifies settles marks paid and redirects without token`: callback `POST` with header `Content-Type: application/x-www-form-urlencoded` and body `transactionId=<tracking_code>&state=OK&amount=<rial>`; mock verify returns `{successful:true,response:{transactionId:'torob-ref-1'}}`, settle success. Assert 302 Location starts `https://shop.example.test/checkout/?payment=success`, has `code=<tracking_code>` and `ref=torob-ref-1`, and does not contain `pay-tok-`; order `status:'paid'`, `ref_id:'torob-ref-1'`, `settlement_status:'settled'`; poll webhook count up to 2s until 1; verify count 1; settle count 1.
- `duplicate OK callback is idempotent`: repeat same callback; verify count still 1, webhook count still 1, still 302 success with same code/ref.
- `FAILED callback marks order failed without verify`: `state=FAILED`; verify count 0; 302 `/checkout/?payment=fail&code=...`; order `status:'failed'`; no token in URL.
- `unknown transactionId redirects fail without upstream calls`: random 8-digit id → 302 fail; verify count 0.
- `malformed callbacks redirect fail without upstream calls`: JSON body (`Content-Type: application/json`), URL-encoded body missing `transactionId`, and missing/empty `state` each → 302 to `/checkout/?payment=fail`; verify count stays 0 and no order changes.
- `definitive verify rejection marks failed`: mock verify HTTP 400 code `1005`; status returns 400 same; callback 302 fail; order status failed; verify count 1.
- `verify 1053 with upstream status SETTLE marks paid`: mock verify error code `1053`; mock status returns `{successful:true,response:{status:'SETTLE',amount:...,transactionId:'torob-ref-2'}}`; callback 302 success; order paid, `ref_id:'torob-ref-2'`, verify count 1, settle count 0.
- `ambiguous verify leaves pending and lazy track reconciles to paid`: mock verify HTTP 503; mock status HTTP 503; callback 302 Location has `payment=pending` and `code=`, no token; order still pending with `verify_error`. Then switch mock status to `SETTLE` and GET `/api/orders/track?code=<tracking_code>&mobile=<mobile>`; assert response order `status:'paid'`, persisted order paid, webhook count 1, callback/verify calls unchanged by track; a second immediate track does not call status again (60s throttle).
- `settle failure keeps order paid with failed settlement`: verify success, settle always HTTP 500; callback 302 success; order `status:'paid'`, `settlement_status:'failed'`, `settle_error` non-empty; settle attempts ≥1.
- `concurrent OK callbacks wait and both redirect success`: hold first verify response; send two callbacks concurrently; release verify success; await both; verify count 1, webhook count 1 (poll up to 2s), both 302 locations success without token.
- `public track/pending response does not leak token fields`: for pending order, track by code+mobile (mock status PENDING) response JSON has no `authority`/`payment_token`/`gateway_transaction_id`.
- Keep total `/api/payment/request` calls on one spawned server below the 30-per-10-min payment rate limit (or spawn a fresh server for task groups) so tests do not hit 429.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test panel/test/torobpay.test.cjs`
Expected: callback tests FAIL with 404 / order not paid.

- [ ] **Step 3: Implement callback, settle and reconcile**

- Add `app.post('/api/payment/torobpay/callback', express.urlencoded({ extended: false }), async (req,res) => { ... })` (must be after global express.json, which ignores urlencoded). Parse `transactionId`, `state`, `amount` from `req.body`; trim strings. Find order ONLY where `payment_gateway === 'torobpay' && gateway_transaction_id === transactionId`; mismatch/missing → `302 ${frontendBase()}/checkout/?payment=fail`.
- Redirect helper uses `URLSearchParams`; success: `payment=success&code=<tracking_code>&ref=<ref_id>`; fail: `payment=fail&code=<tracking_code>`; pending: `payment=pending&code=<tracking_code>`; never include authority/token. After finding the order, require `amount` present and numerically equal to `order.amount*10`; otherwise log the mismatch and redirect `payment=fail` before claiming, calling verify/status or mutating the order.
- `state !== 'OK'`: if order pending → mark failed; redirect fail. Skip upstream.
- `state === 'OK'`: atomically inspect/claim in `updateOrders`:
  - already paid → redirect success (if `settlement_status !== 'settled'` optionally call `settleTorobPayOrder` best-effort).
  - `verify_started_at` newer than 2 minutes → busy: route polls `readJsonOrders()` every 250ms up to 25s; paid → success, failed → fail, still processing → pending redirect.
  - missing → fail; else set `verify_started_at = now` and continue outside lock.
  - Call `client.verify(order.authority)`.
  - On `ok`: `markTorobPayOrderPaid(order.id,{refId: verify.transactionId || order.gateway_transaction_id})`; notify if transitioned; `await settleTorobPayOrder(order.id)`; clear `verify_started_at`; redirect success.
  - On failure: classify. Call `client.status(order.authority)`. Apply status: `SETTLE` → mark paid (also set settlement settled) + notify if transitioned; `VERIFY` → mark paid + notify if transitioned + settle; `REVERT` → mark failed; `PENDING`/unavailable → leave pending. If status unavailable and verify error code is one of `1005,1007,1048,1099` → mark failed. Record `verify_code`/`verify_error`/`fail_message`; always clear `verify_started_at`; redirect paid→success, failed→fail, otherwise pending. Never mark paid→failed.
- `markTorobPayOrderPaid`: update inside `updateOrders`; if already paid return `{order, transitioned:false}`; set `status:'paid'`, `paid_at`, `ref_id`, `verify_code` when supplied, clear `fail_message`/`verify_error`/`verify_started_at`; return transitioned. Only caller triggers `notifyPaidOrder` when transitioned.
- `settleTorobPayOrder`: if paid/order exists and `settlement_status !== 'settled'`; call `client.settle(order.authority)`; on success set `settlement_status:'settled'`, `settled_at`, clear `settle_error`; on error code `1053` call `client.status` (SETTLE → settled; else record failed); on `error.transient` retry once; on failure set `settlement_status:'failed'`, `settle_error`; never change `status:'paid'`.
- `reconcileTorobPayOrder(orderId,{force})`: atomic check in `updateOrders` only for torobpay with authority and `status !== 'paid'`; skip if `last_reconciled_at` within 60s unless force; set `last_reconciled_at` now, then outside lock call `client.status(token,{timeoutMs:4000})`; apply SETTLE/VERIFY/REVERT same as above (paid + optional settle + notify only on transition) or leave PENDING/error unchanged. Return latest order.
- `GET /api/orders/track`: make handler async; after finding order, if torobpay and not paid and has authority, try `reconcileTorobPayOrder(order.id)` and use returned order on success (catch/log so tracking still returns).
- `GET /api/orders`: make handler async; read orders; for first up to 10 torobpay orders with `status !== 'paid'` and authority, call `reconcileTorobPayOrder(id)` sequentially with catch; re-read orders and return them (admin endpoint remains auth-protected).
- Wrap callback body in try/catch so unexpected errors log without secrets and redirect fail; never throw to Express error handler leaking details.

- [ ] **Step 4: Run tests**

Run: `node --test panel/test/torobpay.test.cjs`; `node --check panel/server.cjs`.
Expected: all Task 1–4 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add panel/server.cjs panel/test/torobpay.test.cjs
git commit -m "feat(torobpay): handle callback verification, settlement and recovery"
```

---

### Task 5: Frontend eligibility option and return states

**Files:**
- Create: `src/lib/torobpay.ts`
- Modify: `src/lib/zarinpal.ts:12-40,79-109`
- Modify: `src/pages/Checkout.tsx` (state near lines 70–80, return view around 244–370, step 2 card near lines 760–860, `handlePayOnline` lines 943–1041)

**Interfaces:**
- Consumes: `API_BASE` from `@/lib/zarinpal`; `POST /api/payment/torobpay/eligible` server contract; `requestPayment` with optional `gateway`.
- Produces:
  - `src/lib/torobpay.ts`: `export async function checkTorobPayEligibility(amountToman: number): Promise<{eligible:boolean; title:string; description:string}>`.
  - `ZarinpalRequestInput.gateway?: "zarinpal" | "torobpay"`; response includes `gateway?: string`.
  - Checkout method state + eligibility UI + `payment=pending` return card.

- [ ] **Step 1: Add frontend client and API type**

- Create `src/lib/torobpay.ts`: fetch `${API_BASE}/api/payment/torobpay/eligible?amount=${encodeURIComponent(Math.round(amountToman))}`; on non-ok or `!json.ok` return `{eligible:false,title:'',description:''}`; on success return `{eligible: json.eligible === true, title: json.title || 'خرید قسطی با ترب‌پی', description: json.description || ''}`; catch returns eligible false.
- In `src/lib/zarinpal.ts` add `gateway?: "zarinpal" | "torobpay"` to `ZarinpalRequestInput`; add `gateway?: string` to response; return `gateway: json.gateway` from `requestPayment`. Existing callers remain valid.

- [ ] **Step 2: Wire Checkout state and eligibility effect**

- Add `type PaymentGateway = "zarinpal" | "torobpay"`; state `paymentGateway` default `"zarinpal"` and `torobEligibility` `{loading:false, eligible:false, title:"", description:""}`.
- After total calculation (`grandTotal`): effect on `[step, grandTotal]` — only when `step === 2`: set loading true, start 400ms timer, call `checkTorobPayEligibility(grandTotal)`; ignore stale via alive flag; set result and loading false; cleanup clears timer/alive. Another effect resets `paymentGateway` to `"zarinpal"` whenever `!torobEligibility.eligible`.
- In Step 2 payment card above pay button render method selector: always show Zarinpal option (selected if `paymentGateway === 'zarinpal'`, title «پرداخت آنلاین با زرین‌پال», subtitle «پرداخت امن با کارت‌های بانکی»). Only when `torobEligibility.eligible` render TorobPay option using `torobEligibility.title || 'خرید قسطی با ترب‌پی'` and `description`; both are `type="button"` with `aria-pressed`, `onClick` sets gateway. While loading show small non-blocking text «در حال بررسی روش‌های پرداخت...»; never show TorobPay when not eligible.

- [ ] **Step 3: Gateway-aware pay submit and pending result view**

- In `handlePayOnline`, include `gateway: paymentGateway` in `requestPayment` input. After result: if `paymentGateway === 'torobpay'`, use `result.url` and if absent show error and return (no `zarinpalStartUrl`); if Zarinpal keep `result.url || zarinpalStartUrl(result.authority)`. Existing validation/field-error mapping/order pending localStorage remains; optionally include `gateway: paymentGateway` in stored pending object.
- Change `const returning = Boolean(authority) || Boolean(payment);`.
- In returning result card chain, add branch `payment === "pending"` before failure: icon (`Clock` from `lucide-react`), heading «پرداخت در حال بررسی است», explanation that if money was deducted status will update and they can track with code + mobile, show `tracked.code || codeParam` if present, button «پیگیری سفارش» linking `/track/?code=<code>` when code exists or `/track/`, and «بازگشت به سبد خرید» linking `/cart/`. Do not clear cart; existing `payment === "success"` clearing unchanged.
- Ensure success/fail branches unchanged for Zarinpal.

- [ ] **Step 4: Build verification**

Run: `npm run build`
Expected: exit 0 (sitemap + Vite + SPA routes generated), no TypeScript/JSX errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/torobpay.ts src/lib/zarinpal.ts src/pages/Checkout.tsx
git commit -m "feat(checkout): offer TorobPay installments when eligible"
```

---

### Task 6: Torob API v3 `installment_providers`

**Files:**
- Modify: `panel/server.cjs` (`torobProductEntry`, `installment_providers: null` around line 1238)
- Test: `panel/test/torob.test.cjs`

**Interfaces:**
- Consumes: `isTorobPayConfigured()` from Task 2; existing `torobProductEntry`/`torobCatalog`.
- Produces: `installment_providers: ["torobpay"]` when configured, otherwise `null`.

- [ ] **Step 1: Add failing test assertions**

- In `panel/test/torob.test.cjs` add dummy TorobPay env (`TOROBPAY_CLIENT_ID:'cid'`, `TOROBPAY_CLIENT_SECRET:'csecret'`, `TOROBPAY_USERNAME:'tuser'`, `TOROBPAY_PASSWORD:'tpass'`, `TOROBPAY_BASE_URL:'http://127.0.0.1:9'`) to the token-enforced `srv` startup only. Assert in page list test that every product has `deepEqual(p.installment_providers, ['torobpay'])`.
- Ensure `srvPublic` sets the four TorobPay vars to explicit `''` (overriding any local `.env`) and has no credentials; in public-mode test assert every product has `installment_providers === null`.

- [ ] **Step 2: Run Torob tests to verify failure**

Run: `node --test panel/test/torob.test.cjs`
Expected: new `installment_providers` assertions FAIL (still null on configured server).

- [ ] **Step 3: Implement**

Change line in `torobProductEntry` to `installment_providers: isTorobPayConfigured() ? ['torobpay'] : null`.

- [ ] **Step 4: Run tests**

Run: `node --test panel/test/torob.test.cjs`; `node --check panel/server.cjs`.
Expected: all Torob API tests PASS.

- [ ] **Step 5: Commit**

```bash
git add panel/server.cjs panel/test/torob.test.cjs
git commit -m "feat(torob): advertise TorobPay installment provider when configured"
```

---

### Task 7: Deploy workflow and documentation

**Files:**
- Modify: `.github/workflows/deploy-panel.yml`
- Modify: `.env.example`
- Modify: `deploy/README.md`

**Interfaces:**
- Consumes: new `panel/torobpay.cjs` file required by `panel/server.cjs`.
- Produces: FTP deployment of both panel files and env docs without secret values.

- [ ] **Step 1: Update workflow**

- Add `- "panel/torobpay.cjs"` to `on.push.paths`.
- In Validate panel config run both `node --check panel/server.cjs` and `node --check panel/torobpay.cjs`.
- In lftp script add `put panel/torobpay.cjs -o /apps/atre-api/panel/torobpay.cjs;` beside server upload before `restart.txt`. Update step name to mention both files.

- [ ] **Step 2: Document env variables**

- `.env.example`: add uncommented keys with placeholder values and Persian comments:
  `TOROBPAY_CLIENT_ID="your_torobpay_client_id"`, `TOROBPAY_CLIENT_SECRET="your_torobpay_client_secret"`, `TOROBPAY_USERNAME="your_torobpay_username"`, `TOROBPAY_PASSWORD="your_torobpay_password"`, optional `TOROBPAY_ENABLED="true"` (only exact `false` disables) and `TOROBPAY_BASE_URL="https://cpg.torobpay.com"`; note credentials are server-only, callback URL is `https://api.atre-shalizar.ir/api/payment/torobpay/callback`.
- `deploy/README.md`: add the same env entries to the cPanel example/env list with placeholders and note not to put real secrets in git; default enabled when all four credentials exist.

- [ ] **Step 3: Verify workflow/doc diff**

Run: `node --check panel/server.cjs`; `node --check panel/torobpay.cjs`; inspect workflow diff and `git diff --check`.
Expected: syntax checks pass, no whitespace errors, no real secrets.

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/deploy-panel.yml .env.example deploy/README.md
git commit -m "chore(deploy): ship TorobPay module and document env config"
```

---

### Task 8: Full verification, deploy and live smoke checks

**Files:** none (release and verification step; do not run a real money transaction without owner approval).

- [ ] **Step 1: Run full local checks**

Run: `node --test panel/test/torobpay.test.cjs panel/test/torob.test.cjs`; then full panel suite `node --test panel/test`; then `npm run build`; then `node --check panel/server.cjs panel/torobpay.cjs` (run separately if needed).
Expected: all panel tests pass, build succeeds.

- [ ] **Step 2: Deploy after approval**

Push/merge the implementation to `main` (or trigger `workflow_dispatch`) so `Deploy panel API (FTP)` and the static build/deploy workflow both run. Wait for GitHub Actions success on both. Confirm server `.env`/cPanel env has the four credentials placed by owner (do not print them).

- [ ] **Step 3: Safe live checks**

- `GET https://api.atre-shalizar.ir/api/health` → HTTP 200.
- `GET https://api.atre-shalizar.ir/api/payment/torobpay/eligible?amount=120000` → HTTP 200 `{ok:true, eligible:true, ...}` if real credentials are valid; if false, inspect server log/upstream code without exposing secrets and report.
- `POST https://api.atre-shalizar.ir/api/payment/torobpay/callback` with `Content-Type: application/x-www-form-urlencoded` and `transactionId=00000000&state=FAILED&amount=1000` → 302 to `/checkout/?payment=fail` (route live, no crash, no token leakage).
- `POST https://api.atre-shalizar.ir/torob_api/v3/products` body `{"page":1,"sort":"date_added_desc"}` → HTTP 200 and products include `installment_providers: ["torobpay"]`.
- Visit live checkout (eligible amount) and verify both payment choices render, TorobPay only for eligible amount, Zarinpal default; for ineligible/low amount only Zarinpal appears.

- [ ] **Step 4: Real payment test gate**

Only after explicit owner approval, perform one small real TorobPay test payment; verify redirect success page, order paid in admin/orders.json, ref_id, settle status, notification; otherwise stop and report.
