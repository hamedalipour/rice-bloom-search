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
