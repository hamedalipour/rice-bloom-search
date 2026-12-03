# Customer Login & Profile (Email OTP) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline) or superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add optional email-OTP customer login with a profile showing the customer's orders, saved addresses, and a way to claim old orders by tracking code + mobile — while guest checkout and `/track/` keep working unchanged.

**Architecture:** Extend the existing single-file Express API (`panel/server.cjs`) with file-backed users, sessions, OTPs and a small dependency-free SMTP client. Identity is the normalized email. Orders are visible when `customer.email` matches the account email or when the customer claims them with tracking code + mobile. The React SPA gets `AuthContext`, `/login/` and `/profile/`, and opt-in checkout prefill.

**Tech Stack:** Node 22 + Express 4 + JSON files + `node:net`/`node:tls`, React 18 + Vite + React Router + shadcn/ui (`input-otp`, `tabs`, `dialog`, `select`, `checkbox`), Node's built-in `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-03-customer-auth-profile-design.md`

## Global Constraints

- **No new npm dependencies.** SMTP is a small `node:net`/`node:tls` client inside `panel/server.cjs`.
- No database. Persist only under `panel/data/` (override with `PANEL_DATA_DIR` for tests).
- Guest checkout and `/track/` must keep working; login is optional.
- Profile scope is only orders, addresses and claiming old orders. No wallet, favorites, reviews, password or social login.
- Identity is `normalizeEmail(email)` (trim + lowercase); every email is normalized before storage or matching.
- Session cookie: `atre_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=2592000`, `Secure` when `IS_PRODUCTION` or any `PASSENGER_*` env is set, `Domain` from `AUTH_COOKIE_DOMAIN` (production default `.atre-shalizar.ir`).
- OTP: 6 digits, 10-minute lifetime, max 5 verify attempts, 60-second resend, max 10 sends/day/email.
- Max 5 addresses per user. First address becomes default. Deleting the default promotes the newest remaining address, else `null`.
- Order visibility: `normalizeEmail(order.customer.email) === user.email` OR `order.id` in `user.claimed_orders`.
- Claim requires the order's `customer.mobile` to equal the supplied mobile; an order whose email belongs to another account cannot be claimed; one order belongs to at most one account.
- Order and address API responses must never expose `customer.address` or `customer.email`; `/api/auth/me` returns the owner's own full email.
- `isPublicApi` includes `/api/auth/*` and `/api/me/*`; admin panel, Basic Auth, uploads and all other routes stay untouched.
- All user-facing copy is Persian. Static SPA routes use trailing slashes and `noindex` for `/login/` and `/profile/`.

## Review Focus

- A guest checking out with no account sees no login requirement, no address selector and no "save address" control.
- With email unconfigured or `MAIL_PROVIDER=console` on Passenger, `/login/` shows a calm "not active yet" message and never a 500 or a hanging spinner.
- The session cookie survives the `atre-shalizar.ir` → `api.atre-shalizar.ir` hop; logout clears it and `/api/auth/me` then returns 401.
- Order A can never be seen by account B (email mismatch and no claim), and `claim` refuses an order whose email belongs to another account.
- Saving an address at the 5-address cap or saving a duplicate must not block payment; the customer gets one short notice.
- Opening `/profile/` with an expired session redirects to `/login/?next=/profile/`, not a blank page.

---

### Task 1: Server email-OTP auth, sessions and SMTP mailer

**Files:**
- Modify: `panel/server.cjs` (config block after `ALLOWED_ORIGINS`; helpers after `safeEqual`; routes after `/api/notify/status`)
- Modify: `panel/test/helpers.cjs` (created in the SMS round; rewrite for email console)
- Modify: `panel/test/auth.test.cjs` (rewrite for email)
- Change: `ORDERS_FILE` from the hard-coded `panel/data` path to `path.join(DATA_DIR, 'orders.json')`

**Interfaces:**
- Consumes: `cleanText`, `ALLOWED_ORIGINS`, `IS_PRODUCTION`, `ADMIN_PASS`, `ZARINPAL_MERCHANT_ID`, `rateLimit`, `safeEqual`, `readJsonOrders`, `crypto`, `fs`, `path`.
- Produces:
  - `DATA_DIR`, `USERS_FILE`, `SESSIONS_FILE`, `OTP_FILE`
  - `normalizeEmail(value)`, `isValidEmail(value)`, `maskEmail(email)`
  - `readJsonFile`, `writeJsonFile`, `withFileLock`, `updateJsonFile`
  - `parseCookies`, `serializeCookie`, `setSessionCookie`, `clearSessionCookie`
  - `createSession(userId)`, `sessionFromRequest(req)`, `requireCustomer(req,res,next)`
  - `visibleOrdersFor(user)`, `displayNameFor(user)`
  - `sendMail({to, subject, text})`, `sendOtpEmail(email, code)`
  - Routes: `GET /api/auth/status`, `POST /api/auth/request-otp`, `POST /api/auth/verify-otp`, `POST /api/auth/logout`, `GET /api/auth/me`

- [ ] **Step 1: Rewrite the failing API tests**

Replace `panel/test/helpers.cjs` with:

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
      MAIL_PROVIDER: 'console',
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
  const jar = new Map();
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

