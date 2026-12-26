const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createTorobPayClient } = require('../torobpay.cjs');
const { startServer } = require('./helpers.cjs');

const PRODUCTS = require('../../src/data/products.json');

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

// ---- Server integration: POST /api/payment/request (Task 3) ----

const CHECKOUT_BODY = {
  items: [{ id: '2', weight: null, quantity: 1 }],
  amount: 2935000,
  description: 'سفارش تست',
  customer_name: 'علی رضایی',
  customer_email: 'ali@example.com',
  customer_mobile: '09121234567',
  customer_province: 'گیلان',
  customer_city: 'لاهیجان',
  customer_address: 'خیابان اصلی، کوچه اول، پلاک ۱۲',
  customer_postal_code: '1234567890',
  shipping_method: 'post',
};

function readOrders(srv) {
  const file = path.join(srv.dataDir, 'orders.json');
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeOrders(srv, orders) {
  const file = path.join(srv.dataDir, 'orders.json');
  fs.writeFileSync(file, JSON.stringify(orders, null, 2));
}

function setupPaymentMock(mock, tokenHandler) {
  const token = jwtWithExp(3600);
  mock.setHandler((req) => {
    if (req.path === '/api/online/v1/oauth/token') {
      return { body: { access_token: token } };
    }
    if (req.path === '/api/online/payment/v1/token') {
      if (tokenHandler) return tokenHandler(req);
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
    return { status: 404, body: {} };
  });
  return token;
}

async function postPaymentRequest(base, body) {
  const res = await fetch(`${base}/api/payment/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

test('torobpay request creates order and sends correct Rial cart payload', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const accessToken = setupPaymentMock(mock);
  const srv = await startServer({
    port: 3934,
    env: { ...TOROBPAY_ENV, TOROBPAY_BASE_URL: mock.baseUrl },
  });
  t.after(() => srv.stop());

  const res = await postPaymentRequest(srv.base, {
    ...CHECKOUT_BODY,
    gateway: 'torobpay',
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.gateway, 'torobpay');
  assert.equal(res.json.authority, 'pay-tok-1');
  assert.equal(res.json.url, 'https://cpg.example/pay/pay-tok-1');

  const orders = readOrders(srv);
  assert.equal(orders.length, 1);
  const order = orders[0];
  assert.equal(order.payment_gateway, 'torobpay');
  assert.equal(order.status, 'pending');
  assert.equal(order.authority, 'pay-tok-1');
  assert.equal(order.ref_id, null);
  assert.equal(order.gateway_transaction_id, order.tracking_code);
  assert.equal(
    order.callback_url,
    'https://api.example.test/api/payment/torobpay/callback',
  );
  assert.equal(order.settlement_status, null);
  assert.equal(order.settled_at, null);
  assert.equal(order.settle_error, null);
  assert.equal(order.verify_started_at, null);
  assert.equal(order.verify_error, null);
  assert.equal(order.last_reconciled_at, null);

  assert.equal(res.json.orderId, order.id);
  assert.equal(res.json.trackingCode, order.tracking_code);
  assert.equal(res.json.amount, order.amount);
  assert.equal(res.json.itemsTotal, order.items_total);
  assert.equal(res.json.shippingCost, order.shipping.cost);
  assert.equal(typeof res.json.message, 'string');

  const calls = mock.calls('/api/online/payment/v1/token');
  assert.equal(calls.length, 1);
  const payload = calls[0].json;
  assert.equal(payload.amount, order.amount * 10);
  assert.equal(payload.paymentMethodTypeDto, 'ONLINE_CREDIT');
  assert.equal(
    payload.returnURL,
    'https://api.example.test/api/payment/torobpay/callback',
  );
  assert.equal(payload.transactionId, order.tracking_code);
  assert.equal(payload.customer_full_name, order.customer.name);
  assert.equal(payload.address, order.customer.address);
  assert.equal(payload.postalCode, order.customer.postal_code);
  assert.equal(payload.city, order.customer.city);
  assert.equal(payload.province, order.customer.province);
  assert.equal(payload.registration_phone_number, order.customer.mobile);

  assert.equal(Array.isArray(payload.cartList), true);
  assert.equal(payload.cartList.length, 1);
  const cart = payload.cartList[0];
  assert.equal(cart.cartId, order.id);
  assert.equal(cart.totalAmount, order.amount * 10);
  assert.equal(cart.shippingAmount, order.shipping.cost * 10);
  assert.equal(cart.taxAmount, 0);
  assert.equal(cart.isTaxIncluded, false);
  assert.equal(cart.isShipmentIncluded, true);

  assert.equal(Array.isArray(cart.cartItems), true);
  assert.equal(cart.cartItems.length, 1);
  const item = cart.cartItems[0];
  const product = PRODUCTS.find((p) => String(p.id) === '2');
  assert.equal(item.id, '2');
  assert.equal(item.count, 1);
  assert.equal(item.name, product.name);
  assert.equal(item.category, product.category);
  assert.equal(
    item.amount,
    order.items[0].unit_price * order.items[0].quantity * 10,
  );
  assert.equal(item.commissionType, '0');

  // No credentials or access tokens in server logs.
  const logs = srv.logs();
  assert.ok(!logs.includes(accessToken), 'access token must not be logged');
  for (const secret of ['csecret', 'tuser', 'tpass']) {
    assert.ok(!logs.includes(secret), `credential ${secret} must not be logged`);
  }
});

test('torobpay create failure marks order failed and returns ok false', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  setupPaymentMock(mock, () => ({
    status: 400,
    body: {
      successful: false,
      error: { code: 1003, message: 'invalid input' },
    },
  }));
  const srv = await startServer({
    port: 3935,
    env: { ...TOROBPAY_ENV, TOROBPAY_BASE_URL: mock.baseUrl },
  });
  t.after(() => srv.stop());

  const res = await postPaymentRequest(srv.base, {
    ...CHECKOUT_BODY,
    gateway: 'torobpay',
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, false);
  assert.equal(res.json.gateway, 'torobpay');
  assert.equal(typeof res.json.message, 'string');
  assert.ok(res.json.message.length > 0);
  assert.equal(res.json.authority, undefined);

  const orders = readOrders(srv);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].status, 'failed');
  assert.equal(typeof orders[0].fail_message, 'string');
  assert.ok(orders[0].fail_message.length > 0);
});

test('invalid gateway returns 400 without creating an order', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  setupPaymentMock(mock);
  const srv = await startServer({
    port: 3936,
    env: { ...TOROBPAY_ENV, TOROBPAY_BASE_URL: mock.baseUrl },
  });
  t.after(() => srv.stop());

  const res = await postPaymentRequest(srv.base, {
    ...CHECKOUT_BODY,
    gateway: 'card',
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.ok, false);
  assert.equal(typeof res.json.error, 'string');
  assert.equal(readOrders(srv).length, 0);
  assert.equal(mock.requests.length, 0);
});

test('default gateway stays zarinpal and misses config as before', async (t) => {
  const srv = await startServer({
    port: 3937,
    env: { ZARINPAL_MERCHANT_ID: '' },
  });
  t.after(() => srv.stop());

  for (const body of [
    CHECKOUT_BODY,
    { ...CHECKOUT_BODY, gateway: 'zarinpal' },
  ]) {
    const res = await postPaymentRequest(srv.base, body);
    assert.equal(res.status, 500);
    assert.equal(res.json.ok, false);
    assert.match(res.json.error, /ZARINPAL_MERCHANT_ID/);
  }
  assert.equal(readOrders(srv).length, 0);
});

test('unconfigured torobpay request returns 503', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  setupPaymentMock(mock);
  const srv = await startServer({
    port: 3938,
    env: {
      ...TOROBPAY_ENV,
      TOROBPAY_CLIENT_ID: '',
      TOROBPAY_CLIENT_SECRET: '',
      TOROBPAY_USERNAME: '',
      TOROBPAY_PASSWORD: '',
      TOROBPAY_BASE_URL: mock.baseUrl,
      ZARINPAL_MERCHANT_ID: '',
    },
  });
  t.after(() => srv.stop());

  const res = await postPaymentRequest(srv.base, {
    ...CHECKOUT_BODY,
    gateway: 'torobpay',
  });
  assert.equal(res.status, 503);
  assert.equal(res.json.ok, false);
  assert.equal(typeof res.json.error, 'string');
  assert.ok(res.json.error.length > 0);
  assert.equal(readOrders(srv).length, 0);
  assert.equal(mock.requests.length, 0);
});

// ---- Task 4: TorobPay callback, settlement, idempotency and reconciliation ----

const T4_MOBILE = CHECKOUT_BODY.customer_mobile;

async function startWebhookMock() {
  const received = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    received.push({ method: req.method, url: req.url, raw, headers: req.headers });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/webhook`,
    received,
    count() {
      return received.length;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function setupTask4Mock(mock) {
  const token = jwtWithExp(3600);
  const handlers = {
    verify: () => ({
      body: { successful: true, response: { transactionId: 'torob-ref-1' } },
    }),
    settle: () => ({
      body: { successful: true, response: { transactionId: 'txn-settle' } },
    }),
    status: () => ({
      body: {
        successful: true,
        response: { status: 'PENDING', amount: 0, transactionId: null },
      },
    }),
  };
  mock.setHandler(async (req) => {
    if (req.path === '/api/online/v1/oauth/token') {
      return { body: { access_token: token } };
    }
    if (req.path === '/api/online/payment/v1/token') {
      const txn =
        req.json && req.json.transactionId
          ? String(req.json.transactionId)
          : 'txn';
      return {
        body: {
          successful: true,
          response: {
            paymentToken: `pay-tok-${txn}`,
            paymentPageUrl: `https://cpg.example/pay/pay-tok-${txn}`,
          },
        },
      };
    }
    if (req.path === '/api/online/payment/v1/verify') {
      return handlers.verify(req);
    }
    if (req.path === '/api/online/payment/v1/settle') {
      return handlers.settle(req);
    }
    if (req.path === '/api/online/payment/v1/status') {
      return handlers.status(req);
    }
    return { status: 404, body: {} };
  });
  return { token, handlers };
}

async function startTask4Server(t, port, mock, webhook) {
  const srv = await startServer({
    port,
    env: {
      ...TOROBPAY_ENV,
      TOROBPAY_BASE_URL: mock.baseUrl,
      ORDER_WEBHOOK_URL: webhook.url,
      TELEGRAM_BOT_TOKEN: '',
      TELEGRAM_CHAT_ID: '',
      BALE_BOT_TOKEN: '',
      BALE_CHAT_ID: '',
    },
  });
  t.after(() => srv.stop());
  return srv;
}

async function waitFor(predicate, timeoutMs = 2000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() >= deadline) return value;
    await sleep(intervalMs);
  }
}

async function postTorobPayCallback(base, fields) {
  return postTorobPayCallbackRaw(base, {
    contentType: 'application/x-www-form-urlencoded',
    body: new URLSearchParams(fields).toString(),
  });
}

async function postTorobPayCallbackRaw(base, { contentType, body }) {
  const headers = contentType ? { 'Content-Type': contentType } : {};
  const res = await fetch(`${base}/api/payment/torobpay/callback`, {
    method: 'POST',
    headers,
    body,
    redirect: 'manual',
  });
  return { status: res.status, location: res.headers.get('location') || '' };
}

async function createTorobPayOrder(base, overrides = {}) {
  const res = await postPaymentRequest(base, {
    ...CHECKOUT_BODY,
    gateway: 'torobpay',
    ...overrides,
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  return {
    orderId: res.json.orderId,
    trackingCode: String(res.json.trackingCode),
    authority: res.json.authority,
  };
}

test('OK callback verifies settles marks paid and redirects without token', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  const ctl = setupTask4Mock(mock);
  const srv = await startTask4Server(t, 3940, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const orderBefore = readOrders(srv).find((o) => o.id === created.orderId);
  assert.equal(orderBefore.status, 'pending');
  assert.equal(orderBefore.authority, `pay-tok-${created.trackingCode}`);
  const rial = String(orderBefore.amount * 10);

  const res = await postTorobPayCallback(srv.base, {
    transactionId: created.trackingCode,
    state: 'OK',
    amount: rial,
  });
  assert.equal(res.status, 302);
  const url = new URL(res.location);
  assert.equal(
    url.origin + url.pathname,
    'https://shop.example.test/checkout/',
  );
  assert.equal(url.searchParams.get('payment'), 'success');
  assert.equal(url.searchParams.get('code'), created.trackingCode);
  assert.equal(url.searchParams.get('ref'), 'torob-ref-1');
  assert.ok(!res.location.includes('pay-tok-'), 'token must not be in redirect');
  assert.ok(
    !res.location.includes(orderBefore.authority),
    'authority must not be in redirect',
  );

  const order = readOrders(srv).find((o) => o.id === created.orderId);
  assert.equal(order.status, 'paid');
  assert.equal(order.ref_id, 'torob-ref-1');
  assert.equal(order.settlement_status, 'settled');
  assert.ok(order.paid_at);
  assert.ok(order.settled_at);
  assert.equal(order.verify_started_at ?? null, null);

  await waitFor(() => (webhook.count() >= 1 ? true : false), 2000);
  assert.equal(webhook.count(), 1);
  assert.equal(mock.count('/api/online/payment/v1/verify'), 1);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 1);
  assert.deepEqual(
    mock.calls('/api/online/payment/v1/verify')[0].json,
    { paymentToken: orderBefore.authority },
  );
  assert.deepEqual(
    mock.calls('/api/online/payment/v1/settle')[0].json,
    { paymentToken: orderBefore.authority },
  );

  const logs = srv.logs();
  assert.ok(!logs.includes(orderBefore.authority), 'authority must not be logged');
  assert.ok(!logs.includes(ctl.token), 'access token must not be logged');
});

test('duplicate OK callback is idempotent', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  setupTask4Mock(mock);
  const srv = await startTask4Server(t, 3941, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const orderBefore = readOrders(srv).find((o) => o.id === created.orderId);
  const rial = String(orderBefore.amount * 10);
  const fields = {
    transactionId: created.trackingCode,
    state: 'OK',
    amount: rial,
  };

  const first = await postTorobPayCallback(srv.base, fields);
  assert.equal(first.status, 302);
  assert.equal(new URL(first.location).searchParams.get('payment'), 'success');
  await waitFor(() => (webhook.count() >= 1 ? true : false), 2000);
  assert.equal(webhook.count(), 1);

  const second = await postTorobPayCallback(srv.base, fields);
  assert.equal(second.status, 302);
  const url = new URL(second.location);
  assert.equal(url.searchParams.get('payment'), 'success');
  assert.equal(url.searchParams.get('code'), created.trackingCode);
  assert.equal(url.searchParams.get('ref'), 'torob-ref-1');
  assert.ok(!second.location.includes('pay-tok-'));

  await sleep(150);
  assert.equal(mock.count('/api/online/payment/v1/verify'), 1);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 1);
  assert.equal(webhook.count(), 1);
});

test('FAILED callback marks order failed without verify', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  setupTask4Mock(mock);
  const srv = await startTask4Server(t, 3942, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const orderBefore = readOrders(srv).find((o) => o.id === created.orderId);

  const res = await postTorobPayCallback(srv.base, {
    transactionId: created.trackingCode,
    state: 'FAILED',
    amount: String(orderBefore.amount * 10),
  });
  assert.equal(res.status, 302);
  const url = new URL(res.location);
  assert.equal(
    url.origin + url.pathname,
    'https://shop.example.test/checkout/',
  );
  assert.equal(url.searchParams.get('payment'), 'fail');
  assert.equal(url.searchParams.get('code'), created.trackingCode);
  assert.equal(url.searchParams.get('ref'), null);
  assert.ok(!res.location.includes('pay-tok-'));
  assert.ok(!res.location.includes(orderBefore.authority));

  const order = readOrders(srv).find((o) => o.id === created.orderId);
  assert.equal(order.status, 'failed');
  assert.equal(mock.count('/api/online/payment/v1/verify'), 0);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 0);
  assert.equal(mock.count('/api/online/payment/v1/status'), 0);
  await sleep(100);
  assert.equal(webhook.count(), 0);
});

test('unknown transactionId redirects fail without upstream calls', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  setupTask4Mock(mock);
  const srv = await startTask4Server(t, 3943, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const unknown =
    created.trackingCode === '10000000' ? '10000001' : '10000000';
  const before = readOrders(srv);

  const res = await postTorobPayCallback(srv.base, {
    transactionId: unknown,
    state: 'OK',
    amount: '1',
  });
  assert.equal(res.status, 302);
  const url = new URL(res.location);
  assert.equal(
    url.origin + url.pathname,
    'https://shop.example.test/checkout/',
  );
  assert.equal(url.searchParams.get('payment'), 'fail');
  assert.equal(url.searchParams.get('code'), null);
  assert.ok(!res.location.includes('pay-tok-'));

  assert.equal(mock.count('/api/online/payment/v1/verify'), 0);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 0);
  assert.equal(mock.count('/api/online/payment/v1/status'), 0);
  assert.deepEqual(readOrders(srv), before);
  assert.equal(
    readOrders(srv).find((o) => o.id === created.orderId).status,
    'pending',
  );
});

test('malformed callbacks redirect fail without upstream calls', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  setupTask4Mock(mock);
  const srv = await startTask4Server(t, 3944, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const before = readOrders(srv);
  const orderBefore = before.find((o) => o.id === created.orderId);
  const rial = String(orderBefore.amount * 10);

  const cases = [
    {
      name: 'json body',
      contentType: 'application/json',
      body: JSON.stringify({
        transactionId: created.trackingCode,
        state: 'OK',
        amount: rial,
      }),
    },
    {
      name: 'malformed json body',
      contentType: 'application/json',
      body: '{"transactionId":',
    },
    {
      name: 'urlencoded missing transactionId',
      contentType: 'application/x-www-form-urlencoded',
      body: new URLSearchParams({ state: 'OK' }).toString(),
    },
    {
      name: 'urlencoded missing state',
      contentType: 'application/x-www-form-urlencoded',
      body: new URLSearchParams({ transactionId: created.trackingCode }).toString(),
    },
    {
      name: 'urlencoded empty state',
      contentType: 'application/x-www-form-urlencoded',
      body: new URLSearchParams({
        transactionId: created.trackingCode,
        state: '',
      }).toString(),
    },
  ];

  for (const c of cases) {
    const res = await postTorobPayCallbackRaw(srv.base, c);
    assert.equal(res.status, 302, c.name);
    const url = new URL(res.location);
    assert.equal(
      url.origin + url.pathname,
      'https://shop.example.test/checkout/',
      c.name,
    );
    assert.equal(url.searchParams.get('payment'), 'fail', c.name);
    assert.equal(url.searchParams.get('code'), null, c.name);
    assert.equal(url.searchParams.get('ref'), null, c.name);
    assert.ok(!res.location.includes('pay-tok-'), c.name);
  }

  assert.equal(mock.count('/api/online/payment/v1/verify'), 0);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 0);
  assert.equal(mock.count('/api/online/payment/v1/status'), 0);
  assert.deepEqual(readOrders(srv), before);
});

