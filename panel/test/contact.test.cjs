const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, makeClient } = require('./helpers.cjs');

/**
 * سرور ساختگی بله: هر درخواست sendMessage را ثبت می‌کند تا بدون تماس با
 * سرویس واقعی بفهمیم چه چیزی ارسال شده است.
 */
async function startBaleStub({ fail = false } = {}) {
  const messages = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      if (fail) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end('{"ok":false,"description":"stub failure"}');
        return;
      }
      try {
        messages.push({ path: req.url, body: JSON.parse(raw) });
      } catch {
        messages.push({ path: req.url, body: raw });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true,"result":{"message_id":1}}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    messages,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function baleEnv(stub) {
  return {
    BALE_BOT_TOKEN: '123:test-token',
    BALE_CHAT_ID: '-1001234567890',
    BALE_API_BASE: stub.base,
  };
}

const VALID = {
  name: 'علی رضایی',
  email: 'ali@example.com',
  phone: '۰۹۹۳۴۵۱۱۳۲۱',
  message: 'سلام، قیمت برنج هاشمی ۱۰ کیلویی چنده؟',
};

test('contact form message is delivered to the Bale group', async () => {
  const stub = await startBaleStub();
  const srv = await startServer({ port: 3925, env: baleEnv(stub) });
  try {
    const client = makeClient(srv.base);
    const res = await client.req('/api/contact', { method: 'POST', body: VALID });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);

    assert.equal(stub.messages.length, 1);
    const sent = stub.messages[0];
    assert.match(sent.path, /\/bot123:test-token\/sendMessage$/);
    assert.equal(sent.body.chat_id, '-1001234567890');
    assert.ok(sent.body.text.includes(VALID.name), 'message should include the name');
    assert.ok(sent.body.text.includes(VALID.message), 'message should include the text');
    assert.ok(
      sent.body.text.includes('09934511321'),
      'Persian digits in phone must be normalized',
    );
  } finally {
    await srv.stop();
    await stub.close();
  }
});

test('contact form rejects missing required fields without calling Bale', async () => {
  const stub = await startBaleStub();
  const srv = await startServer({ port: 3926, env: baleEnv(stub) });
  try {
    const client = makeClient(srv.base);
    const res = await client.req('/api/contact', {
      method: 'POST',
      body: { name: 'علی', email: 'ali@example.com', message: '' },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.ok, false);
    assert.equal(stub.messages.length, 0);
  } finally {
    await srv.stop();
    await stub.close();
  }
});

test('contact form reports failure when Bale returns an error', async () => {
  const stub = await startBaleStub({ fail: true });
  const srv = await startServer({ port: 3927, env: baleEnv(stub) });
  try {
    const client = makeClient(srv.base);
    const res = await client.req('/api/contact', { method: 'POST', body: VALID });
    assert.equal(res.status, 502);
    assert.equal(res.json.ok, false);
    assert.ok(res.json.error);
  } finally {
    await srv.stop();
    await stub.close();
  }
});

test('contact form returns 503 when Bale is not configured', async () => {
  const srv = await startServer({
    port: 3928,
    env: { BALE_BOT_TOKEN: '', BALE_CHAT_ID: '' },
  });
  try {
    const client = makeClient(srv.base);
    const res = await client.req('/api/contact', { method: 'POST', body: VALID });
    assert.equal(res.status, 503);
    assert.equal(res.json.ok, false);
  } finally {
    await srv.stop();
  }
});

test('contact form is rate limited per IP', async () => {
  const stub = await startBaleStub();
  const srv = await startServer({ port: 3929, env: baleEnv(stub) });
  try {
    const client = makeClient(srv.base);
    for (let i = 0; i < 5; i += 1) {
      const ok = await client.req('/api/contact', { method: 'POST', body: VALID });
      assert.equal(ok.status, 200, `request ${i + 1} should pass`);
    }
    const blocked = await client.req('/api/contact', { method: 'POST', body: VALID });
    assert.equal(blocked.status, 429);
    assert.equal(stub.messages.length, 5);
  } finally {
    await srv.stop();
    await stub.close();
  }
});

test('very long contact messages stay under the Bale limit', async () => {
  const stub = await startBaleStub();
  const srv = await startServer({ port: 3930, env: baleEnv(stub) });
  try {
    const client = makeClient(srv.base);
    const res = await client.req('/api/contact', {
      method: 'POST',
      body: { ...VALID, message: 'م'.repeat(3500) },
    });
    assert.equal(res.status, 200);
    assert.equal(stub.messages.length, 1);
    assert.ok(stub.messages[0].body.text.length <= 4096);
  } finally {
    await srv.stop();
    await stub.close();
  }
});