module.exports = { startServer, makeClient, sleep };
```

Replace `panel/test/auth.test.cjs` with:

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { startServer, makeClient, sleep } = require('./helpers.cjs');

let srv;

test.before(async () => { srv = await startServer({ port: 3911 }); });
test.after(async () => { await srv.stop(); });

function lastCode(logs) {
  const matches = logs.match(/\[MAIL:console\]\s+to=\S+\s+code=(\d{6})/g);
  assert.ok(matches && matches.length > 0, 'console mail line missing');
  return matches[matches.length - 1].match(/code=(\d{6})/)[1];
}

test('status reports console email enabled', async () => {
  const client = makeClient(srv.base);
  const r = await client.req('/api/auth/status');
  assert.equal(r.status, 200);
  assert.equal(r.json.enabled, true);
  assert.equal(r.json.provider, 'console');
});

test('request OTP, reject wrong code, verify correct code, then read me', async () => {
  const client = makeClient(srv.base);
  const email = 'alice@example.com';

  const requested = await client.req('/api/auth/request-otp', { method: 'POST', body: { email } });
  assert.equal(requested.status, 200);
  const code = lastCode(srv.logs());

  const bad = await client.req('/api/auth/verify-otp', {
    method: 'POST',
    body: { email, code: code === '000000' ? '111111' : '000000' },
  });
  assert.equal(bad.status, 400);

  const ok = await client.req('/api/auth/verify-otp', { method: 'POST', body: { email, code } });
  assert.equal(ok.status, 200);
  assert.ok(ok.cookies.atre_session, 'session cookie missing');

  const me = await client.req('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.user.email, email);
  assert.ok(Array.isArray(me.json.user.addresses));
  assert.ok(Array.isArray(me.json.user.claimed_orders));
});

test('me without a cookie is 401 and logout clears the session', async () => {
  const guest = makeClient(srv.base);
  assert.equal((await guest.req('/api/auth/me')).status, 401);

  const client = makeClient(srv.base);
  const email = 'bob@example.com';
  await client.req('/api/auth/request-otp', { method: 'POST', body: { email } });
  const code = lastCode(srv.logs());
  await client.req('/api/auth/verify-otp', { method: 'POST', body: { email, code } });
  assert.equal((await client.req('/api/auth/me')).status, 200);

  const out = await client.req('/api/auth/logout', { method: 'POST', body: {} });
  assert.equal(out.status, 200);
  assert.equal((await client.req('/api/auth/me')).status, 401);
});

test('invalid email, non-JSON body and evil origin fail safely', async () => {
  const client = makeClient(srv.base);
  assert.equal(
    (await client.req('/api/auth/request-otp', { method: 'POST', body: { email: 'not-an-email' } })).status,
    400,
  );

  const text = await client.req('/api/auth/request-otp', {
    method: 'POST',
    body: { email: 'carol@example.com' },
    headers: { 'Content-Type': 'text/plain' },
  });
  assert.equal(text.status, 415);

  const evil = await client.req('/api/auth/request-otp', {
    method: 'POST',
    body: { email: 'carol@example.com' },
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(evil.status, 403);
});

test('unconfigured SMTP disables login instead of crashing', async () => {
  const off = await startServer({
    port: 3912,
    env: {
      MAIL_PROVIDER: 'smtp',
      SMTP_HOST: '',
      SMTP_USER: '',
      SMTP_PASS: '',
      MAIL_FROM: '',
    },
  });
  try {
    const c = makeClient(off.base);
    const status = await c.req('/api/auth/status');
    assert.equal(status.json.enabled, false);
    assert.equal(
      (await c.req('/api/auth/request-otp', { method: 'POST', body: { email: 'dave@example.com' } })).status,
      503,
    );
  } finally {
    await off.stop();
  }
});

function startFakeSmtp() {
  return new Promise((resolve) => {
    const received = [];
    const server = net.createServer((socket) => {
      socket.setEncoding('utf8');
      socket.write('220 fake ESMTP\r\n');
      let dataMode = false;
      let buffer = '';
      let message = '';
      socket.on('data', (chunk) => {
        buffer += chunk;
        for (;;) {
          const idx = buffer.indexOf('\r\n');
          if (idx < 0) break;
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (dataMode) {
            if (line === '.') {
              dataMode = false;
              received.push(message);
              message = '';
              socket.write('250 queued\r\n');
            } else {
              message += line + '\r\n';
            }
            continue;
          }
          if (/^EHLO/i.test(line)) socket.write('250-fake\r\n250 OK\r\n');
          else if (/^MAIL FROM/i.test(line)) socket.write('250 OK\r\n');
          else if (/^RCPT TO/i.test(line)) socket.write('250 OK\r\n');
          else if (/^DATA/i.test(line)) { dataMode = true; socket.write('354 go\r\n'); }
          else if (/^QUIT/i.test(line)) { socket.write('221 bye\r\n'); socket.end(); }
          else socket.write('250 OK\r\n');
        }
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, received }));
  });
}

test('SMTP path sends a real base64 email containing the code', async () => {
  const fake = await startFakeSmtp();
  const server = await startServer({
    port: 3914,
    env: {
      MAIL_PROVIDER: 'smtp',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(fake.port),
      SMTP_SECURE: 'false',
      SMTP_USER: '',
      SMTP_PASS: '',
      MAIL_FROM: 'no-reply@atre-shalizar.ir',
    },
  });
  try {
    const client = makeClient(server.base);
    const r = await client.req('/api/auth/request-otp', {
      method: 'POST',
      body: { email: 'smtp@example.com' },
    });
    assert.equal(r.status, 200);

    for (let i = 0; i < 60 && fake.received.length === 0; i += 1) await sleep(50);
    assert.ok(fake.received.length > 0, 'SMTP server received nothing');

    const raw = fake.received[0];
    const split = raw.indexOf('\r\n\r\n');
    assert.ok(split > 0, 'email has no body');
    const body = Buffer.from(raw.slice(split + 4).replace(/\r\n/g, ''), 'base64').toString('utf8');
    assert.match(body, /\d{6}/);
  } finally {
    await server.stop();
    fake.server.close();
  }
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --test panel/test/auth.test.cjs`
Expected: FAIL because auth routes are still behind Basic Auth (`401`) and no mailer exists.

- [ ] **Step 3: Add config, file helpers, email/SMTP and session helpers**

After the `ALLOWED_ORIGINS` block (which ends around line 102):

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

const SMTP_HOST = (process.env.SMTP_HOST || '').trim();
const SMTP_PORT = Number(process.env.SMTP_PORT) || 465;
const SMTP_SECURE =
  String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' ||
  (!process.env.SMTP_SECURE && SMTP_PORT === 465);
const SMTP_USER = (process.env.SMTP_USER || '').trim();
const SMTP_PASS = process.env.SMTP_PASS || '';
const SMTP_HELO = (process.env.SMTP_HELO || 'atre-shalizar.ir').trim();
const MAIL_FROM = (process.env.MAIL_FROM || SMTP_USER || '').trim();
const MAIL_PROVIDER = (process.env.MAIL_PROVIDER || '').trim().toLowerCase();
const MAIL_CONSOLE_ALLOWED =
  !IS_PRODUCTION &&
  !process.env.PASSENGER_APP_ENV &&
  !process.env.PASSENGER_BASE_URI;
const MAIL_CONFIGURED =
  MAIL_PROVIDER === 'console'
    ? MAIL_CONSOLE_ALLOWED
    : Boolean(SMTP_HOST && MAIL_FROM);
const MAIL_PROVIDER_LABEL =
  MAIL_PROVIDER === 'console' && MAIL_CONSOLE_ALLOWED
    ? 'console'
    : SMTP_HOST && MAIL_FROM
      ? 'smtp'
      : null;
```

Change the existing order constant (line ~780) to:

```js
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
```

Keep the existing `ORDERS_DIR` creation logic as-is.

Add helpers after `safeEqual` (line ~368):

```js
function normalizeEmail(value) {
  return String(value == null ? '' : value).trim().toLowerCase().slice(0, 254);
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeEmail(value));
}

function maskEmail(email) {
  const value = normalizeEmail(email);
  const at = value.indexOf('@');
  if (at < 1) return '';
  return `${value.slice(0, 1)}***${value.slice(at)}`;
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function hashOtp(email, code) {
  return sha256Hex(`${AUTH_SECRET}:${email}:${code}`);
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
  JSON.parse(serialized);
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
  res.append('Set-Cookie', serializeCookie(AUTH_COOKIE_NAME, token, {
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
    domain: AUTH_COOKIE_DOMAIN || undefined,
    secure: COOKIE_SECURE,
  }));
}

function clearSessionCookie(res) {
  res.append('Set-Cookie', serializeCookie(AUTH_COOKIE_NAME, '', {
    maxAge: 0,
    domain: AUTH_COOKIE_DOMAIN || undefined,
    secure: COOKIE_SECURE,
  }));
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
    if (!ctx) return res.status(401).json({ ok: false, error: 'برای دیدن این بخش وارد شوید.' });
    req.customer = ctx.user;
    req.session = ctx.session;
    return next();
  } catch (e) {
    return next(e);
  }
}

