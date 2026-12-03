# Customer Login & Profile Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add optional SMS-OTP customer login with a profile that shows only the customer's orders and saved addresses, while guest checkout and `/track/` keep working unchanged.

**Architecture:** Extend the existing single-file Express API (`panel/server.cjs`) with file-backed users, sessions and OTPs under `panel/data/`, plus a phone-OTP adapter (Kavenegar in production, console locally). The React SPA gets an `AuthContext`, `/login/` and `/profile/` pages, and opt-in checkout prefill from saved addresses. No database, no new npm dependencies.

**Tech Stack:** Node 22 + Express 4 + JSON files, React 18 + Vite + React Router + shadcn/ui (`input-otp`, `tabs`, `dialog`, `select`, `checkbox`), Node's built-in `node:test` for API tests.

**Spec:** `docs/superpowers/specs/2026-12-03-customer-auth-profile-design.md`

## Global Constraints

- No new npm dependencies; no database. Persist only under `panel/data/` (override with `PANEL_DATA_DIR` for tests).
- Guest checkout and `/track/` must keep working; login is optional.
- Profile scope is only orders and addresses. No wallet, favorites, reviews, password, Google, email login.
- Session cookie: name `atre_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=2592000`, `Secure` when `IS_PRODUCTION` or any `PASSENGER_*` env is set, `Domain` from `AUTH_COOKIE_DOMAIN` (production value `.atre-shalizar.ir`).
- OTP: 6 digits, 2-minute lifetime, max 5 verify attempts, 60-second resend, max 10 sends/day/mobile.
- Max 5 addresses per user. First address becomes default. Deleting the default promotes the newest remaining address, else `null`.
- Every mobile is normalized with the existing `normalizeMobile()` before storage or matching.
- Order and address API responses must never expose `email` or the full street address of another user.
- `isPublicApi` must include `/api/auth/*` and `/api/me/*`; the admin panel, Basic Auth, uploads and all other routes stay untouched.
- All user-facing copy is Persian. Static SPA routes use trailing slashes and `noindex` for `/login/` and `/profile/`.

## Review Focus

- A guest checking out with no account must see no login requirement, no address selector, and no "save address" control.
- With SMS unconfigured or `SMS_PROVIDER=console` on Passenger, `/login/` must show a calm "not active yet" message and never a 500 or a hanging spinner.
- The session cookie must survive the `atre-shalizar.ir` → `api.atre-shalizar.ir` hop; logout must clear it and `/api/auth/me` must then return 401.
- Saving an address at the 5-address cap or saving a duplicate must not block payment; the customer gets one short notice.
- User A must never see user B's orders, and `/api/me/orders` must not return `customer.address` or `customer.email`.
- Opening `/profile/` with an expired session must redirect to `/login/?next=/profile/`, not render a blank page.

---

### Task 1: Server OTP auth, sessions and SMS adapter

**Files:**
- Modify: `panel/server.cjs` (config block after `ALLOWED_ORIGINS`; helpers after `safeEqual`; routes after the `notify/status` handler)
- Create: `panel/test/helpers.cjs`
- Create: `panel/test/auth.test.cjs`

**Interfaces:**
- Consumes: existing `normalizeMobile(input)`, `maskMobile(mobile)`, `cleanText(input, max)`, `ALLOWED_ORIGINS`, `IS_PRODUCTION`, `ADMIN_PASS`.
- Produces:
  - `readJsonFile(file, fallback)`, `writeJsonFile(file, data)`, `withFileLock(file, fn)`, `updateJsonFile(file, fallback, mutator)`
  - `sha256Hex(value)`, `hashOtp(mobile, code)`
  - `parseCookies(req)`, `serializeCookie(name, value, opts)`, `setSessionCookie(res, token)`, `clearSessionCookie(res)`
  - `createSession(userId) -> Promise<token>`, `sessionFromRequest(req) -> Promise<{user, session}|null>`, `requireCustomer(req,res,next)`
  - `sendOtpSms(mobile, code) -> Promise<void>`
  - Routes: `GET /api/auth/status`, `POST /api/auth/request-otp`, `POST /api/auth/verify-otp`, `POST /api/auth/logout`, `GET /api/auth/me`

- [ ] **Step 1: Write the failing API test harness**

Create `panel/test/helpers.cjs` with exactly these exports:

```js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function startServer({ port, env = {}, seed } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atre-auth-'));
  if (seed) seed(dataDir);
  const child = spawn(process.execPath, [path.join(ROOT, 'panel', 'server.cjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      ADMIN_PASS: 'test-pass',
      PANEL_DATA_DIR: dataDir,
      SMS_PROVIDER: 'console',
      NODE_ENV: 'test',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (b) => { logs += b.toString(); });
  child.stderr.on('data', (b) => { logs += b.toString(); });

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) { ready = true; break; }
    } catch {}
    await sleep(100);
  }
  if (!ready) throw new Error(`server did not start:\n${logs}`);

  return {
    base,
    dataDir,
    logs: () => logs,
    async stop() {
      child.kill();
      await sleep(100);
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function makeClient(base) {
  let jar = new Map();
  const cookieHeader = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

  async function req(pathname, { method = 'GET', body, headers = {} } = {}) {
    const res = await fetch(base + pathname, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(jar.size ? { Cookie: cookieHeader() } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const raw of res.headers.getSetCookie()) {
      const [pair, ...attrs] = raw.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attrs.some((a) => /max-age=0/i.test(a.trim()));
      if (!value || expired) jar.delete(name);
      else jar.set(name, value);
    }
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json, cookies: Object.fromEntries(jar) };
  }

  return { req };
}

module.exports = { startServer, makeClient };
```

Create `panel/test/auth.test.cjs`:

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, makeClient } = require('./helpers.cjs');

let srv;

test.before(async () => { srv = await startServer({ port: 3911 }); });
test.after(async () => { await srv.stop(); });

test('status reports console SMS enabled', async () => {
  const client = makeClient(srv.base);
  const r = await client.req('/api/auth/status');
  assert.equal(r.status, 200);
  assert.equal(r.json.enabled, true);
  assert.equal(r.json.provider, 'console');
});

