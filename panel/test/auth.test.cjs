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
      socket.on('error', () => {});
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