function visibleOrdersFor(user) {
  const claimed = new Set((user.claimed_orders || []).map((c) => c.order_id));
  return readJsonOrders().filter((order) => {
    if (claimed.has(order.id)) return true;
    const email = normalizeEmail((order.customer || {}).email);
    return Boolean(email) && email === user.email;
  });
}

function displayNameFor(user) {
  const newest = visibleOrdersFor(user)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
  return (
    cleanText((newest && newest.customer && newest.customer.name) || user.name || '', 100) ||
    'مشتری عطر شالیزار'
  );
}

// ---- SMTP کوچک و بدون وابستگی: net/tls + EHLO/STARTTLS/AUTH LOGIN/DATA ----
function smtpDialogue(socket) {
  let buffer = '';
  let failure = null;
  const waiters = [];

  const flush = () => {
    while (waiters.length) {
      const idx = buffer.indexOf('\r\n');
      if (idx < 0) break;
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      waiters.shift().resolve(line);
    }
    if (failure) {
      while (waiters.length) waiters.shift().reject(failure);
    }
  };

  const onData = (chunk) => { buffer += chunk.toString('utf8'); flush(); };
  const onError = (err) => { failure = failure || err; flush(); };
  const onClose = () => { failure = failure || new Error('اتصال SMTP بسته شد.'); flush(); };
  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);

  const readLine = () => {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      waiters.push({ resolve, reject });
      flush();
    });
  };

  const readReply = async () => {
    const lines = [];
    for (;;) {
      const line = await readLine();
      lines.push(line);
      if (line.length < 4 || line[3] === ' ') break;
    }
    const last = lines[lines.length - 1] || '';
    return { code: Number(last.slice(0, 3)) || 0, text: lines.join('\n') };
  };

  const send = (line) => socket.write(`${line}\r\n`);

  const detach = () => {
    socket.removeListener('data', onData);
    socket.removeListener('error', onError);
    socket.removeListener('close', onClose);
  };

  return { readReply, send, detach };
}

function connectSmtp() {
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    const socket = SMTP_SECURE
      ? tls.connect({ host: SMTP_HOST, port: SMTP_PORT, servername: SMTP_HOST }, () => {
          socket.removeListener('error', onError);
          resolve(socket);
        })
      : net.connect({ host: SMTP_HOST, port: SMTP_PORT }, () => {
          socket.removeListener('error', onError);
          resolve(socket);
        });
    socket.once('error', onError);
    socket.setTimeout(15000, () => socket.destroy(new Error('زمان ارسال ایمیل تمام شد.')));
  });
}

function startTls(socket) {
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    const secure = tls.connect({ socket, servername: SMTP_HOST }, () => {
      secure.removeListener('error', onError);
      resolve(secure);
    });
    secure.once('error', onError);
    secure.setTimeout(15000, () => secure.destroy(new Error('زمان ارسال ایمیل تمام شد.')));
  });
}

function mailboxOf(value) {
  const match = String(value).match(/<([^>]+)>/);
  return (match ? match[1] : String(value)).trim();
}

function formatFromHeader(value) {
  const match = String(value).match(/^(.*)<([^>]+)>$/);
  if (!match) return `<${String(value).trim()}>`;
  const name = match[1].trim().replace(/^"|"$/g, '');
  const mailbox = match[2].trim();
  if (!name) return `<${mailbox}>`;
  return `=?UTF-8?B?${Buffer.from(name, 'utf8').toString('base64')}?= <${mailbox}>`;
}

