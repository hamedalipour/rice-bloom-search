const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createTorobPayClient } = require('../torobpay.cjs');
const { startServer } = require('./helpers.cjs');

const CREDS = {
  clientId: 'cid',
  clientSecret: 'csecret',
  username: 'tuser',
  password: 'tpass',
};

const T0 = 1800000000000; // fixed epoch ms for deterministic token expiry

function jwtWithExp(expOffsetSeconds, baseMs = T0) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const header = b64({ alg: 'HS256', typ: 'JWT' });
  const exp = Math.floor(baseMs / 1000) + expOffsetSeconds;
  const payload = b64({ exp });
  return `${header}.${payload}.c2ln`;
}

async function startMock() {
  const requests = [];
  let handler = () => ({
    status: 404,
    body: { successful: false, error: { code: 404, message: 'not found' } },
  });

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let json;
    try {
      json = raw ? JSON.parse(raw) : undefined;
    } catch {
      json = undefined;
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const entry = {
      method: req.method,
      url: req.url,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      rawBody: raw,
      json,
    };
    requests.push(entry);
    const out = await handler(entry, requests);
    const status = out.status ?? 200;
    const bodyText =
      out.raw !== undefined ? out.raw : JSON.stringify(out.body ?? {});
    res.writeHead(status, {
      'Content-Type': 'application/json',
      ...(out.headers || {}),
    });
    res.end(bodyText);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    setHandler(fn) {
      handler = fn;
    },
    calls(pathname) {
      return requests.filter((r) => r.path === pathname);
    },
    count(pathname) {
      return this.calls(pathname).length;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function makeClient(baseUrl, extra = {}) {
  return createTorobPayClient({
    baseUrl,
    credentials: CREDS,
    now: () => T0,
    ...extra,
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('eligible maps response and caches token', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const token = jwtWithExp(3600);
  mock.setHandler((req) => {
    if (req.path === '/api/online/v1/oauth/token') {
      return { body: { access_token: token } };
    }
    if (req.path === '/api/online/offer/v1/eligible') {
      return {
        body: {
          successful: true,
          response: {
            eligible: true,
            title_message: 'خرید قسطی',
            description: 'توضیح',
          },
        },
      };
    }
    return { status: 404, body: {} };
  });

  const client = makeClient(mock.baseUrl);
  const first = await client.eligible(120000);
  assert.deepEqual(first, {
    ok: true,
    eligible: true,
    title: 'خرید قسطی',
    description: 'توضیح',
  });

  const second = await client.eligible(120000);
  assert.deepEqual(second, first);

  assert.equal(mock.count('/api/online/v1/oauth/token'), 1);
  const oauth = mock.calls('/api/online/v1/oauth/token')[0];
  assert.equal(oauth.method, 'POST');
  assert.equal(
    oauth.headers.authorization,
    'Basic ' + Buffer.from('cid:csecret').toString('base64'),
  );
  assert.deepEqual(oauth.json, { username: 'tuser', password: 'tpass' });

  const eligibleCalls = mock.calls('/api/online/offer/v1/eligible');
  assert.equal(eligibleCalls.length, 2);
  for (const call of eligibleCalls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.url, '/api/online/offer/v1/eligible?amount=120000');
    assert.equal(call.query.amount, '120000');
    assert.equal(call.headers.authorization, `Bearer ${token}`);
    assert.match(call.headers.accept || '', /application\/json/);
  }
});

test('refreshes expired cached token', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  let clock = T0;
  const tokenA = jwtWithExp(3600, T0);
  const tokenB = jwtWithExp(3600, T0 + 4000000);
  let tokenCalls = 0;

  mock.setHandler((req) => {
    if (req.path === '/api/online/v1/oauth/token') {
      tokenCalls += 1;
      return { body: { access_token: tokenCalls === 1 ? tokenA : tokenB } };
    }
    if (req.path === '/api/online/offer/v1/eligible') {
      return {
        body: {
          successful: true,
          response: { eligible: true, title_message: 't', description: 'd' },
        },
      };
    }
    return { status: 404, body: {} };
  });

  const client = makeClient(mock.baseUrl, { now: () => clock });

  assert.equal((await client.eligible(120000)).ok, true);
  assert.equal((await client.eligible(120000)).ok, true);
  assert.equal(tokenCalls, 1);

  // Advance past exp * 1000 - 60000 of token A (exp is T0 + 3600s).
  clock = T0 + (3600 - 60) * 1000 + 1000;
  const afterExpiry = await client.eligible(120000);
  assert.equal(afterExpiry.ok, true);

  assert.equal(tokenCalls, 2);
  const eligibleCalls = mock.calls('/api/online/offer/v1/eligible');
  assert.deepEqual(
    eligibleCalls.map((c) => c.headers.authorization),
    [`Bearer ${tokenA}`, `Bearer ${tokenA}`, `Bearer ${tokenB}`],
  );
  assert.notEqual(tokenA, tokenB);
});

test('concurrent calls share one token fetch', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const token = jwtWithExp(3600);
  let tokenCalls = 0;

  mock.setHandler(async (req) => {
    if (req.path === '/api/online/v1/oauth/token') {
      tokenCalls += 1;
      await sleep(30);
      return { body: { access_token: token } };
    }
    if (req.path === '/api/online/offer/v1/eligible') {
      return {
        body: {
          successful: true,
          response: { eligible: true, title_message: 't', description: 'd' },
        },
      };
    }
    return { status: 404, body: {} };
  });

  const client = makeClient(mock.baseUrl);
  const results = await Promise.all([
    client.eligible(120000),
    client.eligible(120001),
    client.eligible(120002),
  ]);
  for (const result of results) assert.equal(result.ok, true);
  assert.equal(tokenCalls, 1);
  assert.equal(mock.count('/api/online/v1/oauth/token'), 1);
  const eligibleCalls = mock.calls('/api/online/offer/v1/eligible');
  assert.equal(eligibleCalls.length, 3);
  for (const call of eligibleCalls) {
    assert.equal(call.headers.authorization, `Bearer ${token}`);
  }
});

test('refreshes token once on 401 code 1000', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const token1 = jwtWithExp(3600);
  const token2 = jwtWithExp(3600, T0 + 1000);
  let tokenCalls = 0;

  mock.setHandler((req) => {
    if (req.path === '/api/online/v1/oauth/token') {
      tokenCalls += 1;
      return { body: { access_token: tokenCalls === 1 ? token1 : token2 } };
    }
    if (req.path === '/api/online/offer/v1/eligible') {
      if (req.headers.authorization !== `Bearer ${token2}`) {
        return {
          status: 401,
          body: {
            successful: false,
            error: { code: 1000, message: 'Merchant is not authenticated' },
          },
        };
      }
      return {
        body: {
          successful: true,
          response: { eligible: true, title_message: 't', description: 'd' },
        },
      };
    }
    return { status: 404, body: {} };
  });

  const client = makeClient(mock.baseUrl);
  const result = await client.eligible(120000);
  assert.equal(result.ok, true);
  assert.equal(result.eligible, true);
  assert.equal(tokenCalls, 2);
  assert.equal(mock.count('/api/online/v1/oauth/token'), 2);

  const eligibleCalls = mock.calls('/api/online/offer/v1/eligible');
  assert.equal(eligibleCalls.length, 2);
  assert.equal(eligibleCalls[0].headers.authorization, `Bearer ${token1}`);
  assert.equal(eligibleCalls[1].headers.authorization, `Bearer ${token2}`);
});

test('createPayment verify settle and status use documented endpoints/fields', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const token = jwtWithExp(3600);

  mock.setHandler((req) => {
    if (req.path === '/api/online/v1/oauth/token') {
      return { body: { access_token: token } };
    }
    if (req.path === '/api/online/payment/v1/token') {
      return {
        body: {
          successful: true,
          response: {
            paymentToken: 'pay-tok-1',
            paymentPageUrl: 'https://cpg.example/pay/pay-tok-1',
          },
        },
      };
    }
    if (req.path === '/api/online/payment/v1/verify') {
      return {
        body: { successful: true, response: { transactionId: 'txn-verify' } },
      };
    }
    if (req.path === '/api/online/payment/v1/settle') {
      return {
        body: { successful: true, response: { transactionId: 'txn-settle' } },
      };
    }
    if (req.path === '/api/online/payment/v1/status') {
      return {
        body: {
          successful: true,
          response: {
            status: 'VERIFY',
            amount: 120000,
            transactionId: 'txn-1',
          },
        },
      };
    }
    return { status: 404, body: {} };
  });

  const client = makeClient(mock.baseUrl);
  const payload = {
    amount: 120000,
    paymentMethodTypeDto: 'ONLINE_CREDIT',
    returnURL: 'https://atre-shalizar.ir/api/payment/torobpay/callback',
    transactionId: '12345678',
    cartList: [{ category: 'hashemi', amount: 120000 }],
  };

  const created = await client.createPayment(payload);
  assert.deepEqual(created, {
    ok: true,
    paymentToken: 'pay-tok-1',
    paymentPageUrl: 'https://cpg.example/pay/pay-tok-1',
  });
  const tokenCall = mock.calls('/api/online/payment/v1/token')[0];
  assert.equal(tokenCall.method, 'POST');
  assert.deepEqual(tokenCall.json, payload);
  assert.equal(tokenCall.headers.authorization, `Bearer ${token}`);
  assert.match(tokenCall.headers['content-type'] || '', /application\/json/);

  const verified = await client.verify('tok');
  assert.deepEqual(verified, { ok: true, transactionId: 'txn-verify' });
  const verifyCall = mock.calls('/api/online/payment/v1/verify')[0];
  assert.equal(verifyCall.method, 'POST');
  assert.deepEqual(verifyCall.json, { paymentToken: 'tok' });

  const settled = await client.settle('tok');
  assert.deepEqual(settled, { ok: true, transactionId: 'txn-settle' });
  const settleCall = mock.calls('/api/online/payment/v1/settle')[0];
  assert.equal(settleCall.method, 'POST');
  assert.deepEqual(settleCall.json, { paymentToken: 'tok' });

  const status = await client.status('tok');
  assert.deepEqual(status, {
    ok: true,
    status: 'VERIFY',
    amount: 120000,
    transactionId: 'txn-1',
  });
  const statusCall = mock.calls('/api/online/payment/v1/status')[0];
  assert.equal(statusCall.method, 'GET');
  assert.equal(
    statusCall.url,
    '/api/online/payment/v1/status?paymentToken=tok',
  );
  assert.equal(statusCall.query.paymentToken, 'tok');
  assert.equal(statusCall.headers.authorization, `Bearer ${token}`);
});