test('mismatched or missing callback amount redirects fail without side effects', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  setupTask4Mock(mock);
  const srv = await startTask4Server(t, 3951, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const before = readOrders(srv);
  const orderBefore = before.find((o) => o.id === created.orderId);
  const rial = orderBefore.amount * 10;

  const cases = [
    {
      name: 'mismatched amount',
      fields: {
        transactionId: created.trackingCode,
        state: 'OK',
        amount: String(rial + 1),
      },
    },
    {
      name: 'missing amount',
      fields: { transactionId: created.trackingCode, state: 'OK' },
    },
    {
      name: 'empty amount',
      fields: {
        transactionId: created.trackingCode,
        state: 'OK',
        amount: '',
      },
    },
    {
      name: 'whitespace amount',
      fields: {
        transactionId: created.trackingCode,
        state: 'OK',
        amount: '   ',
      },
    },
    {
      name: 'non-numeric amount',
      fields: {
        transactionId: created.trackingCode,
        state: 'OK',
        amount: 'abc',
      },
    },
    {
      name: 'mismatched amount on failed state',
      fields: {
        transactionId: created.trackingCode,
        state: 'FAILED',
        amount: String(rial + 100),
      },
    },
  ];

  for (const c of cases) {
    const res = await postTorobPayCallback(srv.base, c.fields);
    assert.equal(res.status, 302, c.name);
    const url = new URL(res.location);
    assert.equal(
      url.origin + url.pathname,
      'https://shop.example.test/checkout/',
      c.name,
    );
    assert.equal(url.searchParams.get('payment'), 'fail', c.name);
    assert.equal(url.searchParams.get('code'), created.trackingCode, c.name);
    assert.equal(url.searchParams.get('ref'), null, c.name);
    assert.ok(!res.location.includes('pay-tok-'), c.name);
    assert.ok(!res.location.includes(orderBefore.authority), c.name);
    assert.deepEqual(readOrders(srv), before, c.name);
  }

  assert.equal(mock.count('/api/online/payment/v1/verify'), 0);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 0);
  assert.equal(mock.count('/api/online/payment/v1/status'), 0);
  await sleep(100);
  assert.equal(webhook.count(), 0);
  const logs = srv.logs();
  assert.ok(!logs.includes(orderBefore.authority), 'authority must not be logged');
  assert.ok(!logs.includes('pay-tok-'), 'token must not be logged');
});