function buildMailMessage({ to, subject, text }) {
  const body = Buffer.from(String(text), 'utf8')
    .toString('base64')
    .replace(/(.{76})/g, '$1\r\n');
  return [
    `From: ${formatFromHeader(MAIL_FROM)}`,
    `To: <${to}>`,
    `Subject: =?UTF-8?B?${Buffer.from(String(subject), 'utf8').toString('base64')}?=`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@atre-shalizar.ir>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n');
}

async function sendMail({ to, subject, text }) {
  if (!MAIL_CONFIGURED) throw new Error('سرویس ایمیل تنظیم نشده است');
  let socket = await connectSmtp();
  let dialog = smtpDialogue(socket);
  try {
    let reply = await dialog.readReply();
    if (reply.code !== 220) throw new Error(`SMTP greeting ${reply.code}`);

    dialog.send(`EHLO ${SMTP_HELO}`);
    reply = await dialog.readReply();
    if (reply.code !== 250) throw new Error(`SMTP EHLO ${reply.code}`);

    if (!SMTP_SECURE && /STARTTLS/i.test(reply.text)) {
      dialog.send('STARTTLS');
      reply = await dialog.readReply();
      if (reply.code !== 220) throw new Error(`SMTP STARTTLS ${reply.code}`);
      dialog.detach();
      socket = await startTls(socket);
      dialog = smtpDialogue(socket);
      dialog.send(`EHLO ${SMTP_HELO}`);
      reply = await dialog.readReply();
      if (reply.code !== 250) throw new Error(`SMTP EHLO ${reply.code}`);
    }

    if (SMTP_USER && SMTP_PASS) {
      dialog.send('AUTH LOGIN');
      reply = await dialog.readReply();
      if (reply.code !== 334) throw new Error(`SMTP AUTH ${reply.code}`);
      dialog.send(Buffer.from(SMTP_USER, 'utf8').toString('base64'));
      reply = await dialog.readReply();
      if (reply.code !== 334) throw new Error(`SMTP AUTH user ${reply.code}`);
      dialog.send(Buffer.from(SMTP_PASS, 'utf8').toString('base64'));
      reply = await dialog.readReply();
      if (reply.code !== 235) throw new Error(`SMTP AUTH pass ${reply.code}`);
    }

    dialog.send(`MAIL FROM:<${mailboxOf(MAIL_FROM)}>`);
    reply = await dialog.readReply();
    if (reply.code !== 250) throw new Error(`SMTP MAIL FROM ${reply.code}`);

    dialog.send(`RCPT TO:<${to}>`);
    reply = await dialog.readReply();
    if (reply.code !== 250 && reply.code !== 251) throw new Error(`SMTP RCPT ${reply.code}`);

    dialog.send('DATA');
    reply = await dialog.readReply();
    if (reply.code !== 354) throw new Error(`SMTP DATA ${reply.code}`);

    dialog.send(buildMailMessage({ to, subject, text }));
    dialog.send('.');
    reply = await dialog.readReply();
    if (reply.code !== 250) throw new Error(`SMTP send ${reply.code}`);

    dialog.send('QUIT');
  } finally {
    dialog.detach();
    socket.destroy();
  }
}

async function sendOtpEmail(email, code) {
  if (MAIL_PROVIDER === 'console' && MAIL_CONSOLE_ALLOWED) {
    console.log(`[MAIL:console] to=${email} code=${code}`);
    return;
  }
  if (MAIL_CONFIGURED) {
    await sendMail({
      to: email,
      subject: 'کد ورود به عطر شالیزار',
      text:
        `کد ورود شما به عطر شالیزار: ${code}\n` +
        'این کد ۱۰ دقیقه اعتبار دارد. اگر شما درخواست نداده‌اید، این ایمیل را نادیده بگیرید.',
    });
    return;
  }
  throw new Error('سرویس ایمیل تنظیم نشده است');
}
```

At the top of `panel/server.cjs`, add `net` and `tls` next to the existing `crypto` import:

```js
const net = require('net');
const tls = require('tls');
```

- [ ] **Step 4: Add auth routes and open them past Basic Auth**

In `isPublicApi`, add:

```js
req.path.startsWith('/api/auth/') ||
req.path.startsWith('/api/me/')
```

Add `credentials: true` to the existing `cors({ ... })` options (keep the origin callback).

Add these routes immediately before `// ---- وضعیت کانال‌های اطلاع‌رسانی ----`:

```js
// ---- ورود مشتری با کد یکبارمصرف ایمیل ----
const OTP_TTL_MS = 10 * 60 * 1000;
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
    enabled: MAIL_CONFIGURED,
    provider: MAIL_CONFIGURED ? MAIL_PROVIDER_LABEL : null,
    mailConfigured: MAIL_CONFIGURED,
  });
});

app.post('/api/auth/request-otp', authIpLimit, trustedOrigin, jsonBodyOnly, async (req, res) => {
  try {
    const email = normalizeEmail((req.body || {}).email);
    if (!isValidEmail(email)) {
      return res.status(400).json({ ok: false, error: 'ایمیل معتبر نیست.' });
    }
    if (!MAIL_CONFIGURED) {
      return res.status(503).json({ ok: false, error: 'ورود ایمیلی هنوز فعال نشده است.' });
    }

    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const existing = readJsonFile(OTP_FILE, {})[email];
    if (existing && existing.sent_at && now - Date.parse(existing.sent_at) < OTP_RESEND_MS) {
      return res.status(429).json({ ok: false, error: 'کد قبلی همین الان ارسال شده؛ کمی بعد دوباره تلاش کنید.' });
    }
    if (existing && existing.day === today && Number(existing.day_count || 0) >= OTP_MAX_PER_DAY) {
      return res.status(429).json({ ok: false, error: 'تعداد درخواست کد امروز زیاد بود؛ فردا دوباره تلاش کنید.' });
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const record = {
      code_hash: hashOtp(email, code),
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
      store[email] = record;
    });

    try {
      await sendOtpEmail(email, code);
    } catch (e) {
      await updateJsonFile(OTP_FILE, {}, (store) => { delete store[email]; });
      return res.status(502).json({ ok: false, error: 'ارسال ایمیل ناموفق بود؛ دوباره تلاش کنید.' });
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
    const email = normalizeEmail((req.body || {}).email);
    const code = String((req.body || {}).code || '').replace(/\D/g, '').slice(0, 6);
    if (!isValidEmail(email) || code.length !== 6) {
      return res.status(400).json({ ok: false, error: 'کد ورود نامعتبر یا منقضی شده است.' });
    }

    const store = readJsonFile(OTP_FILE, {});
    const record = store[email];
    if (!record || Date.parse(record.expires_at) <= Date.now()) {
      return res.status(400).json({ ok: false, error: 'کد ورود نامعتبر یا منقضی شده است.' });
    }
    if (Number(record.attempts || 0) >= OTP_MAX_ATTEMPTS) {
      await updateJsonFile(OTP_FILE, {}, (s) => { delete s[email]; });
      return res.status(429).json({ ok: false, error: 'تعداد تلاش زیاد بود؛ کد تازه بگیرید.' });
    }

    await updateJsonFile(OTP_FILE, {}, (s) => {
      if (s[email]) s[email].attempts = Number(s[email].attempts || 0) + 1;
    });

    if (!safeEqual(record.code_hash, hashOtp(email, code))) {
      return res.status(400).json({ ok: false, error: 'کد ورود نامعتبر یا منقضی شده است.' });
    }

    await updateJsonFile(OTP_FILE, {}, (s) => { delete s[email]; });

    const nowIso = new Date().toISOString();
    const user = await updateJsonFile(USERS_FILE, [], (users) => {
      let found = users.find((u) => u.email === email);
      if (found) {
        found.last_login_at = nowIso;
        found.email_verified_at = found.email_verified_at || nowIso;
        return found;
      }
      const newest = readJsonOrders()
        .filter((o) => normalizeEmail((o.customer || {}).email) === email)
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
      found = {
        id: crypto.randomUUID(),
        email,
        email_verified_at: nowIso,
        name: cleanText((newest && newest.customer && newest.customer.name) || '', 100),
        created_at: nowIso,
        last_login_at: nowIso,
        default_address_id: null,
        addresses: [],
        claimed_orders: [],
      };
      users.push(found);
      return found;
    });

    const token = await createSession(user.id);
    setSessionCookie(res, token);
    return res.json({ ok: true, user: { id: user.id, email: user.email, name: displayNameFor(user) } });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'خطا در تایید کد ورود.' });
  }
});

app.post('/api/auth/logout', trustedOrigin, async (req, res) => {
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
  const orders = visibleOrdersFor(req.customer).filter((o) =>
    ['paid', 'pending'].includes(o.status),
  );
  return res.json({
    ok: true,
    user: {
      id: req.customer.id,
      email: req.customer.email,
      email_masked: maskEmail(req.customer.email),
      name: displayNameFor(req.customer),
      default_address_id: req.customer.default_address_id || null,
      addresses: Array.isArray(req.customer.addresses) ? req.customer.addresses : [],
      claimed_orders: Array.isArray(req.customer.claimed_orders) ? req.customer.claimed_orders : [],
    },
    orders_count: orders.length,
  });
});
```

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `node --test panel/test/auth.test.cjs`
Expected: all tests PASS. Then `node --check panel/server.cjs` with no output.

- [ ] **Step 6: Commit**

```bash
git add panel/server.cjs panel/test/helpers.cjs panel/test/auth.test.cjs
git commit -m "feat(auth): email OTP login, file-backed sessions and SMTP mailer"
```

---

### Task 2: Profile API — my orders, claiming old orders and addresses

**Files:**
- Modify: `panel/server.cjs` (address helpers after `publicOrderView`; routes after `/api/auth/me`)
- Create: `panel/test/profile.test.cjs`

**Interfaces:**
- Consumes: `requireCustomer`, `visibleOrdersFor`, `updateJsonFile`, `USERS_FILE`, `readJsonOrders`, `publicOrderView`, `normalizeEmail`, `normalizeMobile`, `normalizePostalCode`, `cleanText`, `crypto.randomUUID`.
- Produces:
  - `publicAddress(address)`
  - `validateAddressInput(body)`
  - `sameAddress(a, b)`
  - Routes: `GET /api/me/orders`, `POST /api/me/orders/claim`, `GET /api/me/addresses`, `POST /api/me/addresses`, `PUT /api/me/addresses/:id`, `DELETE /api/me/addresses/:id`, `POST /api/me/addresses/:id/default`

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
const EMAIL_A = 'owner-a@example.com';
const EMAIL_B = 'owner-b@example.com';
let srv;

function order(id, { email, mobile, name, status = 'paid', tracking }) {
  return {
    id,
    created_at: '2026-12-01T10:00:00.000Z',
    status,
    fulfillment_status: 'shipped',
    amount: 100000,
    tracking_code: tracking,
    ref_id: '999',
    customer: {
      name,
      email,
      mobile,
      province: 'گیلان',
      city: 'لاهیجان',
      address: 'خیابان اصلی، پلاک ۱۲، واحد ۳',
      postal_code: '1234567890',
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
        JSON.stringify(
          [
            order('o1', { email: EMAIL_A, mobile: A, name: 'علی الف', tracking: '11111111' }),
            order('o2', { email: EMAIL_B, mobile: B, name: 'بتا', tracking: '22222222' }),
            order('o3', { email: '', mobile: A, name: 'علی الف', tracking: '33333333' }),
            order('o4', { email: EMAIL_B, mobile: A, name: 'بتا', tracking: '44444444' }),
            order('o5', { email: EMAIL_A, mobile: A, name: 'علی الف', status: 'failed', tracking: '55555555' }),
            order('o6', { email: EMAIL_A, mobile: A, name: 'علی الف', status: 'pending', tracking: '66666666' }),
          ],
          null,
          2,
        ),
      );
    },
  });
});
test.after(async () => { await srv.stop(); });

