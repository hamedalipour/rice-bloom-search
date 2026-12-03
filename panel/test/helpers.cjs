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