test('request OTP, reject wrong code, verify correct code, then read me', async () => {
  const client = makeClient(srv.base);
  const mobile = '09121234567';

  const requested = await client.req('/api/auth/request-otp', {
    method: 'POST',
    body: { mobile },
  });
  assert.equal(requested.status, 200);

  const match = srv.logs().match(/\[SMS:console\]\s+\S+\s+code=(\d{6})/g);
  assert.ok(match && match.length > 0, 'console SMS line missing');
  const code = match[match.length - 1].match(/code=(\d{6})/)[1];

  const bad = await client.req('/api/auth/verify-otp', {
    method: 'POST',
    body: { mobile, code: '000000' === code ? '111111' : '000000' },
  });
  assert.equal(bad.status, 400);

  const ok = await client.req('/api/auth/verify-otp', {
    method: 'POST',
    body: { mobile, code },
  });
  assert.equal(ok.status, 200);
  assert.ok(ok.cookies.atre_session, 'session cookie missing');

  const me = await client.req('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.user.mobile, '0912***4567');
  assert.ok(Array.isArray(me.json.user.addresses));
});

test('me without a cookie is 401 and logout clears the session', async () => {
  const guest = makeClient(srv.base);
  assert.equal((await guest.req('/api/auth/me')).status, 401);

  const client = makeClient(srv.base);
  const mobile = '09121234568';
  await client.req('/api/auth/request-otp', { method: 'POST', body: { mobile } });
  const match = srv.logs().match(/\[SMS:console\]\s+\S+\s+code=(\d{6})/g);
  const code = match[match.length - 1].match(/code=(\d{6})/)[1];

  await client.req('/api/auth/verify-otp', { method: 'POST', body: { mobile, code } });
  assert.equal((await client.req('/api/auth/me')).status, 200);

  const out = await client.req('/api/auth/logout', { method: 'POST', body: {} });
  assert.equal(out.status, 200);
  assert.equal((await client.req('/api/auth/me')).status, 401);
});

test('invalid mobile and unconfigured SMS fail safely', async () => {
  const client = makeClient(srv.base);
  assert.equal(
    (await client.req('/api/auth/request-otp', { method: 'POST', body: { mobile: '123' } })).status,
    400,
  );

  const off = await startServer({
    port: 3912,
    env: { SMS_PROVIDER: 'kavenegar', KAVENEGAR_API_KEY: '', KAVENEGAR_OTP_TEMPLATE: '' },
  });
  try {
    const c = makeClient(off.base);
    const status = await c.req('/api/auth/status');
    assert.equal(status.json.enabled, false);
    assert.equal(
      (await c.req('/api/auth/request-otp', { method: 'POST', body: { mobile: '09121234569' } })).status,
      503,
    );
  } finally {
    await off.stop();
  }
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --test panel/test/auth.test.cjs`
Expected: FAIL because `/api/auth/status` returns 401 or an unhandled route.

- [ ] **Step 3: Add config, storage, cookies and SMS adapter to `panel/server.cjs`**

Add after the `ALLOWED_ORIGINS` block:

```js
const DATA_DIR = process.env.PANEL_DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const OTP_FILE = path.join(DATA_DIR, 'otp.json');

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const AUTH_COOKIE_NAME = 'atre_session';
const AUTH_COOKIE_DOMAIN = (
  process.env.AUTH_COOKIE_DOMAIN ||
  (IS_PRODUCTION || process.env.PASSENGER_APP_ENV || process.env.PASSENGER_BASE_URI
    ? '.atre-shalizar.ir'
    : '')
).trim();
const COOKIE_SECURE =
  IS_PRODUCTION ||
  Boolean(process.env.PASSENGER_APP_ENV) ||
  Boolean(process.env.PASSENGER_BASE_URI);
const AUTH_SECRET = (
  process.env.AUTH_SECRET ||
  `${ADMIN_PASS}|${ZARINPAL_MERCHANT_ID}|atre-auth`
).trim();

const SMS_PROVIDER = (process.env.SMS_PROVIDER || '').trim().toLowerCase();
const KAVENEGAR_API_KEY = (process.env.KAVENEGAR_API_KEY || '').trim();
const KAVENEGAR_OTP_TEMPLATE = (process.env.KAVENEGAR_OTP_TEMPLATE || '').trim();
const SMS_CONSOLE_ALLOWED =
  !IS_PRODUCTION &&
  !process.env.PASSENGER_APP_ENV &&
  !process.env.PASSENGER_BASE_URI;
const SMS_CONFIGURED =
  SMS_PROVIDER === 'kavenegar'
    ? Boolean(KAVENEGAR_API_KEY && KAVENEGAR_OTP_TEMPLATE)
    : SMS_PROVIDER === 'console' && SMS_CONSOLE_ALLOWED;
```

Change the existing order file constant to `const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');` (replacing the hard-coded `panel/data` join), so tests are isolated.

Add helpers after `safeEqual`:

```js
function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function hashOtp(mobile, code) {
  return sha256Hex(`${AUTH_SECRET}:${mobile}:${code}`);
}

/** نام نمایشی از جدیدترین سفارش همان موبایل؛ اگر نبود، نام ذخیره‌شده. */
function displayNameFor(user) {
  const newest = readJsonOrders()
    .filter((o) => normalizeMobile((o.customer || {}).mobile) === user.mobile)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
  return (
    cleanText((newest && newest.customer && newest.customer.name) || user.name || '', 100) ||
    'مشتری عطر شالیزار'
  );
}

function readJsonFile(file, fallback) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function writeJsonFile(file, data) {
  const serialized = JSON.stringify(data, null, 2) + '\n';
  JSON.parse(serialized); // sanity check
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, serialized, 'utf8');
  fs.renameSync(tmp, file);
}

async function withFileLock(file, fn) {
  const lockFile = `${file}.lock`;
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lockFile, 'wx'));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(lockFile).mtimeMs > 5000) fs.unlinkSync(lockFile);
      } catch {}
      if (Date.now() > deadline) throw new Error('ذخیره‌سازی مشغول است؛ دوباره تلاش کنید.');
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  try {
    return await fn();
  } finally {
    try { fs.unlinkSync(lockFile); } catch {}
  }
}

async function updateJsonFile(file, fallback, mutator) {
  return withFileLock(file, async () => {
    const data = readJsonFile(file, fallback);
    const result = await mutator(data);
    writeJsonFile(file, data);
    return result;
  });
}

function parseCookies(req) {
  const header = String(req.get('cookie') || '');
  const out = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    if (!key) continue;
    try { out[key] = decodeURIComponent(part.slice(eq + 1).trim()); } catch {}
  }
  return out;
}

function serializeCookie(name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${opts.path || '/'}`);
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  if (opts.domain) parts.push(`Domain=${opts.domain}`);
  if (opts.httpOnly !== false) parts.push('HttpOnly');
  if (opts.secure) parts.push('Secure');
  parts.push(`SameSite=${opts.sameSite || 'Lax'}`);
  return parts.join('; ');
}

function setSessionCookie(res, token) {
  res.append(
    'Set-Cookie',
    serializeCookie(AUTH_COOKIE_NAME, token, {
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
      domain: AUTH_COOKIE_DOMAIN || undefined,
      secure: COOKIE_SECURE,
    }),
  );
}

function clearSessionCookie(res) {
  res.append(
    'Set-Cookie',
    serializeCookie(AUTH_COOKIE_NAME, '', {
      maxAge: 0,
      domain: AUTH_COOKIE_DOMAIN || undefined,
      secure: COOKIE_SECURE,
    }),
  );
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  await updateJsonFile(SESSIONS_FILE, [], (sessions) => {
    const alive = sessions.filter((s) => Date.parse(s.expires_at) > now);
    alive.push({
      token_hash: sha256Hex(token),
      user_id: userId,
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + SESSION_TTL_MS).toISOString(),
      last_seen_at: new Date(now).toISOString(),
    });
    sessions.length = 0;
    sessions.push(...alive);
  });
  return token;
}

async function sessionFromRequest(req) {
  const token = parseCookies(req)[AUTH_COOKIE_NAME];
  if (!token) return null;
  const hash = sha256Hex(token);
  const sessions = readJsonFile(SESSIONS_FILE, []);
  const session = sessions.find(
    (s) => s.token_hash === hash && Date.parse(s.expires_at) > Date.now(),
  );
  if (!session) return null;
  const users = readJsonFile(USERS_FILE, []);
  const user = users.find((u) => u.id === session.user_id);
  return user ? { user, session } : null;
}