const sessions = new Map();
async function login(email) {
  if (sessions.has(email)) return sessions.get(email);
  const client = makeClient(srv.base);
  await client.req('/api/auth/request-otp', { method: 'POST', body: { email } });
  const matches = srv.logs().match(/\[MAIL:console\]\s+to=\S+\s+code=(\d{6})/g);
  const code = matches[matches.length - 1].match(/code=(\d{6})/)[1];
  const res = await client.req('/api/auth/verify-otp', { method: 'POST', body: { email, code } });
  assert.equal(res.status, 200);
  sessions.set(email, client);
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

test('email-matched orders, hidden failed orders and no address/email leak', async () => {
  const client = await login(EMAIL_A);
  const r = await client.req('/api/me/orders');
  assert.equal(r.status, 200);
  assert.equal(r.json.orders.length, 2);
  const codes = r.json.orders.map((o) => o.tracking_code).sort();
  assert.deepEqual(codes, ['11111111', '66666666']);
  assert.equal(r.json.orders[0].customer.address, undefined);
  assert.equal(r.json.orders[0].customer.email, undefined);
  assert.equal(r.json.orders[0].customer.mobile, '0912***1111');
});

test('claim an email-less order once; reject mismatched mobile and other-owner email', async () => {
  const client = await login(EMAIL_A);

  const wrong = await client.req('/api/me/orders/claim', {
    method: 'POST',
    body: { tracking_code: '33333333', mobile: B },
  });
  assert.equal(wrong.status, 404);

  const claimed = await client.req('/api/me/orders/claim', {
    method: 'POST',
    body: { tracking_code: '33333333', mobile: A },
  });
  assert.equal(claimed.status, 200);

  const again = await client.req('/api/me/orders/claim', {
    method: 'POST',
    body: { tracking_code: '33333333', mobile: A },
  });
  assert.equal(again.status, 200);
  assert.equal(again.json.already, true);

  const after = await client.req('/api/me/orders');
  assert.equal(after.json.orders.length, 3);

  const foreignEmail = await client.req('/api/me/orders/claim', {
    method: 'POST',
    body: { tracking_code: '44444444', mobile: A },
  });
  assert.equal(foreignEmail.status, 404);

  const other = await login(EMAIL_B);
  const taken = await other.req('/api/me/orders/claim', {
    method: 'POST',
    body: { tracking_code: '33333333', mobile: A },
  });
  assert.equal(taken.status, 409);
});

test('user B sees only their own orders', async () => {
  const client = await login(EMAIL_B);
  const r = await client.req('/api/me/orders');
  assert.equal(r.status, 200);
  assert.equal(r.json.orders.length, 2);
  assert.deepEqual(r.json.orders.map((o) => o.tracking_code).sort(), ['22222222', '44444444']);
});

test('address CRUD, default lifecycle, dedupe and five-address cap', async () => {
  const client = await login(EMAIL_A);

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

  const invalid = await client.req('/api/me/addresses', {
    method: 'POST',
    body: address({ postal_code: '12' }),
  });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.json.fields.postal_code);

  const removed = await client.req(`/api/me/addresses/${firstId}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.addresses.length, 4);
  assert.notEqual(removed.json.default_address_id, firstId);
  assert.ok(removed.json.default_address_id);

  const other = await login(EMAIL_B);
  assert.equal((await other.req(`/api/me/addresses/${firstId}`, { method: 'DELETE' })).status, 404);
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --test panel/test/profile.test.cjs`
Expected: FAIL with 404 on `/api/me/orders`.

- [ ] **Step 3: Add address helpers after `publicOrderView`**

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

- [ ] **Step 4: Add the `/api/me/*` routes after `/api/auth/me`**

```js
const claimRateLimit = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  message: 'تعداد تلاش زیاد بود؛ چند دقیقه بعد دوباره امتحان کنید.',
});

app.get('/api/me/orders', requireCustomer, (req, res) => {
  const orders = visibleOrdersFor(req.customer)
    .filter((o) => ['paid', 'pending'].includes(o.status))
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .map((o) => ({ id: o.id, ...publicOrderView(o) }));
  return res.json({ ok: true, orders });
});

app.post(
  '/api/me/orders/claim',
  requireCustomer,
  claimRateLimit,
  trustedOrigin,
  jsonBodyOnly,
  async (req, res) => {
    try {
      const code = String((req.body || {}).tracking_code || '').replace(/\D/g, '').slice(0, 8);
      const mobile = normalizeMobile((req.body || {}).mobile);
      if (!/^\d{8}$/.test(code) || !/^09\d{9}$/.test(mobile)) {
        return res.status(400).json({ ok: false, error: 'کد پیگیری یا موبایل معتبر نیست.' });
      }

      const order = readJsonOrders().find((o) => String(o.tracking_code || '') === code);
      if (!order || normalizeMobile((order.customer || {}).mobile) !== mobile) {
        return res.status(404).json({ ok: false, error: 'سفارشی با این کد و موبایل پیدا نشد.' });
      }
      if (!['paid', 'pending'].includes(order.status)) {
        return res.status(400).json({ ok: false, error: 'این سفارش قابل اتصال نیست.' });
      }
      const orderEmail = normalizeEmail((order.customer || {}).email);
      if (orderEmail && orderEmail !== req.customer.email) {
        return res.status(404).json({ ok: false, error: 'سفارشی با این کد و موبایل پیدا نشد.' });
      }

      const result = await updateJsonFile(USERS_FILE, [], (users) => {
        const user = users.find((u) => u.id === req.customer.id);
        if (!user) return { error: 'کاربر پیدا نشد.' };
        user.claimed_orders = Array.isArray(user.claimed_orders) ? user.claimed_orders : [];
        if (user.claimed_orders.some((c) => c.order_id === order.id)) return { already: true };
        const taken = users.some(
          (u) =>
            u.id !== user.id &&
            (u.claimed_orders || []).some((c) => c.order_id === order.id),
        );
        if (taken) return { error: 'این سفارش قبلاً به حساب دیگری وصل شده است.' };
        user.claimed_orders.push({
          tracking_code: code,
          order_id: order.id,
          claimed_at: new Date().toISOString(),
        });
        return { already: false };
      });

      if (result.error) return res.status(409).json({ ok: false, error: result.error });
      return res.json({
        ok: true,
        already: result.already,
        order: { id: order.id, ...publicOrderView(order) },
      });
    } catch (e) {
      return res.status(500).json({ ok: false, error: 'خطا در اتصال سفارش.' });
    }
  },
);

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
  if (Object.keys(fields).length) {
    return res.status(400).json({ ok: false, error: 'اطلاعات آدرس کامل نیست.', fields });
  }

  const result = await updateJsonFile(USERS_FILE, [], (users) => {
    const user = users.find((u) => u.id === req.customer.id);
    if (!user) return { error: 'کاربر پیدا نشد.' };
    user.addresses = Array.isArray(user.addresses) ? user.addresses : [];
    if (user.addresses.some((a) => sameAddress(a, value))) {
      return {
        addresses: user.addresses.map(publicAddress),
        default_address_id: user.default_address_id || null,
      };
    }
    if (user.addresses.length >= 5) {
      return { error: 'حداکثر ۵ آدرس ذخیره می‌شود؛ یکی را حذف کنید.' };
    }
    const created = { id: crypto.randomUUID(), ...value, created_at: new Date().toISOString() };
    user.addresses.push(created);
    if (!user.default_address_id) user.default_address_id = created.id;
    return {
      addresses: user.addresses.map(publicAddress),
      default_address_id: user.default_address_id,
    };
  });

  if (result.error) return res.status(400).json({ ok: false, error: result.error });
  return res.json({ ok: true, ...result });
});

app.put('/api/me/addresses/:id', requireCustomer, trustedOrigin, jsonBodyOnly, async (req, res) => {
  const { value, fields } = validateAddressInput(req.body || {});
  if (Object.keys(fields).length) {
    return res.status(400).json({ ok: false, error: 'اطلاعات آدرس کامل نیست.', fields });
  }

  const result = await updateJsonFile(USERS_FILE, [], (users) => {
    const user = users.find((u) => u.id === req.customer.id);
    const target = user && (user.addresses || []).find((a) => a.id === req.params.id);
    if (!target) return null;
    Object.assign(target, value);
    return {
      addresses: user.addresses.map(publicAddress),
      default_address_id: user.default_address_id || null,
    };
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
    return {
      addresses: user.addresses.map(publicAddress),
      default_address_id: user.default_address_id || null,
    };
  });

  if (!result) return res.status(404).json({ ok: false, error: 'آدرس پیدا نشد.' });
  return res.json({ ok: true, ...result });
});

app.post(
  '/api/me/addresses/:id/default',
  requireCustomer,
  trustedOrigin,
  jsonBodyOnly,
  async (req, res) => {
    const result = await updateJsonFile(USERS_FILE, [], (users) => {
      const user = users.find((u) => u.id === req.customer.id);
      const target = user && (user.addresses || []).find((a) => a.id === req.params.id);
      if (!target) return null;
      user.default_address_id = target.id;
      return {
        addresses: user.addresses.map(publicAddress),
        default_address_id: user.default_address_id,
      };
    });

    if (!result) return res.status(404).json({ ok: false, error: 'آدرس پیدا نشد.' });
    return res.json({ ok: true, ...result });
  },
);
```

- [ ] **Step 5: Run both API test files**

Run: `node --test panel/test/auth.test.cjs panel/test/profile.test.cjs`
Expected: all tests PASS.

- [ ] **Step 6: Commit**

```bash
git add panel/server.cjs panel/test/profile.test.cjs
git commit -m "feat(profile): my-orders, claim-old-order and address APIs"
```

---

### Task 3: Frontend auth client, AuthContext, login page and nav link

**Files:**
- Create: `src/lib/auth.ts`
- Create: `src/contexts/AuthContext.tsx`
- Create: `src/pages/Login.tsx`
- Modify: `src/App.tsx`
- Modify: `src/components/Navbar.tsx`

**Interfaces:**
- Consumes: `API_BASE` from `src/lib/zarinpal.ts`, `InputOTP`/`InputOTPGroup`/`InputOTPSlot`, `useSEO` from `src/lib/seo`.
- Produces: `AuthUser`, `Address`, `AddressInput`, `ApiResult<T>`, `getAuthStatus`, `requestOtp`, `verifyOtp`, `logout`, `getMe`, `getMyOrders`, `claimOrder`, `listAddresses`, `createAddress`, `updateAddress`, `deleteAddress`, `setDefaultAddress`, `safeNext`, `AuthProvider`, `useAuth`.

- [ ] **Step 1: Write the auth client**

Create `src/lib/auth.ts`:

```ts
import { API_BASE } from "@/lib/zarinpal";
import type { TrackedOrder } from "@/lib/orders";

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

export interface ClaimedOrder {
  tracking_code: string;
  order_id: string;
  claimed_at: string;
}

export interface AuthUser {
  id: string;
  email: string;
  email_masked: string;
  name: string;
  default_address_id: string | null;
  addresses: Address[];
  claimed_orders: ClaimedOrder[];
  orders_count?: number;
}

export type AddressInput = Omit<Address, "id" | "created_at">;
export type ProfileOrder = TrackedOrder & { id: string };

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

const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const getAuthStatus = () =>
  api<{ enabled: boolean; provider: string | null; mailConfigured: boolean }>("/api/auth/status");

export const requestOtp = (email: string) =>
  api<{ expires_in: number; resend_in: number }>("/api/auth/request-otp", json({ email }));

export const verifyOtp = (email: string, code: string) =>
  api<{ user: AuthUser }>("/api/auth/verify-otp", json({ email, code }));

export const logout = () => api<{ ok: true }>("/api/auth/logout", json({}));

export const getMe = () => api<{ user: AuthUser; orders_count: number }>("/api/auth/me");

export const getMyOrders = () => api<{ orders: ProfileOrder[] }>("/api/me/orders");

export const claimOrder = (trackingCode: string, mobile: string) =>
  api<{ already: boolean; order: ProfileOrder }>(
    "/api/me/orders/claim",
    json({ tracking_code: trackingCode, mobile }),
  );

export const listAddresses = () =>
  api<{ addresses: Address[]; default_address_id: string | null }>("/api/me/addresses");

export const createAddress = (input: AddressInput) =>
  api<{ addresses: Address[]; default_address_id: string | null }>("/api/me/addresses", json(input));

export const updateAddress = (id: string, input: AddressInput) =>
  api<{ addresses: Address[]; default_address_id: string | null }>(
    `/api/me/addresses/${encodeURIComponent(id)}`,
    { method: "PUT", body: JSON.stringify(input) },
  );

export const deleteAddress = (id: string) =>
  api<{ addresses: Address[]; default_address_id: string | null }>(
    `/api/me/addresses/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );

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

Create `src/contexts/AuthContext.tsx`:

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

Create `src/pages/Login.tsx` with:

- `useSEO({ title: "ورود به حساب | عطر شالیزار", description: "ورود با ایمیل و کد یکبارمصرف به حساب عطر شالیزار.", path: "/login", noindex: true })`.
- `useAuth()`; if `user`, `<Navigate to={safeNext(searchParams.get("next"))} replace />`.
- On mount `getAuthStatus()`; while loading a spinner; if `enabled === false` show:
  «ورود ایمیلی هنوز فعال نشده است. فعلاً می‌توانید مهمان خرید کنید یا سفارش را با کد پیگیری ببینید.» and hide the form.
- Step `"email"`: `<input id="login-email" type="email" dir="ltr" autoComplete="email" />` + «دریافت کد». Validate with `/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/` on trimmed lowercase.
- Step `"code"`: masked email (`first char + *** + @domain`), `<InputOTP maxLength={6} value={code} onChange={setCode} inputMode="numeric" pattern="[0-9]*">` with six slots, «ورود». Call `verifyOtp`, then `await refresh()`, then `navigate(safeNext(...), { replace: true })`.
- Countdown: 600 seconds to expiry, 60 seconds until «ارسال دوباره». `setInterval` cleared on unmount and on step change. Resend calls `requestOtp` and resets both.
- Show API `message` in a red paragraph; map `fields.email` under the input.
- Page shell: `<Navbar />`, gradient section like `TrackOrder`, `<Footer />`.

- [ ] **Step 4: Wire provider and route**

In `src/App.tsx`:

```tsx
import { AuthProvider } from "@/contexts/AuthContext";
const Login = lazy(() => import("./pages/Login"));
```

Wrap `<Routes>` with `<AuthProvider>` (inside `BrowserRouter`, outside `Suspense` is fine) and add:

```tsx
<Route path="/login" element={<Login />} />
```

- [ ] **Step 5: Add the navbar link**

In `Navbar.tsx`, import `useAuth`, add `const { user } = useAuth();`, and under the `/track/` link in both desktop and mobile menus:

```tsx
<Link
  to={user ? "/profile/" : "/login/"}
  className="text-foreground hover:text-primary transition-colors"
  onClick={() => setIsMenuOpen(false)}
>
  {user ? "حساب من" : "ورود"}
</Link>
```

The desktop link does not need `onClick`; the mobile one does.

- [ ] **Step 6: Verify the build and login flow**

Run: `npm run build`
Expected: build succeeds.

Manual (console email):
1. Terminal A: `npm run panel`.
2. Terminal B: `npm run dev`.
3. Open `http://localhost:8080/login/`, enter an email, click «دریافت کد».
4. Copy `[MAIL:console] ... code=......` from terminal A, enter it, confirm redirect to `/profile/` (stub is fine) and no console errors.

- [ ] **Step 7: Commit**

```bash
git add src/lib/auth.ts src/contexts/AuthContext.tsx src/pages/Login.tsx src/App.tsx src/components/Navbar.tsx
git commit -m "feat(auth): email login page, auth context and navbar entry"
```

---

### Task 4: Profile page — orders, claim form and addresses

**Files:**
- Create: `src/lib/provinces.ts`
- Create: `src/pages/Profile.tsx`
- Modify: `src/pages/Checkout.tsx` (import `PROVINCES`, delete the local array)
- Modify: `src/App.tsx` (lazy import + route)

**Interfaces:**
- Consumes: `useAuth`, `getMyOrders`, `claimOrder`, `createAddress`, `updateAddress`, `deleteAddress`, `setDefaultAddress`, `Address`, `AddressInput`, `ProfileOrder`, `PROVINCES`, `priceFmt`, `useSEO`.
- Produces: `PROVINCES` const and the `/profile/` page.

- [ ] **Step 1: Extract the province list**

Create `src/lib/provinces.ts` with the exact array currently in `Checkout.tsx` (lines 16–59):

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

In `Checkout.tsx`, remove the local `PROVINCES` declaration and add:

```tsx
import { PROVINCES } from "@/lib/provinces";
```

- [ ] **Step 2: Build the profile page**

Create `src/pages/Profile.tsx` with this behavior:

- SEO: `path: "/profile", noindex: true`, title «حساب من | عطر شالیزار».
- `const { user, loading, refresh, signOut } = useAuth();`
- While `loading`: centered spinner. If `!user`: `<Navigate to="/login/?next=/profile/" replace />`.
- Header card: `user.name`, `user.email` (`dir="ltr"`), button «خروج» → `signOut()` then `navigate("/")`.
- `Tabs` with three triggers: «سفارش‌های من»، «آدرس‌های من»، «اتصال سفارش».
- **Orders tab:** `getMyOrders()` on mount and when `user` changes. Loading, error, empty «هنوز سفارشی ثبت نکرده‌اید.». Each card: tracking code (copyable, `dir="ltr"`), `status_label`, `priceFmt(amount)`, Persian date (`toLocaleDateString("fa-IR")` on `created_at`), item summary, shipping label, link `/track/?code=<tracking_code>`. Use the same status colors as `TrackOrder`.
- **Addresses tab:** cards with label, recipient, mobile, province/city, full address, postal code. Actions: «ویرایش»، «حذف» (confirm via `AlertDialog`), «پیش‌فرض» (hidden when already default). «افزودن آدرس» opens a `Dialog` (disabled at 5 with «برای آدرس جدید یکی را حذف کنید.»).
- Address form fields: label (optional, placeholder «خانه»), name, mobile (`dir="ltr"`, maxLength 11), province (`PROVINCES` select), city, address textarea, postal code (`dir="ltr"`, maxLength 10). Client validation mirrors `Checkout.validateInfo`; show server `fields` under inputs. After create/update/delete/default, replace local address state from the API response and call `refresh()`.
- **Claim tab:** form with tracking code (`dir="ltr"`, maxLength 8) + mobile (`dir="ltr"`, maxLength 11) and button «اتصال سفارش». Call `claimOrder`; on success show «سفارش به حساب شما وصل شد.» and reload orders. On error show the API message. If `user.claimed_orders.length > 0`, list claimed codes as badges.

- [ ] **Step 3: Add the route**

In `src/App.tsx`:

```tsx
const Profile = lazy(() => import("./pages/Profile"));
...
<Route path="/profile" element={<Profile />} />
```

- [ ] **Step 4: Verify**

Run: `npm run build`
Expected: build succeeds. Then with `npm run panel` + `npm run dev`: log in, add/edit/delete/set-default an address, claim the test order, confirm the list updates without reload.

- [ ] **Step 5: Commit**

```bash
git add src/lib/provinces.ts src/pages/Profile.tsx src/pages/Checkout.tsx src/App.tsx
git commit -m "feat(profile): orders, claim-old-order and addresses page"
```

---

### Task 5: Checkout prefill, account email and address saving

**Files:**
- Modify: `src/lib/auth.ts` (add `addressToCheckoutInfo`)
- Modify: `src/pages/Checkout.tsx`
- Modify: `src/lib/zarinpal.ts` (`credentials: "include"` on `requestPayment`)
- Modify: `panel/server.cjs` (`/api/payment/request`: force the account email for logged-in users)

**Interfaces:**
- Consumes: `useAuth`, `createAddress`, `Address`, `PROVINCES`, `EMPTY_INFO`, `CHECKOUT_DRAFT_KEY`, `normalizeMobile`, `normalizePostalCode`, `validateInfo`, `sessionFromRequest`.
- Produces: `addressToCheckoutInfo(address, email)` and the logged-in checkout flow.

- [ ] **Step 1: Add the mapping helper**

In `src/lib/auth.ts` add:

```ts
export function addressToCheckoutInfo(address: Address, email = "") {
  return {
    name: address.name,
    phone: address.mobile,
    province: address.province,
    city: address.city,
    address: address.address,
    postalCode: address.postal_code,
    email,
    notes: "",
  };
}
```

- [ ] **Step 2: Send cookies with the payment request**

In `src/lib/zarinpal.ts`, add `credentials: "include"` to the `fetch` in `requestPayment`.

- [ ] **Step 3: Force the account email server-side**

In `/api/payment/request`, replace:

```js
const email = cleanText(customer_email, 120);
```

with:

```js
const account = await sessionFromRequest(req).catch(() => null);
let email = cleanText(customer_email, 120);
if (account) {
  email = account.user.email;
} else if (email) {
  email = normalizeEmail(email);
}
```

This makes every logged-in order visible in the profile regardless of what the browser sent.

- [ ] **Step 4: Wire auth into checkout**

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
  if (def) setInfo({ ...EMPTY_INFO, ...addressToCheckoutInfo(def, user.email) });
}, [user]);
```

- [ ] **Step 5: Render the selector, email state and checkbox**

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
        setInfo({ ...EMPTY_INFO, ...addressToCheckoutInfo(found, user.email) });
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

For the email field when `user` is set: use `value={user.email}` and `readOnly` (with a small note «ایمیل حساب شما»); otherwise keep the current editable field. Keep `info.email` in state for guests and set it from `user.email` on mount.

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
{addressNotice ? (
  <p className="text-xs text-muted-foreground">{addressNotice}</p>
) : null}
```