test('definitive verify rejection marks failed', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  const ctl = setupTask4Mock(mock);
  const failure = () => ({
    status: 400,
    body: {
      successful: false,
      error: { code: 1005, message: 'transaction not found' },
    },
  });
  ctl.handlers.verify = failure;
  ctl.handlers.status = failure;
  const srv = await startTask4Server(t, 3945, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const orderBefore = readOrders(srv).find((o) => o.id === created.orderId);

  const res = await postTorobPayCallback(srv.base, {
    transactionId: created.trackingCode,
    state: 'OK',
    amount: String(orderBefore.amount * 10),
  });
  assert.equal(res.status, 302);
  const url = new URL(res.location);
  assert.equal(url.searchParams.get('payment'), 'fail');
  assert.equal(url.searchParams.get('code'), created.trackingCode);
  assert.ok(!res.location.includes('pay-tok-'));

  const order = readOrders(srv).find((o) => o.id === created.orderId);
  assert.equal(order.status, 'failed');
  assert.equal(order.verify_code, 1005);
  assert.ok(
    typeof order.fail_message === 'string' && order.fail_message.length > 0,
  );
  assert.ok(
    typeof order.verify_error === 'string' && order.verify_error.length > 0,
  );
  assert.equal(order.verify_started_at ?? null, null);
  assert.equal(mock.count('/api/online/payment/v1/verify'), 1);
  assert.equal(mock.count('/api/online/payment/v1/status'), 1);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 0);
  await sleep(100);
  assert.equal(webhook.count(), 0);
});

