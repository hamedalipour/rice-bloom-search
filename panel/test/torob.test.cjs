const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, makeClient } = require('./helpers.cjs');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

function makeToken(aud, { expOffset = 600, nbfOffset = -60, alg = 'EdDSA' } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg, typ: 'JWT', v: 1 };
  const payload = { aud, exp: now + expOffset, nbf: now + nbfOffset };
  const signingInput = `${b64url(header)}.${b64url(payload)}`;
  const signature = crypto
    .sign(null, Buffer.from(signingInput), privateKey)
    .toString('base64url');
  return `${signingInput}.${signature}`;
}

let srv;
let srvPublic;
let aud;

test.before(async () => {
  srv = await startServer({
    port: 3941,
    env: {
      TOROB_REQUIRE_TOKEN: 'true',
      TOROB_PUBLIC_KEY: PUBLIC_PEM,
      TOROBPAY_CLIENT_ID: 'cid',
      TOROBPAY_CLIENT_SECRET: 'csecret',
      TOROBPAY_USERNAME: 'tuser',
      TOROBPAY_PASSWORD: 'tpass',
      TOROBPAY_BASE_URL: 'http://127.0.0.1:9',
    },
  });
  aud = srv.base.replace(/^https?:\/\//, '');
  srvPublic = await startServer({
    port: 3942,
    env: {
      TOROBPAY_CLIENT_ID: '',
      TOROBPAY_CLIENT_SECRET: '',
      TOROBPAY_USERNAME: '',
      TOROBPAY_PASSWORD: '',
    },
  });
});

test.after(async () => {
  await srv.stop();
  await srvPublic.stop();
});

function postTorob(base, body, token) {
  const headers = {};
  if (token) headers['X-Torob-Token'] = token;
  return makeClient(base).req('/torob_api/v3/products', {
    method: 'POST',
    body,
    headers,
  });
}

const PRODUCT_KEYS = [
  'page_unique',
  'page_url',
  'product_group_id',
  'title',
  'subtitle',
  'current_price',
  'old_price',
  'availability',
  'category_name',
  'image_links',
  'short_desc',
  'spec',
  'guarantee',
  'installment_providers',
  'date_added',
  'date_updated',
].sort();

test('GET on the Torob API path is public and returns 405 JSON', async () => {
  const res = await fetch(srv.base + '/torob_api/v3/products');
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('www-authenticate'), null);
  const body = await res.json();
  assert.match(body.error, /POST/i);
});

test('POST without token returns 401 JSON when a token is required', async () => {
  const res = await postTorob(srv.base, { page: 1, sort: 'date_added_desc' });
  assert.equal(res.status, 401);
  assert.match(res.json.error, /X-Torob-Token/);
});

test('POST with a valid EdDSA Torob token returns 400 for bad bodies', async () => {
  const token = makeToken(aud);
  const res = await postTorob(srv.base, {}, token);
  assert.equal(res.status, 400);
  assert.ok(res.json.error);
});

test('POST with invalid token, wrong aud, wrong alg or expired token returns 401', async () => {
  const body = { page: 1, sort: 'date_added_desc' };
  const cases = [
    makeToken('evil.example.com'),
    makeToken(aud, { expOffset: -120 }),
    makeToken(aud, { alg: 'HS256' }),
    makeToken(aud) + 'x',
    'not-a-jwt',
  ];
  for (const token of cases) {
    const res = await postTorob(srv.base, body, token);
    assert.equal(res.status, 401, `expected 401 for token ${token.slice(0, 20)}`);
    assert.ok(res.json.error);
  }
});