test('normalizes transient and definitive failures', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const accessToken = jwtWithExp(3600);
  const creds = {
    clientId: 'leak-cid-9',
    clientSecret: 'leak-csecret-9',
    username: 'leak-user-9',
    password: 'leak-pass-9',
  };

  mock.setHandler((req) => {
    if (req.path === '/api/online/v1/oauth/token') {
      return { body: { access_token: accessToken } };
    }
    if (req.path === '/api/online/payment/v1/verify') {
      return {
        status: 503,
        body: {
          successful: false,
          error: { code: 503, message: 'service unavailable' },
        },
      };
    }
    if (req.path === '/api/online/payment/v1/status') {
      return {
        status: 400,
        body: {
          successful: false,
          error: { code: 1003, message: 'invalid input' },
        },
      };
    }
    return { status: 404, body: {} };
  });

  const client = createTorobPayClient({
    baseUrl: mock.baseUrl,
    credentials: creds,
    now: () => T0,
  });

  const transientResult = await client.verify('tok');
  assert.equal(transientResult.ok, false);
  assert.equal(transientResult.error.transient, true);
  assert.equal(typeof transientResult.error.message, 'string');
  assert.ok(
    typeof transientResult.error.code === 'number' ||
      typeof transientResult.error.code === 'string',
  );

  const definitiveResult = await client.status('tok');
  assert.equal(definitiveResult.ok, false);
  assert.equal(definitiveResult.error.code, 1003);
  assert.equal(definitiveResult.error.transient, false);
  assert.equal(definitiveResult.error.message, 'invalid input');

  for (const result of [transientResult, definitiveResult]) {
    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes(accessToken), 'access token must not leak');
    for (const secret of Object.values(creds)) {
      assert.ok(
        !serialized.includes(secret),
        `credential ${secret} must not leak`,
      );
    }
  }
});