test('verify 1053 with upstream status SETTLE marks paid', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  const ctl = setupTask4Mock(mock);
  ctl.handlers.verify = () => ({
    status: 400,
    body: {
      successful: false,
      error: { code: 1053, message: 'transaction pending' },
    },
  });
  const srv = await startTask4Server(t, 3946, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const orderBefore = readOrders(srv).find((o) => o.id === created.orderId);
  ctl.handlers.status = () => ({
    body: {
      successful: true,
      response: {
        status: 'SETTLE',
        amount: orderBefore.amount * 10,
        transactionId: 'torob-ref-2',
      },
    },
  });

  const res = await postTorobPayCallback(srv.base, {
    transactionId: created.trackingCode,
    state: 'OK',
    amount: String(orderBefore.amount * 10),
  });
  assert.equal(res.status, 302);
  const url = new URL(res.location);
  assert.equal(url.searchParams.get('payment'), 'success');
  assert.equal(url.searchParams.get('code'), created.trackingCode);
  assert.equal(url.searchParams.get('ref'), 'torob-ref-2');
  assert.ok(!res.location.includes('pay-tok-'));

  const order = readOrders(srv).find((o) => o.id === created.orderId);
  assert.equal(order.status, 'paid');
  assert.equal(order.ref_id, 'torob-ref-2');
  assert.equal(order.settlement_status, 'settled');
  assert.ok(order.settled_at);
  assert.equal(order.verify_started_at ?? null, null);
  assert.equal(mock.count('/api/online/payment/v1/verify'), 1);
  assert.equal(mock.count('/api/online/payment/v1/status'), 1);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 0);
  await waitFor(() => (webhook.count() >= 1 ? true : false), 2000);
  assert.equal(webhook.count(), 1);
});