test('page-based list matches Torob API v3 schema and catalog data', async () => {
  const token = makeToken(aud);
  const res = await postTorob(
    srv.base,
    { page: 1, sort: 'date_added_desc' },
    token,
  );
  assert.equal(res.status, 200);
  const out = res.json;
  assert.equal(out.api_version, 'torob_api_v3');
  assert.equal(out.current_page, 1);
  assert.equal(out.total, 20);
  assert.equal(out.max_pages, 1);
  assert.equal(out.next_cursor, null);
  assert.equal(out.products.length, 20);

  for (const p of out.products) {
    assert.deepEqual(Object.keys(p).sort(), PRODUCT_KEYS);
    assert.ok(typeof p.page_unique === 'string' && p.page_unique.length <= 200);
    assert.match(
      p.page_url,
      /^https:\/\/atre-shalizar\.ir\/product\/[a-z0-9-]+\/$/,
    );
    assert.ok(typeof p.title === 'string' && p.title.length <= 500);
    assert.ok(Number.isInteger(p.current_price));
    assert.equal(typeof p.availability, 'boolean');
    assert.ok(Array.isArray(p.image_links) && p.image_links.length >= 1);
    for (const link of p.image_links) {
      assert.match(link, /^https:\/\/atre-shalizar\.ir\/assets\//);
    }
    assert.deepEqual(p.installment_providers, ['torobpay']);
    assert.ok(p.spec && typeof p.spec === 'object' && !Array.isArray(p.spec));
    for (const [k, v] of Object.entries(p.spec)) {
      assert.equal(typeof k, 'string');
      assert.ok(['string', 'number'].includes(typeof v));
    }
    assert.ok(!Number.isNaN(Date.parse(p.date_added)));
    assert.match(p.date_added, /(Z|[+-]\d{2}:?\d{2})$/);
    assert.ok(!Number.isNaN(Date.parse(p.date_updated)));
    assert.match(p.date_updated, /(Z|[+-]\d{2}:?\d{2})$/);
    assert.ok(Date.parse(p.date_updated) >= Date.parse(p.date_added));
  }

  const hashemi = out.products.find(
    (p) => p.page_unique === 'berenj-hashemi-moattar',
  );
  assert.equal(hashemi.current_price, 5300000); // اسلاگ اصلی = بسته ۱۰ کیلویی
  assert.equal(hashemi.availability, true);
  assert.equal(hashemi.category_name, 'برنج هاشمی');
  assert.equal(hashemi.old_price, null);
  assert.equal(
    hashemi.image_links[0],
    'https://atre-shalizar.ir/assets/products/gallery/berenj-hashemi-moattar.webp',
  );

  const chai = out.products.find(
    (p) => p.page_unique === 'chai-siah-lahijan-daraje-yek',
  );
  // قیمت پیش‌فرض صفحه (وزن اول) ملاک است، نه قیمت یک کیلویی یا originalPrice
  assert.equal(chai.current_price, 650000); // اسلاگ اصلی = بسته ۱ کیلویی
  assert.equal(chai.old_price, null);

  // صفحه‌ی بعد از آخرین صفحه خالی است
  const page2 = await postTorob(
    srv.base,
    { page: 2, sort: 'date_added_desc' },
    token,
  );
  assert.equal(page2.status, 200);
  assert.equal(page2.json.current_page, 2);
  assert.equal(page2.json.total, 20);
  assert.equal(page2.json.max_pages, 1);
  assert.deepEqual(page2.json.products, []);
});

test('lookup by page_urls and page_uniques returns only matching live products', async () => {
  const token = makeToken(aud);
  const urls = await postTorob(
    srv.base,
    {
      page_urls: [
        'https://atre-shalizar.ir/product/berenj-hashemi-moattar/',
        'http://www.atre-shalizar.ir/product/badam-astane',
        'https://atre-shalizar.ir/product/deleted-product/',
      ],
    },
    token,
  );
  assert.equal(urls.status, 200);
  assert.equal(urls.json.api_version, 'torob_api_v3');
  assert.equal(urls.json.current_page, 1);
  assert.equal(urls.json.total, 2);
  assert.equal(urls.json.max_pages, 1);
  assert.deepEqual(
    urls.json.products.map((p) => p.page_unique).sort(),
    ['badam-astane', 'berenj-hashemi-moattar'],
  );

  const uniques = await postTorob(
    srv.base,
    { page_uniques: ['gerdoo-toyserkan', 'removed-slug'] },
    token,
  );
  assert.equal(uniques.status, 200);
  assert.equal(uniques.json.total, 1);
  assert.equal(uniques.json.products[0].page_unique, 'gerdoo-toyserkan');

  const missing = await postTorob(
    srv.base,
    { page_uniques: ['removed-slug'] },
    token,
  );
  assert.equal(missing.status, 200);
  assert.equal(missing.json.total, 0);
  assert.equal(missing.json.max_pages, 1);
  assert.deepEqual(missing.json.products, []);
});

test('cursor mode uses product_id_desc and echoes next_cursor correctly', async () => {
  const token = makeToken(aud);
  const first = await postTorob(srv.base, { sort: 'product_id_desc' }, token);
  assert.equal(first.status, 200);
  assert.equal(first.json.api_version, 'torob_api_v3');
  assert.equal(first.json.total, null);
  assert.equal(first.json.max_pages, null);
  assert.equal(first.json.next_cursor, null);
  assert.equal(first.json.current_page, undefined);
  assert.equal(first.json.products.length, 20);

  const afterCursor = await postTorob(
    srv.base,
    { sort: 'product_id_desc', cursor: '10' },
    token,
  );
  assert.equal(afterCursor.status, 200);
  assert.equal(afterCursor.json.products.length, 4);
  assert.deepEqual(
    afterCursor.json.products.map((p) => p.product_group_id),
    ['7', '6', '5', '2'],
    'numeric ids lower than cursor must be returned in descending order',
  );
});

test('invalid requests are rejected with 400 and a JSON error', async () => {
  const token = makeToken(aud);
  const bodies = [
    null,
    [],
    { page: 1 },
    { page: 0, sort: 'date_added_desc' },
    { page: '1', sort: 'date_added_desc' },
    { page: 1, sort: 'unknown_sort' },
    { page: 1, sort: 'product_id_desc' },
    { sort: 'date_added_desc' },
    { sort: 'date_added_desc', cursor: '5' },
    { sort: 'product_id_desc', cursor: '' },
    { page_urls: [] },
    { page_urls: 'https://atre-shalizar.ir/product/badam-astane/' },
    { page_uniques: [] },
    { page_uniques: [123] },
    { page_urls: ['https://atre-shalizar.ir/product/badam-astane/'], page: 1 },
    {
      page_urls: ['https://atre-shalizar.ir/product/badam-astane/'],
      page_uniques: ['badam-astane'],
    },
  ];
  for (const body of bodies) {
    const res = await postTorob(srv.base, body, token);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    assert.ok(res.json.error, 'error body expected');
  }

  const res = await fetch(srv.base + '/torob_api/v3/products', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Torob-Token': token,
    },
    body: '{bad json',
  });
  assert.equal(res.status, 400);
  assert.equal(res.headers.get('content-type').includes('application/json'), true);
  const parsed = await res.json();
  assert.ok(parsed.error);
});

test('public mode serves the catalog without a token when token is not enforced', async () => {
  const res = await postTorob(srvPublic.base, {
    page: 1,
    sort: 'date_added_desc',
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.total, 20);
  assert.equal(res.json.products.length, 20);
  for (const p of res.json.products) {
    assert.equal(p.installment_providers, null);
  }

  // توکن نامعتبر هم در حالت عمومی کاتالوگ را نمی‌بندد
  const withBadToken = await postTorob(
    srvPublic.base,
    { page: 1, sort: 'date_added_desc' },
    'invalid.jwt.value',
  );
  assert.equal(withBadToken.status, 200);
  assert.equal(withBadToken.json.products.length, 20);
});