- [ ] **Step 6: Save the address when moving to payment**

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

- [ ] **Step 7: Add the post-payment login invitation**

In the `payment === "success"` block, after the existing tracking/store buttons, add when `!user`:

```tsx
<p className="text-sm text-muted-foreground mt-4">
  حساب کاربری دارید؟{" "}
  <Link to="/login/?next=/profile/" className="text-primary font-medium hover:underline">
    با ایمیل وارد شوید و همهٔ سفارش‌هایتان را یک‌جا ببینید
  </Link>
</p>
```

Logged-in customers must not see this line.

- [ ] **Step 8: Verify guest and logged-in flows**

Run: `npm run build`
Expected: build succeeds.

Manual, with `npm run panel` + `npm run dev`:
1. Logged out: `/checkout/` shows no selector, no save checkbox; email is optional; step 1 → 2 works.
2. Logged in with a default address: fresh storage → checkout prefills and the email is the account email, read-only.
3. Change one field, go back to step 1 and forward: the draft is not overwritten by the default address.
4. Save a new address: it appears in `/profile/`; saving the same one again creates no duplicate.
5. Payment request still reaches Zarinpal and the order appears in `/profile/` after login.

- [ ] **Step 9: Commit**

```bash
git add src/lib/auth.ts src/lib/zarinpal.ts src/pages/Checkout.tsx panel/server.cjs
git commit -m "feat(checkout): prefill from saved address, account email and opt-in save"
```