test('ambiguous verify leaves pending and lazy track reconciles to paid', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  const ctl = setupTask4Mock(mock);
  const unavailable = () => ({
    status: 503,
    body: {
      successful: false,
      error: { code: 503, message: 'service unavailable' },
    },
  });
  ctl.handlers.verify = unavailable;
  ctl.handlers.status = unavailable;
  const srv = await startTask4Server(t, 3947, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const orderBefore = readOrders(srv).find((o) => o.id === created.orderId);

  const res = await postTorobPayCallback(srv.base, {
    transactionId: created.trackingCode,
    state: 'OK',
    amount: String(orderBefore.amount * 10),
  });
  assert.equal(res.status, 302);
  const url = new URL(res.location);
  assert.equal(url.searchParams.get('payment'), 'pending');
  assert.equal(url.searchParams.get('code'), created.trackingCode);
  assert.equal(url.searchParams.get('ref'), null);
  assert.ok(!res.location.includes('pay-tok-'));
  assert.ok(!res.location.includes(orderBefore.authority));

  let order = readOrders(srv).find((o) => o.id === created.orderId);
  assert.equal(order.status, 'pending');
  assert.ok(
    typeof order.verify_error === 'string' && order.verify_error.length > 0,
  );
  assert.equal(order.verify_started_at ?? null, null);
  assert.equal(mock.count('/api/online/payment/v1/verify'), 1);
  const statusAfterCallback = mock.count('/api/online/payment/v1/status');
  assert.equal(statusAfterCallback, 1);

  ctl.handlers.status = () => ({
    body: {
      successful: true,
      response: {
        status: 'SETTLE',
        amount: orderBefore.amount * 10,
        transactionId: 'torob-ref-3',
      },
    },
  });

  const trackUrl = `${srv.base}/api/orders/track?code=${encodeURIComponent(
    created.trackingCode,
  )}&mobile=${encodeURIComponent(T4_MOBILE)}`;
  const track = await fetch(trackUrl);
  assert.equal(track.status, 200);
  const trackText = await track.text();
  const trackJson = JSON.parse(trackText);
  assert.equal(trackJson.ok, true);
  assert.equal(trackJson.order.status, 'paid');
  assert.ok(!trackText.includes('pay-tok-'));
  assert.ok(!trackText.includes('"authority"'));
  assert.ok(!trackText.includes('payment_token'));
  assert.ok(!trackText.includes('gateway_transaction_id'));

  order = readOrders(srv).find((o) => o.id === created.orderId);
  assert.equal(order.status, 'paid');
  assert.equal(order.ref_id, 'torob-ref-3');
  assert.equal(order.settlement_status, 'settled');
  assert.equal(mock.count('/api/online/payment/v1/verify'), 1);
  assert.equal(
    mock.count('/api/online/payment/v1/status'),
    statusAfterCallback + 1,
  );
  assert.equal(mock.count('/api/online/payment/v1/settle'), 0);
  await waitFor(() => (webhook.count() >= 1 ? true : false), 2000);
  assert.equal(webhook.count(), 1);

  const track2 = await fetch(trackUrl);
  assert.equal(track2.status, 200);
  const track2Json = await track2.json();
  assert.equal(track2Json.order.status, 'paid');
  assert.equal(
    mock.count('/api/online/payment/v1/status'),
    statusAfterCallback + 1,
  );
});