async function requireCustomer(req, res, next) {
  try {
    const ctx = await sessionFromRequest(req);
    if (!ctx) {
      return res.status(401).json({ ok: false, error: 'برای دیدن این بخش وارد شوید.' });
    }
    req.customer = ctx.user;
    req.session = ctx.session;
    return next();
  } catch (e) {
    return next(e);
  }
}

async function sendOtpSms(mobile, code) {
  if (SMS_PROVIDER === 'console' && SMS_CONSOLE_ALLOWED) {
    console.log(`[SMS:console] ${mobile} code=${code}`);
    return;
  }
  if (SMS_PROVIDER === 'kavenegar' && KAVENEGAR_API_KEY && KAVENEGAR_OTP_TEMPLATE) {
    const url =
      `https://api.kavenegar.com/v1/${encodeURIComponent(KAVENEGAR_API_KEY)}/verify/lookup.json` +
      `?receptor=${encodeURIComponent(mobile)}` +
      `&token=${encodeURIComponent(code)}` +
      `&template=${encodeURIComponent(KAVENEGAR_OTP_TEMPLATE)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`Kavenegar HTTP ${res.status}`);
    return;
  }
  throw new Error('سرویس پیامک تنظیم نشده است');
}
```

- [ ] **Step 4: Add auth routes and open them past Basic Auth**

Change `isPublicApi` to also return true for `req.path.startsWith('/api/auth/')` and `req.path.startsWith('/api/me/')`.

Add `credentials: true` to the existing `cors({...})` options object (do not change the origin callback).

Add these routes before `// ---- وضعیت کانال‌های اطلاع‌رسانی ----`:

```js
// ---- ورود مشتری با کد یکبارمصرف پیامکی ----
const OTP_TTL_MS = 2 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_MS = 60 * 1000;
const OTP_MAX_PER_DAY = 10;

function trustedOrigin(req, res, next) {
  const origin = String(req.get('origin') || '');
  if (!origin || ALLOWED_ORIGINS.includes(origin)) return next();
  return res.status(403).json({ ok: false, error: 'درخواست از مبدأ نامعتبر است.' });
}

function jsonBodyOnly(req, res, next) {
  if (!req.is('application/json')) {
    return res.status(415).json({ ok: false, error: 'بدنهٔ درخواست باید JSON باشد.' });
  }
  return next();
}

const authIpLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 15 });

app.get('/api/auth/status', (_req, res) => {
  res.json({
    ok: true,
    enabled: SMS_CONFIGURED,
    provider: SMS_PROVIDER || null,
    smsConfigured: SMS_CONFIGURED,
  });
});

app.post('/api/auth/request-otp', authIpLimit, trustedOrigin, jsonBodyOnly, async (req, res) => {
  try {
    const mobile = normalizeMobile((req.body || {}).mobile);
    if (!/^09\d{9}$/.test(mobile)) {
      return res.status(400).json({ ok: false, error: 'شماره موبایل باید ۱۱ رقم و با ۰۹ شروع شود.' });
    }
    if (!SMS_CONFIGURED) {
      return res.status(503).json({ ok: false, error: 'ورود پیامکی هنوز فعال نشده است.' });
    }

    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const existing = readJsonFile(OTP_FILE, {})[mobile];
    if (existing && existing.sent_at && now - Date.parse(existing.sent_at) < OTP_RESEND_MS) {
      return res.status(429).json({ ok: false, error: 'کد قبلی همین الان ارسال شده؛ کمی بعد دوباره تلاش کنید.' });
    }
    if (existing && existing.day === today && Number(existing.day_count || 0) >= OTP_MAX_PER_DAY) {
      return res.status(429).json({ ok: false, error: 'تعداد درخواست کد امروز زیاد بود؛ فردا دوباره تلاش کنید.' });
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const record = {
      code_hash: hashOtp(mobile, code),
      expires_at: new Date(now + OTP_TTL_MS).toISOString(),
      attempts: 0,
      sent_at: new Date(now).toISOString(),
      day: today,
      day_count: (existing && existing.day === today ? Number(existing.day_count || 0) : 0) + 1,
    };

    await updateJsonFile(OTP_FILE, {}, (store) => {
      for (const [key, value] of Object.entries(store)) {
        if (!value || Date.parse(value.expires_at) <= now) delete store[key];
      }
      store[mobile] = record;
    });

    try {
      await sendOtpSms(mobile, code);
    } catch (e) {
      await updateJsonFile(OTP_FILE, {}, (store) => { delete store[mobile]; });
      return res.status(502).json({ ok: false, error: 'ارسال پیامک ناموفق بود؛ دوباره تلاش کنید.' });
    }

    return res.json({
      ok: true,
      expires_in: Math.floor(OTP_TTL_MS / 1000),
      resend_in: Math.floor(OTP_RESEND_MS / 1000),
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'خطا در ارسال کد ورود.' });
  }
});

app.post('/api/auth/verify-otp', trustedOrigin, jsonBodyOnly, async (req, res) => {
  try {
    const mobile = normalizeMobile((req.body || {}).mobile);
    const code = String((req.body || {}).code || '').replace(/\D/g, '').slice(0, 6);
    if (!/^09\d{9}$/.test(mobile) || code.length !== 6) {
      return res.status(400).json({ ok: false, error: 'کد ورود نامعتبر یا منقضی شده است.' });
    }

    const store = readJsonFile(OTP_FILE, {});
    const record = store[mobile];
    if (!record || Date.parse(record.expires_at) <= Date.now()) {
      return res.status(400).json({ ok: false, error: 'کد ورود نامعتبر یا منقضی شده است.' });
    }
    if (Number(record.attempts || 0) >= OTP_MAX_ATTEMPTS) {
      await updateJsonFile(OTP_FILE, {}, (s) => { delete s[mobile]; });
      return res.status(429).json({ ok: false, error: 'تعداد تلاش زیاد بود؛ کد تازه بگیرید.' });
    }

    await updateJsonFile(OTP_FILE, {}, (s) => {
      if (s[mobile]) s[mobile].attempts = Number(s[mobile].attempts || 0) + 1;
    });

    if (!safeEqual(record.code_hash, hashOtp(mobile, code))) {
      return res.status(400).json({ ok: false, error: 'کد ورود نامعتبر یا منقضی شده است.' });
    }

    await updateJsonFile(OTP_FILE, {}, (s) => { delete s[mobile]; });

    const nowIso = new Date().toISOString();
    const user = await updateJsonFile(USERS_FILE, [], (users) => {
      let found = users.find((u) => u.mobile === mobile);
      if (found) {
        found.last_login_at = nowIso;
        return found;
      }
      const orders = readJsonOrders();
      const newest = orders
        .filter((o) => normalizeMobile((o.customer || {}).mobile) === mobile)
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
      found = {
        id: crypto.randomUUID(),
        mobile,
        name: cleanText((newest && newest.customer && newest.customer.name) || '', 100),
        created_at: nowIso,
        last_login_at: nowIso,
        default_address_id: null,
        addresses: [],
      };
      users.push(found);
      return found;
    });

    const token = await createSession(user.id);
    setSessionCookie(res, token);
    return res.json({ ok: true, user: { id: user.id, mobile: maskMobile(user.mobile) } });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'خطا در تایید کد ورود.' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  try {
    const token = parseCookies(req)[AUTH_COOKIE_NAME];
    if (token) {
      const hash = sha256Hex(token);
      await updateJsonFile(SESSIONS_FILE, [], (sessions) => {
        const index = sessions.findIndex((s) => s.token_hash === hash);
        if (index >= 0) sessions.splice(index, 1);
      });
    }
    clearSessionCookie(res);
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'خطا در خروج.' });
  }
});

app.get('/api/auth/me', requireCustomer, (req, res) => {
  const orders = readJsonOrders().filter(
    (o) => normalizeMobile((o.customer || {}).mobile) === req.customer.mobile,
  );
  return res.json({
    ok: true,
    user: {
      id: req.customer.id,
      mobile: maskMobile(req.customer.mobile),
      name: displayNameFor(req.customer),
      default_address_id: req.customer.default_address_id || null,
      addresses: Array.isArray(req.customer.addresses) ? req.customer.addresses : [],
    },
    orders_count: orders.filter((o) => ['paid', 'pending'].includes(o.status)).length,
  });
});
```

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `node --test panel/test/auth.test.cjs`
Expected: all tests PASS. Then run `node --check panel/server.cjs` and expect no output.

- [ ] **Step 6: Commit**

```bash
git add panel/server.cjs panel/test/helpers.cjs panel/test/auth.test.cjs
git commit -m "feat(auth): OTP login, file-backed sessions and SMS adapter"
```

---

### Task 2: Profile API — my orders and addresses

**Files:**
- Modify: `panel/server.cjs` (add helpers next to `publicOrderView`; add routes after `/api/auth/me`)
- Create: `panel/test/profile.test.cjs`

**Interfaces:**
- Consumes: `requireCustomer`, `updateJsonFile`, `USERS_FILE`, `readJsonOrders`, `publicOrderView`, `normalizeMobile`, `normalizePostalCode`, `cleanText`, `crypto.randomUUID`.
- Produces:
  - `validateAddressInput(body) -> { value, fields }`
  - `publicAddress(address) -> { id, label, name, mobile, province, city, address, postal_code, created_at }`
  - Routes: `GET /api/me/orders`, `GET /api/me/addresses`, `POST /api/me/addresses`, `PUT /api/me/addresses/:id`, `DELETE /api/me/addresses/:id`, `POST /api/me/addresses/:id/default`

- [ ] **Step 1: Write the failing profile API test**

Create `panel/test/profile.test.cjs`:

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, makeClient } = require('./helpers.cjs');

const A = '09121111111';
const B = '09122222222';
let srv;

function order(id, mobile, name) {
  return {
    id,
    created_at: '2026-12-01T10:00:00.000Z',
    status: 'paid',
    fulfillment_status: 'shipped',
    amount: 100000,
    tracking_code: id === 'o1' ? '11111111' : '22222222',
    ref_id: '999',
    customer: {
      name,
      mobile,
      province: 'گیلان',
      city: 'لاهیجان',
      address: 'خیابان اصلی، پلاک ۱۲، واحد ۳',
      postal_code: '1234567890',
      email: 'secret@example.com',
    },
    items: [{ name: 'چای', weight: 'نیم کیلوگرم', quantity: 1, unit_price: 100000 }],
    shipping: { method: 'post', label: 'پست پیشتاز', cost: 50000, payer: 'order' },
  };
}

test.before(async () => {
  srv = await startServer({
    port: 3913,
    seed(dir) {
      fs.writeFileSync(
        path.join(dir, 'orders.json'),
        JSON.stringify([order('o1', A, 'علی الف'), order('o2', B, 'بتا')], null, 2),
      );
    },
  });
});
test.after(async () => { await srv.stop(); });

const sessions = new Map();
async function login(mobile) {
  if (sessions.has(mobile)) return sessions.get(mobile);
  const client = makeClient(srv.base);
  await client.req('/api/auth/request-otp', { method: 'POST', body: { mobile } });
  const matches = srv.logs().match(/\[SMS:console\]\s+\S+\s+code=(\d{6})/g);
  const code = matches[matches.length - 1].match(/code=(\d{6})/)[1];
  const res = await client.req('/api/auth/verify-otp', { method: 'POST', body: { mobile, code } });
  assert.equal(res.status, 200);
  sessions.set(mobile, client);
  return client;
}

function address(overrides = {}) {
  return {
    label: 'خانه',
    name: 'علی الف',
    mobile: A,
    province: 'گیلان',
    city: 'لاهیجان',
    address: 'خیابان اصلی، پلاک ۱۲، واحد ۳',
    postal_code: '1234567890',
    ...overrides,
  };
}

test('only the owner sees their orders and no address/email leaks', async () => {
  const client = await login(A);
  const r = await client.req('/api/me/orders');
  assert.equal(r.status, 200);
  assert.equal(r.json.orders.length, 1);
  assert.equal(r.json.orders[0].tracking_code, '11111111');
  assert.equal(r.json.orders[0].customer.address, undefined);
  assert.equal(r.json.orders[0].customer.email, undefined);
  assert.equal(r.json.orders[0].customer.mobile, '0912***1111');
});

test('address CRUD, default lifecycle, dedupe and five-address cap', async () => {
  const client = await login(A);

  const first = await client.req('/api/me/addresses', { method: 'POST', body: address() });
  assert.equal(first.status, 200);
  assert.equal(first.json.addresses.length, 1);
  const firstId = first.json.addresses[0].id;
  assert.equal(first.json.default_address_id, firstId);

  const duplicate = await client.req('/api/me/addresses', { method: 'POST', body: address() });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.json.addresses.length, 1);

  const edited = await client.req(`/api/me/addresses/${firstId}`, {
    method: 'PUT',
    body: address({ label: 'محل کار' }),
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.json.addresses[0].label, 'محل کار');

  for (let i = 2; i <= 5; i += 1) {
    const r = await client.req('/api/me/addresses', {
      method: 'POST',
      body: address({ label: `آدرس ${i}`, postal_code: `123456789${i}` }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.addresses.length, i);
  }

  const sixth = await client.req('/api/me/addresses', {
    method: 'POST',
    body: address({ label: 'آدرس ۶', postal_code: '1234567806' }),
  });
  assert.equal(sixth.status, 400);

  const invalid = await client.req('/api/me/addresses', { method: 'POST', body: address({ postal_code: '12' }) });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.json.fields.postal_code);

  const removed = await client.req(`/api/me/addresses/${firstId}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.addresses.length, 4);
  assert.notEqual(removed.json.default_address_id, firstId);
  assert.ok(removed.json.default_address_id);

  const other = await login(B);
  assert.equal((await other.req('/api/me/orders')).json.orders.length, 1);
  assert.equal((await other.req(`/api/me/addresses/${firstId}`, { method: 'DELETE' })).status, 404);
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --test panel/test/profile.test.cjs`
Expected: FAIL with 404 on `/api/me/orders`.

- [ ] **Step 3: Add address helpers to `panel/server.cjs`**

Add after `publicOrderView`:

```js
function publicAddress(address) {
  return {
    id: address.id,
    label: address.label || '',
    name: address.name || '',
    mobile: address.mobile || '',
    province: address.province || '',
    city: address.city || '',
    address: address.address || '',
    postal_code: address.postal_code || '',
    created_at: address.created_at || null,
  };
}

function validateAddressInput(body) {
  const value = {
    label: cleanText(body.label, 30) || 'خانه',
    name: cleanText(body.name, 100),
    mobile: normalizeMobile(body.mobile),
    province: cleanText(body.province, 60),
    city: cleanText(body.city, 60),
    address: cleanText(body.address, 500),
    postal_code: normalizePostalCode(body.postal_code),
  };
  const fields = {};
  if (value.name.length < 3) fields.name = 'نام گیرنده را کامل وارد کنید.';
  if (!/^09\d{9}$/.test(value.mobile)) fields.mobile = 'شماره موبایل باید ۱۱ رقم و با ۰۹ شروع شود.';
  if (!value.province) fields.province = 'استان را انتخاب کنید.';
  if (value.city.length < 2) fields.city = 'نام شهر را وارد کنید.';
  if (value.address.length < 10) fields.address = 'آدرس کامل (خیابان، کوچه، پلاک، واحد) را وارد کنید.';
  if (!/^\d{10}$/.test(value.postal_code)) fields.postal_code = 'کد پستی باید ۱۰ رقم باشد.';
  return { value, fields };
}

function sameAddress(a, b) {
  return (
    a.name === b.name &&
    a.mobile === b.mobile &&
    a.province === b.province &&
    a.city === b.city &&
    a.address === b.address &&
    a.postal_code === b.postal_code
  );
}
```

- [ ] **Step 4: Add the `/api/me/*` routes**

Add immediately after the `/api/auth/me` route:

```js
app.get('/api/me/orders', requireCustomer, (req, res) => {
  const orders = readJsonOrders()
    .filter(
      (o) =>
        normalizeMobile((o.customer || {}).mobile) === req.customer.mobile &&
        ['paid', 'pending'].includes(o.status),
    )
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .map((o) => ({ id: o.id, ...publicOrderView(o) }));
  return res.json({ ok: true, orders });
});

app.get('/api/me/addresses', requireCustomer, (req, res) => {
  const user = readJsonFile(USERS_FILE, []).find((u) => u.id === req.customer.id) || req.customer;
  return res.json({
    ok: true,
    addresses: (user.addresses || []).map(publicAddress),
    default_address_id: user.default_address_id || null,
  });
});

app.post('/api/me/addresses', requireCustomer, trustedOrigin, jsonBodyOnly, async (req, res) => {
  const { value, fields } = validateAddressInput(req.body || {});
  if (Object.keys(fields).length) return res.status(400).json({ ok: false, error: 'اطلاعات آدرس کامل نیست.', fields });

  const result = await updateJsonFile(USERS_FILE, [], (users) => {
    const user = users.find((u) => u.id === req.customer.id);
    if (!user) return { error: 'کاربر پیدا نشد.' };
    user.addresses = Array.isArray(user.addresses) ? user.addresses : [];
    const duplicate = user.addresses.find((a) => sameAddress(a, value));
    if (duplicate) {
      return { addresses: user.addresses.map(publicAddress), default_address_id: user.default_address_id || null };
    }
    if (user.addresses.length >= 5) {
      return { error: 'حداکثر ۵ آدرس ذخیره می‌شود؛ یکی را حذف کنید.' };
    }
    const created = { id: crypto.randomUUID(), ...value, created_at: new Date().toISOString() };
    user.addresses.push(created);
    if (!user.default_address_id) user.default_address_id = created.id;
    return { addresses: user.addresses.map(publicAddress), default_address_id: user.default_address_id };
  });

  if (result.error) return res.status(400).json({ ok: false, error: result.error });
  return res.json({ ok: true, ...result });
});

app.put('/api/me/addresses/:id', requireCustomer, trustedOrigin, jsonBodyOnly, async (req, res) => {
  const { value, fields } = validateAddressInput(req.body || {});
  if (Object.keys(fields).length) return res.status(400).json({ ok: false, error: 'اطلاعات آدرس کامل نیست.', fields });

  const result = await updateJsonFile(USERS_FILE, [], (users) => {
    const user = users.find((u) => u.id === req.customer.id);
    const target = user && (user.addresses || []).find((a) => a.id === req.params.id);
    if (!target) return null;
    Object.assign(target, value);
    return { addresses: user.addresses.map(publicAddress), default_address_id: user.default_address_id || null };
  });

  if (!result) return res.status(404).json({ ok: false, error: 'آدرس پیدا نشد.' });
  return res.json({ ok: true, ...result });
});

app.delete('/api/me/addresses/:id', requireCustomer, trustedOrigin, async (req, res) => {
  const result = await updateJsonFile(USERS_FILE, [], (users) => {
    const user = users.find((u) => u.id === req.customer.id);
    if (!user) return null;
    const index = (user.addresses || []).findIndex((a) => a.id === req.params.id);
    if (index < 0) return null;
    user.addresses.splice(index, 1);
    if (user.default_address_id === req.params.id) {
      const newest = [...user.addresses].sort((a, b) =>
        String(b.created_at || '').localeCompare(String(a.created_at || '')),
      )[0];
      user.default_address_id = newest ? newest.id : null;
    }
    return { addresses: user.addresses.map(publicAddress), default_address_id: user.default_address_id || null };
  });

  if (!result) return res.status(404).json({ ok: false, error: 'آدرس پیدا نشد.' });
  return res.json({ ok: true, ...result });
});

app.post('/api/me/addresses/:id/default', requireCustomer, trustedOrigin, jsonBodyOnly, async (req, res) => {
  const result = await updateJsonFile(USERS_FILE, [], (users) => {
    const user = users.find((u) => u.id === req.customer.id);
    const target = user && (user.addresses || []).find((a) => a.id === req.params.id);
    if (!target) return null;
    user.default_address_id = target.id;
    return { addresses: user.addresses.map(publicAddress), default_address_id: user.default_address_id };
  });

  if (!result) return res.status(404).json({ ok: false, error: 'آدرس پیدا نشد.' });
  return res.json({ ok: true, ...result });
});
```

- [ ] **Step 5: Run both API test files**

Run: `node --test panel/test/auth.test.cjs panel/test/profile.test.cjs`
Expected: all tests PASS.

- [ ] **Step 6: Commit**

```bash
git add panel/server.cjs panel/test/profile.test.cjs
git commit -m "feat(profile): my-orders and address management API"
```

---

### Task 3: Frontend auth client, AuthContext, login page and nav link

**Files:**
- Create: `src/lib/auth.ts`
- Create: `src/contexts/AuthContext.tsx`
- Create: `src/pages/Login.tsx`
- Modify: `src/App.tsx` (lazy import + provider + route)
- Modify: `src/components/Navbar.tsx` (desktop and mobile links)

**Interfaces:**
- Consumes: `API_BASE` from `src/lib/zarinpal.ts`, `InputOTP`/`InputOTPGroup`/`InputOTPSlot` from `src/components/ui/input-otp.tsx`.
- Produces:
  - `AuthUser`, `Address`, `ApiResult<T>`
  - `getAuthStatus()`, `requestOtp(mobile)`, `verifyOtp(mobile, code)`, `logout()`, `getMe()`, `getMyOrders()`, `listAddresses()`, `createAddress(input)`, `updateAddress(id, input)`, `deleteAddress(id)`, `setDefaultAddress(id)`
  - `safeNext(raw)` → only a local path, default `/profile/`
  - `AuthProvider`, `useAuth()` with `{ user, loading, refresh, signOut }`

- [ ] **Step 1: Write the auth client**

Create `src/lib/auth.ts`:

```ts
import { API_BASE } from "@/lib/zarinpal";

export interface Address {
  id: string;
  label: string;
  name: string;
  mobile: string;
  province: string;
  city: string;
  address: string;
  postal_code: string;
  created_at: string | null;
}

export interface AuthUser {
  id: string;
  mobile: string;
  name: string;
  default_address_id: string | null;
  addresses: Address[];
  orders_count?: number;
}

export type AddressInput = Omit<Address, "id" | "created_at">;

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; message: string; fields?: Record<string, string> };

async function api<T>(path: string, options: RequestInit = {}): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      ...options,
      credentials: "include",
      headers: {
        Accept: "application/json",
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {}),
      },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.ok === false) {
      return {
        ok: false,
        status: res.status,
        message: json.error || "خطای ارتباط با سرور",
        fields: json.fields,
      };
    }
    return { ok: true, data: json as T };
  } catch {
    return { ok: false, status: 0, message: "اتصال به سرور برقرار نشد." };
  }
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  body: JSON.stringify(body),
});

export const getAuthStatus = () =>
  api<{ enabled: boolean; provider: string | null; smsConfigured: boolean }>("/api/auth/status");

export const requestOtp = (mobile: string) =>
  api<{ expires_in: number; resend_in: number }>("/api/auth/request-otp", json({ mobile }));

export const verifyOtp = (mobile: string, code: string) =>
  api<{ user: AuthUser }>("/api/auth/verify-otp", json({ mobile, code }));

export const logout = () => api<{ ok: true }>("/api/auth/logout", json({}));

export const getMe = () => api<{ user: AuthUser; orders_count: number }>("/api/auth/me");

export const getMyOrders = () =>
  api<{ orders: Array<import("@/lib/orders").TrackedOrder & { id: string }> }>("/api/me/orders");

export const listAddresses = () =>
  api<{ addresses: Address[]; default_address_id: string | null }>("/api/me/addresses");

export const createAddress = (input: AddressInput) => api<{ addresses: Address[] }>("/api/me/addresses", json(input));

export const updateAddress = (id: string, input: AddressInput) =>
  api<{ addresses: Address[] }>(`/api/me/addresses/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });

export const deleteAddress = (id: string) =>
  api<{ addresses: Address[] }>(`/api/me/addresses/${encodeURIComponent(id)}`, { method: "DELETE" });

export const setDefaultAddress = (id: string) =>
  api<{ addresses: Address[]; default_address_id: string }>(
    `/api/me/addresses/${encodeURIComponent(id)}/default`,
    json({}),
  );

export function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/profile/";
  if (raw.includes("://") || raw.includes("\\")) return "/profile/";
  return raw;
}
```

- [ ] **Step 2: Write the AuthContext**

Create `src/contexts/AuthContext.tsx` with:

```tsx
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { getMe, logout, type AuthUser } from "@/lib/auth";

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    const result = await getMe();
    setUser(result.ok ? result.data.user : null);
  }, []);

  useEffect(() => {
    let alive = true;
    getMe().then((result) => {
      if (!alive) return;
      setUser(result.ok ? result.data.user : null);
      setLoading(false);
    });
    return () => { alive = false; };
  }, []);

  const signOut = useCallback(async () => {
    await logout();
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, refresh, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
```

- [ ] **Step 3: Build the login page**

Create `src/pages/Login.tsx`. Required behavior:

- `useSEO({ title: "ورود به حساب | عطر شالیزار", description: "ورود با شماره موبایل و کد پیامکی به حساب عطر شالیزار.", path: "/login", noindex: true })`.
- Use `useAuth()`. If `user` exists, `<Navigate to={safeNext(searchParams.get("next"))} replace />`.
- On mount call `getAuthStatus()`. While loading show a spinner. If `enabled === false` show: «ورود پیامکی هنوز فعال نشده است. فعلاً می‌توانید مهمان خرید کنید یا سفارش را با کد پیگیری ببینید.» and hide the form.
- Step `"mobile"`: input `id="login-mobile"` (`dir="ltr"`, `inputMode="tel"`, maxLength 11), button «دریافت کد». Validate `/^09\d{9}$/` after converting Persian digits. On success switch to `"code"`.
- Step `"code"`: show masked mobile, `<InputOTP maxLength={6} value={code} onChange={setCode} inputMode="numeric" pattern="[0-9]*">` with six `InputOTPSlot index={i}`, button «ورود». Verify with `verifyOtp`. On success `await refresh()` then `navigate(safeNext(...), { replace: true })`.
- Countdown state: 120 seconds to expiry, 60 seconds until «ارسال دوباره» is enabled. Use a `setInterval` cleared on unmount. Resend calls `requestOtp` again and resets both counters.
- Show API `message` in a red paragraph and map `fields` under inputs if present.
- Page shell: `<Navbar />`, gradient section like `TrackOrder`, `<Footer />`.

- [ ] **Step 4: Wire the provider and route**

In `src/App.tsx`:

```tsx
import { AuthProvider } from "@/contexts/AuthContext";
const Login = lazy(() => import("./pages/Login"));
```

Wrap `<TooltipProvider>` (or the router) with `<AuthProvider>` so every page can call `useAuth()`. Add `<Route path="/login" element={<Login />} />` next to `/track`.

- [ ] **Step 5: Add login/account links to the navbar**

Import `useAuth` and add under the existing `/track/` link in both desktop and mobile menus:

```tsx
<Link to={user ? "/profile/" : "/login/"} className="text-foreground hover:text-primary transition-colors">
  {user ? "حساب من" : "ورود"}
</Link>
```

Use `const { user } = useAuth();` inside `Navbar`. In the mobile menu also call `setIsMenuOpen(false)` on click.

- [ ] **Step 6: Verify the build and login flow**

Run: `npm run build`
Expected: build succeeds; `dist/login/index.html` exists after the SPA route task, and the login chunk is emitted.

Manual check (console SMS):
1. Terminal A: `npm run panel` (port 3001, no `SMS_PROVIDER` set → console adapter is used locally).
2. Terminal B: `npm run dev`.
3. Open `http://localhost:8080/login/`, enter a test mobile, click «دریافت کد».
4. Copy `[SMS:console] ... code=......` from terminal A, enter it, confirm redirect to `/profile/` (page can be a stub at this point) and no console errors.

- [ ] **Step 7: Commit**

```bash
git add src/lib/auth.ts src/contexts/AuthContext.tsx src/pages/Login.tsx src/App.tsx src/components/Navbar.tsx
git commit -m "feat(auth): login page, auth context and navbar entry"
```

---

### Task 4: Profile page — orders and addresses

**Files:**
- Create: `src/lib/provinces.ts`
- Create: `src/pages/Profile.tsx`
- Modify: `src/pages/Checkout.tsx` (import `PROVINCES` from the new module, delete the local array)
- Modify: `src/App.tsx` (lazy import + route)

**Interfaces:**
- Consumes: `useAuth`, `getMyOrders`, `createAddress`, `updateAddress`, `deleteAddress`, `setDefaultAddress`, `Address`, `AddressInput`, `TrackedOrder` from `src/lib/orders.ts`, `PROVINCES`.
- Produces: `PROVINCES` const (same list currently in `Checkout.tsx`, lines 16–59) and the `/profile/` page.

- [ ] **Step 1: Extract the province list**

Create `src/lib/provinces.ts` exporting the exact array currently declared in `Checkout.tsx`:

```ts
export const PROVINCES = [
  "آذربایجان شرقی", "آذربایجان غربی", "اردبیل", "اصفهان", "البرز",
  "ایلام", "بوشهر", "تهران", "چهارمحال و بختیاری", "خراسان جنوبی",
  "خراسان رضوی", "خراسان شمالی", "خوزستان", "زنجان", "سمنان",
  "سیستان و بلوچستان", "فارس", "قزوین", "قم", "کردستان", "کرمان",
  "کرمانشاه", "کهگیلویه و بویراحمد", "گلستان", "گیلان", "لرستان",
  "مازندران", "مرکزی", "هرمزگان", "همدان", "یزد",
] as const;
```

In `Checkout.tsx`, remove the local `PROVINCES` declaration and add `import { PROVINCES } from "@/lib/provinces";`.

- [ ] **Step 2: Build the profile page**

Create `src/pages/Profile.tsx` with this behavior:

- SEO: `path: "/profile", noindex: true`, title «حساب من | عطر شالیزار».
- `const { user, loading, signOut, refresh } = useAuth();`
- While `loading` show a centered spinner. If `!user` return `<Navigate to="/login/?next=/profile/" replace />`.
- Header card: `user.name || "مشتری عطر شالیزار"`, `user.mobile` (already masked), button «خروج» calling `signOut()` then `navigate("/")`.
- `Tabs` with two triggers: «سفارش‌های من» and «آدرس‌های من».
- Orders tab: fetch `getMyOrders()` on mount and after `refresh()`. Show loading, error message, and empty state «هنوز سفارشی ثبت نکرده‌اید.» Each order card shows: tracking code (copyable `dir="ltr"`), `status_label`, `priceFmt(amount)`, Persian date, item summary, shipping label, and a link to `/track/?code=<tracking_code>`. Use the same status colors as `TrackOrder`.
- Addresses tab: render `user.addresses` as cards with label, recipient, mobile, province/city, full address, postal code. Actions: «ویرایش», «حذف» (confirm dialog), «پیش‌فرض» (hidden/disabled when already default). «افزودن آدرس» opens a `Dialog`.
- Address form fields: label (optional, placeholder «خانه»), name, mobile (`dir="ltr"`, maxLength 11), province (`PROVINCES` select), city, address textarea, postal code (`dir="ltr"`, maxLength 10). Client-side validation mirrors `Checkout.validateInfo`; show server `fields` under inputs.
- After create/update/delete/default, replace local address state with the API response and call `refresh()` so the navbar and checkout see fresh data.
- Max 5: disable «افزودن آدرس» and show «برای آدرس جدید یکی از آدرس‌ها را حذف کنید.»

- [ ] **Step 3: Add the route**

In `src/App.tsx`:

```tsx
const Profile = lazy(() => import("./pages/Profile"));
...
<Route path="/profile" element={<Profile />} />
```

- [ ] **Step 4: Verify**

Run: `npm run build`
Expected: build succeeds. Then with `npm run panel` + `npm run dev`, log in, add an address, edit it, set default, delete it, and confirm the list and default marker update without a reload.

- [ ] **Step 5: Commit**

```bash
git add src/lib/provinces.ts src/pages/Profile.tsx src/pages/Checkout.tsx src/App.tsx
git commit -m "feat(profile): orders and addresses page"
```

---

### Task 5: Checkout prefill and address saving

**Files:**
- Modify: `src/pages/Checkout.tsx` (imports, auth hook, address selector, save checkbox, `goToPayment`)

**Interfaces:**
- Consumes: `useAuth`, `createAddress`, `Address`, `PROVINCES`, existing `EMPTY_INFO`, `CHECKOUT_DRAFT_KEY`, `normalizeMobile`, `normalizePostalCode`, `validateInfo`.
- Produces: helper `addressToCheckoutInfo(address: Address): CheckoutInfo` in `src/lib/auth.ts` (add there) that maps `name`, `mobile → phone`, `province`, `city`, `address`, `postal_code → postalCode`, and empty `email`/`notes`.

- [ ] **Step 1: Add the mapping helper**

In `src/lib/auth.ts` add:

```ts
export function addressToCheckoutInfo(address: Address) {
  return {
    name: address.name,
    phone: address.mobile,
    province: address.province,
    city: address.city,
    address: address.address,
    postalCode: address.postal_code,
    email: "",
    notes: "",
  };
}
```

- [ ] **Step 2: Wire auth into checkout**

In `Checkout.tsx`:

```tsx
import { useAuth } from "@/contexts/AuthContext";
import { addressToCheckoutInfo, createAddress } from "@/lib/auth";
```

Inside the component:

```tsx
const { user, refresh } = useAuth();
const [saveAddress, setSaveAddress] = useState(true);
const [addressNotice, setAddressNotice] = useState("");
const prefilledRef = useRef(false);

useEffect(() => {
  if (prefilledRef.current || !user) return;
  prefilledRef.current = true;
  let hasDraft = false;
  try { hasDraft = Boolean(localStorage.getItem(CHECKOUT_DRAFT_KEY)); } catch {}
  if (hasDraft) return;
  const def = user.addresses.find((a) => a.id === user.default_address_id) || null;
  if (def) setInfo({ ...EMPTY_INFO, ...addressToCheckoutInfo(def) });
}, [user]);
```

- [ ] **Step 3: Render the selector and checkbox**

At the top of the step-1 `CardContent` (before the name field), add when `user && user.addresses.length > 0`:

```tsx
<div>
  <Label htmlFor="saved-address">آدرس‌های من</Label>
  <select
    id="saved-address"
    value=""
    onChange={(e) => {
      const found = user.addresses.find((a) => a.id === e.target.value);
      if (found) {
        setInfo({ ...EMPTY_INFO, ...addressToCheckoutInfo(found) });
        setErrors({});
      }
    }}
    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
  >
    <option value="">انتخاب از آدرس‌های ذخیره‌شده</option>
    {user.addresses.map((a) => (
      <option key={a.id} value={a.id}>
        {a.label} — {a.city} — {a.address.slice(0, 30)}
      </option>
    ))}
  </select>
</div>
```

After the postal-code field, add when `user`:

```tsx
<label className="flex items-center gap-2 text-sm">
  <input
    type="checkbox"
    className="accent-green-600"
    checked={saveAddress}
    onChange={(e) => setSaveAddress(e.target.checked)}
  />
  این آدرس را در حسابم ذخیره کن
</label>
```

If `addressNotice` is non-empty render it as `text-xs text-muted-foreground`.

- [ ] **Step 4: Save the address when moving to payment**

Replace `goToPayment` with:

```tsx
async function saveAddressToAccount() {
  if (!user || !saveAddress) return;
  const result = await createAddress({
    label: "آدرس خرید",
    name: info.name.trim(),
    mobile: normalizeMobile(info.phone),
    province: info.province,
    city: info.city.trim(),
    address: info.address.trim(),
    postal_code: normalizePostalCode(info.postalCode),
  });
  if (result.ok) {
    setAddressNotice("");
    void refresh();
  } else {
    setAddressNotice(result.message);
  }
}

function goToPayment() {
  if (!validateInfo()) return;
  void saveAddressToAccount();
  setStep(2);
  window.scrollTo({ top: 0, behavior: "smooth" });
}
```

Do not await the save; it must never block payment.

- [ ] **Step 5: Add the post-payment login invitation**

In the `payment === "success"` block of `Checkout.tsx`, after the existing «پیگیری سفارش» / «بازگشت به فروشگاه» buttons, add when `!user`:

```tsx
<p className="text-sm text-muted-foreground mt-4">
  حساب کاربری دارید؟{" "}
  <Link to="/login/?next=/profile/" className="text-primary font-medium hover:underline">
    وارد شوید و همهٔ سفارش‌هایتان را یک‌جا ببینید
  </Link>
</p>
```

Logged-in customers must not see this line. The tracking-code block and the `/track/` link stay unchanged.

- [ ] **Step 6: Verify guest and logged-in flows**

Run: `npm run build`
Expected: build succeeds.

Manual, with `npm run panel` + `npm run dev`:
1. Logged out: `/checkout/` shows no selector and no save checkbox; step 1 → 2 still works.
2. Logged in with a default address: fresh browser storage → checkout fields prefill.
3. Change one field, go back to step 1 and forward: the draft is not overwritten by the default address.
4. Save a new address: it appears in `/profile/`; saving the same one again creates no duplicate.
5. Payment request still reaches Zarinpal (sandbox or production as configured).

- [ ] **Step 7: Commit**

```bash
git add src/lib/auth.ts src/pages/Checkout.tsx
git commit -m "feat(checkout): prefill from saved address and opt-in save"
```

---

### Task 6: Static routes, deployment runbook and production rollout

**Files:**
- Modify: `scripts/generateSpaRoutes.cjs`
- Modify: `deploy/README.md`
- Modify: `docs/superpowers/specs/2026-12-03-customer-auth-profile-design.md` (mark implemented only if needed; otherwise leave)

**Interfaces:**
- Consumes: `writeRoute(route, { title, description, noindex })` already defined at `scripts/generateSpaRoutes.cjs:167`.
- Produces: `dist/login/index.html`, `dist/profile/index.html`, updated build count, and operator instructions.

- [ ] **Step 1: Add the static routes**

After the `/track` `writeRoute`:

```js
writeRoute('/login', {
  title: 'ورود به حساب | عطر شالیزار',
  description: 'ورود با شماره موبایل و کد پیامکی به حساب عطر شالیزار.',
  noindex: true,
});
writeRoute('/profile', {
  title: 'حساب من | عطر شالیزار',
  description: 'سفارش‌ها و آدرس‌های ذخیره‌شدهٔ شما در عطر شالیزار.',
  noindex: true,
});
```

Update the final console line to:

```js
console.log(
  `✅ SPA routes generated: ${9 + categoryPages.length + products.length + blogPosts.length} pages ` +
    `(static 4 + 5 transactional + ${categoryPages.length} categories + ${products.length} products + ${blogPosts.length} posts)`,
);
```

- [ ] **Step 2: Verify the build output**

Run: `npm run build`
Expected: ends with `✅ SPA routes generated: 26 pages ...` (24 current + 2). Confirm `dist/login/index.html` and `dist/profile/index.html` exist and contain `noindex`.

- [ ] **Step 3: Update the deployment runbook**

In `deploy/README.md`, add a section «ورود مشتری با پیامک» containing:

- cPanel → Setup Node.js App → Environment Variables:
  - `SMS_PROVIDER=kavenegar`
  - `KAVENEGAR_API_KEY=<key>`
  - `KAVENEGAR_OTP_TEMPLATE=<approved template name>`
  - `AUTH_COOKIE_DOMAIN=.atre-shalizar.ir`
- Restart the app.
- Check `GET https://api.atre-shalizar.ir/api/auth/status` returns `enabled: true`.
- Test real login with the shop mobile.
- Note that `SMS_PROVIDER=console` is refused on Passenger, so login stays disabled (not broken) until the Kavenegar key and template exist.
- Note that `users.json`, `sessions.json` and `otp.json` live in `panel/data/` and are never web-accessible.
- Reminder: deploy `panel/server.cjs` via Fileman and restart; frontend via the existing GitHub Actions FTP deploy.

- [ ] **Step 4: Deploy server and frontend**

```bash
node C:\Users\m.h\AppData\Local\Temp\opencode\upload-panel.mjs
```

Then commit and push so the GitHub Actions FTP deploy publishes the new static routes and bundles. Wait for the workflow to finish.

- [ ] **Step 5: Production verification**

Run these checks after the app restarts:

```bash
curl.exe -s https://api.atre-shalizar.ir/api/health
curl.exe -s https://api.atre-shalizar.ir/api/auth/status
curl.exe -s -o NUL -w "%{http_code}\n" https://atre-shalizar.ir/login/
curl.exe -s -o NUL -w "%{http_code}\n" https://atre-shalizar.ir/profile/
```

Expected: health `ok`, status `enabled` matching whether Kavenegar env is set, and both pages `200`. Confirm `/login/` shows the disabled notice when SMS is not configured. After the owner provides the Kavenegar key, repeat the real OTP login and verify the `59779115` order appears for `09015137562`.

- [ ] **Step 6: Commit**

```bash
git add scripts/generateSpaRoutes.cjs deploy/README.md
git commit -m "feat(auth): static login/profile routes and deployment runbook"
```

---

## Self-Review

**Spec coverage:** OTP login (Task 1), auto-link prior orders by verified mobile (read-time match in Task 1/2), display name derived from the newest order (Task 1 `displayNameFor`), profile orders and addresses (Task 4), checkout prefill, opt-in save and post-payment login invitation (Task 5), navbar and routes (Tasks 3/4/6), graceful disabled SMS (Tasks 1/3/6), deployment (Task 6). Non-goals are not implemented.

**Step scan:** Each task has one independently testable deliverable (API tests or a build + browser flow). No TBD steps; server steps name exact functions and routes; frontend steps name exact files, labels and handlers.

**Type consistency:** `AuthUser`/`Address`/`AddressInput` are defined once in `src/lib/auth.ts` and consumed by the context, profile and checkout. `addressToCheckoutInfo` maps `postal_code → postalCode`, matching `CheckoutInfo`. Server address field names (`postal_code`) match the client type. `publicOrderView` keeps `tracking_code` and `status_label` used by `TrackedOrder`.

**Review Focus tests:** Guest checkout (Task 5 manual step 1), disabled SMS (Task 1 API test + Task 6 production check), cross-subdomain cookie (Task 1 cookie tests + Task 6), address cap/duplicate (Task 2 test + Task 5 manual step 4), IDOR/leak (Task 2 owner test), expired session redirect (Task 4 redirect rule).