---

### Task 6: Static routes, deployment runbook and production rollout

**Files:**
- Modify: `scripts/generateSpaRoutes.cjs`
- Modify: `deploy/README.md`

**Interfaces:**
- Consumes: `writeRoute(route, { title, description, noindex })` at `scripts/generateSpaRoutes.cjs:167`.
- Produces: `dist/login/index.html`, `dist/profile/index.html`, updated build count, operator instructions.

- [ ] **Step 1: Add the static routes**

After the `/track` `writeRoute`:

```js
writeRoute('/login', {
  title: 'ورود به حساب | عطر شالیزار',
  description: 'ورود با ایمیل و کد یکبارمصرف به حساب عطر شالیزار.',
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

In `deploy/README.md`, add a section «ورود مشتری با ایمیل» containing:

- cPanel → Email Accounts: create `no-reply@atre-shalizar.ir`, set a strong password.
- cPanel → Setup Node.js App → Environment Variables:
  - `SMTP_HOST=mail.atre-shalizar.ir`
  - `SMTP_PORT=465`
  - `SMTP_SECURE=true`
  - `SMTP_USER=no-reply@atre-shalizar.ir`
  - `SMTP_PASS=<password>`
  - `MAIL_FROM=عطر شالیزار <no-reply@atre-shalizar.ir>`
  - `AUTH_COOKIE_DOMAIN=.atre-shalizar.ir`
- Restart the app.
- Check `GET https://api.atre-shalizar.ir/api/auth/status` returns `enabled: true`.
- Confirm SPF/DKIM for the domain in cPanel → Email Deliverability; send a real test to Gmail and check Spam.
- Note that `MAIL_PROVIDER=console` is refused on Passenger, so login stays disabled (not broken) until SMTP exists.
- Note that `users.json`, `sessions.json` and `otp.json` live in `panel/data/` and are never web-accessible.
- No `npm install` is needed; SMTP is dependency-free.
- Reminder: deploy `panel/server.cjs` via Fileman and restart; frontend via the existing GitHub Actions FTP deploy.