test('settle failure keeps order paid with failed settlement', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  const ctl = setupTask4Mock(mock);
  ctl.handlers.settle = () => ({
    status: 500,
    body: {
      successful: false,
      error: { code: 500, message: 'settle unavailable' },
    },
  });
  const srv = await startTask4Server(t, 3948, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const orderBefore = readOrders(srv).find((o) => o.id === created.orderId);

  const res = await postTorobPayCallback(srv.base, {
    transactionId: created.trackingCode,
    state: 'OK',
    amount: String(orderBefore.amount * 10),
  });
  assert.equal(res.status, 302);
  const url = new URL(res.location);
  assert.equal(url.searchParams.get('payment'), 'success');
  assert.equal(url.searchParams.get('code'), created.trackingCode);
  assert.equal(url.searchParams.get('ref'), 'torob-ref-1');
  assert.ok(!res.location.includes('pay-tok-'));

  const order = readOrders(srv).find((o) => o.id === created.orderId);
  assert.equal(order.status, 'paid');
  assert.equal(order.ref_id, 'torob-ref-1');
  assert.equal(order.settlement_status, 'failed');
  assert.ok(
    typeof order.settle_error === 'string' && order.settle_error.length > 0,
  );
  assert.equal(order.settled_at ?? null, null);
  assert.equal(order.verify_started_at ?? null, null);
  assert.ok(mock.count('/api/online/payment/v1/settle') >= 1);
  assert.equal(mock.count('/api/online/payment/v1/verify'), 1);
  await waitFor(() => (webhook.count() >= 1 ? true : false), 2000);
  assert.equal(webhook.count(), 1);
});