// ---- Server integration: /api/payment/torobpay/eligible ----

const TOROBPAY_ENV = {
  TOROBPAY_CLIENT_ID: 'cid',
  TOROBPAY_CLIENT_SECRET: 'csecret',
  TOROBPAY_USERNAME: 'tuser',
  TOROBPAY_PASSWORD: 'tpass',
  API_PUBLIC_URL: 'https://api.example.test',
  FRONTEND_BASE_URL: 'https://shop.example.test',
};

function setupConfiguredMock(mock, overrides = {}) {
  const token = jwtWithExp(3600);
  mock.setHandler((req) => {
    if (req.path === '/api/online/v1/oauth/token') {
      return { body: { access_token: token } };
    }
    if (req.path === '/api/online/offer/v1/eligible') {
      if (overrides.onEligible) return overrides.onEligible(req);
      return {
        body: {
          successful: true,
          response: {
            eligible: true,
            title_message: 'خرید قسطی با ترب‌پی',
            description: 'در ۴ قسط',
          },
        },
      };
    }
    return { status: 404, body: {} };
  });
  return token;
}

test('eligible converts Toman to Rial and returns display copy', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const token = setupConfiguredMock(mock);
  const srv = await startServer({
    port: 3931,
    env: { ...TOROBPAY_ENV, TOROBPAY_BASE_URL: mock.baseUrl },
  });
  t.after(() => srv.stop());

  const res = await fetch(`${srv.base}/api/payment/torobpay/eligible?amount=120000`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, {
    ok: true,
    eligible: true,
    title: 'خرید قسطی با ترب‌پی',
    description: 'در ۴ قسط',
  });

  const calls = mock.calls('/api/online/offer/v1/eligible');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].query.amount, '1200000');
  assert.equal(calls[0].headers.authorization, `Bearer ${token}`);
});