- [ ] **Step 4: Deploy server and frontend**

Run the existing uploader, then commit/push so GitHub Actions publishes the new static routes and bundles:

```bash
node C:\Users\m.h\AppData\Local\Temp\opencode\upload-panel.mjs
```

- [ ] **Step 5: Production verification**

```bash
curl.exe -s https://api.atre-shalizar.ir/api/health
curl.exe -s https://api.atre-shalizar.ir/api/auth/status
curl.exe -s -o NUL -w "%{http_code}\n" https://atre-shalizar.ir/login/
curl.exe -s -o NUL -w "%{http_code}\n" https://atre-shalizar.ir/profile/
```

Expected: health `ok`, status `enabled` matching whether SMTP env is set, and both pages `200`. Confirm `/login/` shows the disabled notice when email is not configured. After the owner provides the mailbox credentials, repeat the real OTP login with the shop email and verify the `59779115` order appears after claiming it with `09015137562`.

- [ ] **Step 6: Commit**

```bash
git add scripts/generateSpaRoutes.cjs deploy/README.md
git commit -m "feat(auth): static login/profile routes and email deployment runbook"
```

---

## Self-Review

**Spec coverage:** Email OTP login (Task 1), email-matched orders, claim by tracking + mobile, name derivation and profile count (Tasks 1–2), addresses (Task 2/4), checkout prefill, account email and opt-in save (Task 5), navbar and routes (Tasks 3/4/6), graceful disabled email (Tasks 1/3/6), deployment (Task 6). No SMS/Kavenegar code remains.

**Step scan:** Each task has one independently testable deliverable (API tests or a build + browser flow). Server steps name exact functions, routes and env vars; frontend steps name exact files, labels and handlers.

**Type consistency:** `AuthUser`/`Address`/`AddressInput`/`ProfileOrder` are defined once in `src/lib/auth.ts` and consumed by the context, profile and checkout. `addressToCheckoutInfo` maps `postal_code → postalCode` and `email` explicitly. Server address field names (`postal_code`) match the client type. `publicOrderView` keeps `tracking_code` and `status_label` used by `TrackedOrder`.

**Review Focus tests:** Guest checkout (Task 5 manual step 1), disabled email (Task 1 API tests + Task 6 production check), cross-subdomain cookie (Task 1 cookie tests + Task 6), address cap/duplicate (Task 2 test + Task 5 manual step 4), IDOR/leak and claim ownership (Task 2 tests), expired session redirect (Task 4 redirect rule).