test('concurrent OK callbacks wait and both redirect success', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  const ctl = setupTask4Mock(mock);
  let releaseVerify;
  const gate = new Promise((resolve) => {
    releaseVerify = resolve;
  });
  ctl.handlers.verify = async () => {
    await gate;
    return {
      body: {
        successful: true,
        response: { transactionId: 'torob-ref-concurrent' },
      },
    };
  };
  const srv = await startTask4Server(t, 3949, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const orderBefore = readOrders(srv).find((o) => o.id === created.orderId);
  const fields = {
    transactionId: created.trackingCode,
    state: 'OK',
    amount: String(orderBefore.amount * 10),
  };

  const firstPromise = postTorobPayCallback(srv.base, fields);
  const verifyStarted = await waitFor(
    () => (mock.count('/api/online/payment/v1/verify') >= 1 ? true : false),
    2000,
  );
  assert.equal(verifyStarted, true);
  const secondPromise = postTorobPayCallback(srv.base, fields);
  await sleep(150);
  releaseVerify();

  const [first, second] = await Promise.all([firstPromise, secondPromise]);
  for (const res of [first, second]) {
    assert.equal(res.status, 302);
    const url = new URL(res.location);
    assert.equal(
      url.origin + url.pathname,
      'https://shop.example.test/checkout/',
    );
    assert.equal(url.searchParams.get('payment'), 'success');
    assert.equal(url.searchParams.get('code'), created.trackingCode);
    assert.equal(url.searchParams.get('ref'), 'torob-ref-concurrent');
    assert.ok(!res.location.includes('pay-tok-'));
  }

  assert.equal(mock.count('/api/online/payment/v1/verify'), 1);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 1);
  await waitFor(() => (webhook.count() >= 1 ? true : false), 2000);
  await sleep(150);
  assert.equal(webhook.count(), 1);
  const order = readOrders(srv).find((o) => o.id === created.orderId);
  assert.equal(order.status, 'paid');
  assert.equal(order.ref_id, 'torob-ref-concurrent');
  assert.equal(order.settlement_status, 'settled');
  assert.equal(order.verify_started_at ?? null, null);
});

test('public track/pending response does not leak token fields', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  const ctl = setupTask4Mock(mock);
  ctl.handlers.status = () => ({
    body: {
      successful: true,
      response: { status: 'PENDING', amount: 0, transactionId: null },
    },
  });
  const srv = await startTask4Server(t, 3950, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const orderBefore = readOrders(srv).find((o) => o.id === created.orderId);
  const trackUrl = `${srv.base}/api/orders/track?code=${encodeURIComponent(
    created.trackingCode,
  )}&mobile=${encodeURIComponent(T4_MOBILE)}`;

  const res = await fetch(trackUrl);
  assert.equal(res.status, 200);
  const text = await res.text();
  const json = JSON.parse(text);
  assert.equal(json.ok, true);
  assert.equal(json.order.status, 'pending');
  assert.equal(json.order.authority, undefined);
  assert.equal(json.order.payment_token, undefined);
  assert.equal(json.order.gateway_transaction_id, undefined);
  assert.ok(!text.includes(orderBefore.authority));
  assert.ok(!text.includes('pay-tok-'));
  assert.ok(!text.includes('"authority"'));
  assert.ok(!text.includes('payment_token'));
  assert.ok(!text.includes('gateway_transaction_id'));
  assert.equal(mock.count('/api/online/payment/v1/status'), 1);
  assert.equal(mock.count('/api/online/payment/v1/verify'), 0);

  const res2 = await fetch(trackUrl);
  assert.equal(res2.status, 200);
  const json2 = await res2.json();
  assert.equal(json2.order.status, 'pending');
  assert.equal(mock.count('/api/online/payment/v1/status'), 1);
  const order = readOrders(srv).find((o) => o.id === created.orderId);
  assert.ok(order.last_reconciled_at);
});