test('eligible fails closed for bad/out-of-range amounts and upstream errors', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const token = setupConfiguredMock(mock);
  const srv = await startServer({
    port: 3932,
    env: { ...TOROBPAY_ENV, TOROBPAY_BASE_URL: mock.baseUrl },
  });
  t.after(() => srv.stop());

  const eligibleUrl = (qs) =>
    `${srv.base}/api/payment/torobpay/eligible${qs === undefined ? '' : `?amount=${encodeURIComponent(qs)}`}`;

  const invalidUrls = [
    eligibleUrl('10000'),
    eligibleUrl('100000001'),
    eligibleUrl('abc'),
    eligibleUrl(undefined),
    eligibleUrl(''),
    eligibleUrl('0'),
    eligibleUrl('-5'),
  ];
  for (const url of invalidUrls) {
    const before = mock.requests.length;
    const res = await fetch(url);
    assert.equal(res.status, 200, url);
    assert.deepEqual(await res.json(), { ok: true, eligible: false }, url);
    assert.equal(mock.requests.length, before, `${url} must not call upstream`);
  }

  // Upstream reports not eligible.
  setupConfiguredMock(mock, {
    onEligible: () => ({
      body: {
        successful: true,
        response: {
          eligible: false,
          title_message: 't',
          description: 'd',
        },
      },
    }),
  });
  {
    const res = await fetch(eligibleUrl('120000'));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, eligible: false });
    assert.equal(mock.count('/api/online/offer/v1/eligible'), 1);
    assert.equal(
      mock.calls('/api/online/offer/v1/eligible')[0].headers.authorization,
      `Bearer ${token}`,
    );
  }

  // Upstream HTTP 500.
  setupConfiguredMock(mock, {
    onEligible: () => ({
      status: 500,
      body: {
        successful: false,
        error: { code: 500, message: 'upstream failure' },
      },
    }),
  });
  {
    const res = await fetch(eligibleUrl('120000'));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, eligible: false });
    assert.equal(mock.count('/api/online/offer/v1/eligible'), 2);
  }

  // No credentials or access tokens in server logs.
  const logs = srv.logs();
  assert.ok(!logs.includes(token), 'access token must not be logged');
  for (const secret of ['cid', 'csecret', 'tuser', 'tpass']) {
    // 'cid' can appear in ordinary words, so check only actual credential values
    // that are unlikely substrings; secrets are distinct enough here.
    if (secret === 'cid') continue;
    assert.ok(!logs.includes(secret), `credential ${secret} must not be logged`);
  }
});

test('unconfigured server reports not eligible without calling upstream', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  setupConfiguredMock(mock);
  const srv = await startServer({
    port: 3933,
    env: {
      ...TOROBPAY_ENV,
      TOROBPAY_CLIENT_ID: '',
      TOROBPAY_CLIENT_SECRET: '',
      TOROBPAY_USERNAME: '',
      TOROBPAY_PASSWORD: '',
      TOROBPAY_BASE_URL: mock.baseUrl,
    },
  });
  t.after(() => srv.stop());

  const res = await fetch(`${srv.base}/api/payment/torobpay/eligible?amount=120000`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, eligible: false });
  assert.equal(mock.requests.length, 0);
});
