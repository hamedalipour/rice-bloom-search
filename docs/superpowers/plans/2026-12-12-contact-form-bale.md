# Contact Form → Bale Group Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver website contact-form messages to the existing Bale group that already receives paid-order notifications.

**Architecture:** Add `POST /api/contact` to `panel/server.cjs`, reusing the existing Bale sender config (`BALE_BOT_TOKEN`, `BALE_CHAT_ID`) and `postJson` helper, behind a per-IP rate limit, trusted-origin check and JSON-only body guard. The React contact page submits to that endpoint and only clears/shows success on a real 200.

**Tech Stack:** Node 22 + Express 4 (panel, CommonJS), `fetch`, `node:test` for backend tests, React + Vite + sonner (frontend).

**Spec:** `docs/superpowers/specs/2026-12-12-contact-form-bale-design.md`

## Global Constraints

- No new npm dependencies.
- Message text must be truncated below Bale's 4096-character limit (use 3900).
- Endpoint is public: rate limit 5 requests / 10 minutes / IP, `trustedOrigin`, `jsonBodyOnly`.
- Never log or return `BALE_BOT_TOKEN` / `BALE_CHAT_ID`.
- Persian UI copy, RTL layout; no change to existing order notification behavior.

## Review Focus

- Bale unreachable or returning non-200: visitor must see a clear failure message and the form must keep their text.
- Duplicate rapid submits (double click / flaky network): button disabled while in flight; server rate limit returns 429.
- Bale not configured on a fresh environment: endpoint returns 503, UI shows "call us" fallback instead of a false success.
- Very long message: truncated text still delivered, no 4096 error from Bale.
- Persian digits in phone field: normalized to English digits before validation.

---

### Task 1: `POST /api/contact` endpoint

**Files:**
- Modify: `panel/server.cjs` (config block near line 189; rate-limit block near line 440; routes near line 2380)
- Test: `panel/test/contact.test.cjs`

**Interfaces:**
- Consumes: `postJson(url, body)` → `{ ok, status, body }`, `BALE_BOT_TOKEN`, `BALE_CHAT_ID`, `rateLimit({name, windowMs, max, message})`, `trustedOrigin`, `jsonBodyOnly`, `clientIp`, `faDateTime(iso)`, `toEnglishDigits`, `normalizeMobile`, `cleanText`.
- Produces: `BALE_API_BASE` (env, default `https://tapi.bale.ai`), `contactRateLimit`, `buildContactMessage({name, email, phone, message})`, route `POST /api/contact` → `{ok:true}` | `{ok:false,error}`.

- [ ] **Step 1: Write the failing test** — stub Bale server + assertions for success, 400, 502, 503, 429.
- [ ] **Step 2: Run test to verify it fails** — `node --test panel/test/contact.test.cjs` → 404/connection failures.
- [ ] **Step 3: Implement endpoint, message builder, rate limit and `BALE_API_BASE` override.**
- [ ] **Step 4: Run test to verify it passes** — all contact tests plus existing `panel/test/*.test.cjs` pass.
- [ ] **Step 5: Commit** — `feat(contact): send contact form messages to Bale group`.

### Task 2: Contact page submits to the API

**Files:**
- Modify: `src/pages/Contact.tsx:37-57` (submit handler), add `useState` for `sending`.

**Interfaces:**
- Consumes: `API_BASE` from `@/lib/zarinpal`, `POST /api/contact` with `{name,email,phone,message}`.
- Produces: real async submit with loading state, success reset, and three distinct toasts (success / validation / delivery failure).

- [ ] **Step 1: Implement async `handleSubmit`** — trim fields, require name+message, `fetch` with JSON, `sending` state, disable button and show `Send` spinner state, toast.error on non-OK with server error text, reset only on success.
- [ ] **Step 2: Build** — `npm run build` succeeds.
- [ ] **Step 3: Manual check** — dev server: empty submit blocked, real submit reaches local panel, success toast only after 200.
- [ ] **Step 4: Commit** — `feat(contact): wire contact form to Bale endpoint`.

### Task 3: Deploy and verify live

**Files:** none (release step).

- [ ] **Step 1:** Push `main`; wait for FTP workflow (frontend).
- [ ] **Step 2:** Upload `panel/server.cjs` to `/apps/atre-api/panel/server.cjs` over FTP and restart the Node app.
- [ ] **Step 3:** Verify `https://api.atre-shalizar.ir/api/health` still 200 and `notifyChannels` includes `bale`.
- [ ] **Step 4:** Submit a real message from the live contact page; confirm it lands in the Bale group and the page shows success.