test('Zarinpal verify routes ignore TorobPay order authority', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  setupTask4Mock(mock);
  const srv = await startTask4Server(t, 3952, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const before = readOrders(srv);
  const target = before.find((o) => o.id === created.orderId);
  const token = target.authority;
  assert.equal(token, `pay-tok-${created.trackingCode}`);
  assert.equal(target.status, 'pending');

  const unknownRes = await fetch(
    `${srv.base}/api/payment/verify?Authority=unknown-token&Status=OK`,
    { redirect: 'manual' },
  );
  assert.equal(unknownRes.status, 302);
  const unknownUrl = new URL(unknownRes.headers.get('location'));

  const checkGet = async (statusQuery) => {
    const res = await fetch(
      `${srv.base}/api/payment/verify?Authority=${encodeURIComponent(
        token,
      )}&Status=${statusQuery}`,
      { redirect: 'manual' },
    );
    assert.equal(res.status, 302);
    const location = res.headers.get('location');
    const url = new URL(location);
    assert.equal(
      url.origin + url.pathname,
      unknownUrl.origin + unknownUrl.pathname,
    );
    assert.equal(url.searchParams.get('payment'), 'fail');
    assert.equal(url.searchParams.get('ref'), null);
    assert.equal(url.searchParams.get('code'), null);
    assert.equal(
      url.searchParams.has('authority'),
      unknownUrl.searchParams.has('authority'),
    );
    assert.ok(!location.includes('ref='));
  };

  await checkGet('OK');
  await checkGet('FAILED');
  await checkGet('NOK');

  const postRes = await fetch(`${srv.base}/api/payment/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ authority: token }),
  });
  assert.equal(postRes.status, 404);
  const postBody = await postRes.json();
  assert.equal(postBody.ok, false);
  assert.equal(postBody.code, 404);

  assert.deepEqual(readOrders(srv), before);
  assert.equal(
    readOrders(srv).find((o) => o.id === created.orderId).status,
    'pending',
  );
  assert.equal(mock.count('/api/online/payment/v1/verify'), 0);
  assert.equal(mock.count('/api/online/payment/v1/status'), 0);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 0);
  await sleep(100);
  assert.equal(webhook.count(), 0);
});

test('OK callback without authority or on failed order redirects fail without side effects', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());
  const webhook = await startWebhookMock();
  t.after(() => webhook.close());
  setupTask4Mock(mock);
  const srv = await startTask4Server(t, 3953, mock, webhook);

  const created = await createTorobPayOrder(srv.base);
  const orders = readOrders(srv);
  const target = orders.find((o) => o.id === created.orderId);
  target.authority = null;
  writeOrders(srv, orders);
  const before = readOrders(srv);
  const rial = String(target.amount * 10);

  const res = await postTorobPayCallback(srv.base, {
    transactionId: created.trackingCode,
    state: 'OK',
    amount: rial,
  });
  assert.equal(res.status, 302);
  const url = new URL(res.location);
  assert.equal(
    url.origin + url.pathname,
    'https://shop.example.test/checkout/',
  );
  assert.equal(url.searchParams.get('payment'), 'fail');
  assert.equal(url.searchParams.get('code'), created.trackingCode);
  assert.equal(url.searchParams.get('ref'), null);
  assert.ok(!res.location.includes('pay-tok-'));
  assert.deepEqual(readOrders(srv), before);
  assert.equal(
    readOrders(srv).find((o) => o.id === created.orderId).status,
    'pending',
  );
  assert.equal(mock.count('/api/online/payment/v1/verify'), 0);
  assert.equal(mock.count('/api/online/payment/v1/status'), 0);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 0);
  await sleep(100);
  assert.equal(webhook.count(), 0);

  const failedOrders = readOrders(srv);
  const failed = failedOrders.find((o) => o.id === created.orderId);
  failed.status = 'failed';
  failed.authority = `pay-tok-${created.trackingCode}`;
  failed.fail_message = 'قبلاً ناموفق شد';
  writeOrders(srv, failedOrders);
  const failedBefore = readOrders(srv);

  const res2 = await postTorobPayCallback(srv.base, {
    transactionId: created.trackingCode,
    state: 'OK',
    amount: rial,
  });
  assert.equal(res2.status, 302);
  const url2 = new URL(res2.location);
  assert.equal(url2.searchParams.get('payment'), 'fail');
  assert.equal(url2.searchParams.get('code'), created.trackingCode);
  assert.equal(url2.searchParams.get('ref'), null);
  assert.ok(!res2.location.includes('pay-tok-'));
  assert.deepEqual(readOrders(srv), failedBefore);
  assert.equal(mock.count('/api/online/payment/v1/verify'), 0);
  assert.equal(mock.count('/api/online/payment/v1/status'), 0);
  assert.equal(mock.count('/api/online/payment/v1/settle'), 0);
  await sleep(100);
  assert.equal(webhook.count(), 0);
});
