const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, makeClient } = require('./helpers.cjs');

// --- ۱) هر محدودیت نرخ سبد جدا دارد و ترافیک یک مسیر باعث قفل ورود نمی‌شود ---
test('rate limit buckets are isolated per limiter', async () => {
  const srv = await startServer({ port: 3915 });
  try {
    const client = makeClient(srv.base);

    // سبد جستجوی سفارش را پر کن (max = 60).
    const trackUrl = '/api/orders/track?code=00000000&mobile=09000000000';
    for (let i = 0; i < 61; i += 1) {
      await client.req(trackUrl);
    }
    const blockedTrack = await client.req(trackUrl);
    assert.equal(blockedTrack.status, 429, 'track limiter should be exhausted');

    // با وجود پر بودن سبد track، ورود باید مستقل و باز باشد.
    const otp = await client.req('/api/auth/request-otp', {
      method: 'POST',
      body: { email: 'isolated@example.com' },
    });
    assert.equal(otp.status, 200, 'auth limiter must not share the track bucket');
  } finally {
    await srv.stop();
  }
});

// --- ۲) هدر X-Forwarded-For ساختگی در حالت مستقیم (بدون پراکسی) نادیده گرفته می‌شود ---
test('spoofed X-Forwarded-For does not bypass the auth IP limit', async () => {
  const srv = await startServer({ port: 3916 });
  try {
    const client = makeClient(srv.base);
    let lastStatus = 0;
    for (let i = 0; i < 16; i += 1) {
      const r = await client.req('/api/auth/request-otp', {
        method: 'POST',
        headers: { 'X-Forwarded-For': `203.0.113.${i + 1}` },
        body: { email: `xff-${i}@example.com` },
      });
      lastStatus = r.status;
    }
    assert.equal(lastStatus, 429, 'distinct spoofed XFF values must not reset the bucket');
  } finally {
    await srv.stop();
  }
});

// --- ۳) فایل دادهٔ خراب باید خطا بدهد و بازنویسی/پاک نشود ---
test('corrupt data file fails closed and is preserved with a backup', async () => {
  const srv = await startServer({ port: 3917 });
  try {
    const client = makeClient(srv.base);
    const first = await client.req('/api/auth/request-otp', {
      method: 'POST',
      body: { email: 'corrupt-a@example.com' },
    });
    assert.equal(first.status, 200);

    const otpFile = path.join(srv.dataDir, 'otp.json');
    fs.writeFileSync(otpFile, 'this is not json', 'utf8');

    const second = await client.req('/api/auth/request-otp', {
      method: 'POST',
      body: { email: 'corrupt-b@example.com' },
    });
    assert.equal(second.status, 500, 'corrupt store must fail closed');
    assert.equal(fs.readFileSync(otpFile, 'utf8'), 'this is not json', 'corrupt file must not be overwritten');

    const backups = fs.readdirSync(srv.dataDir).filter((f) => /^otp\.json\.corrupt-.*\.bak$/.test(f));
    assert.ok(backups.length >= 1, 'a backup of the corrupt file should exist');
  } finally {
    await srv.stop();
  }
});
