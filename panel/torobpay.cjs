'use strict';

const DEFAULT_BASE_URL = 'https://cpg.torobpay.com';
const DEFAULT_TIMEOUT_MS = 15000;
const TOKEN_EXPIRY_SKEW_MS = 60 * 1000;
const FALLBACK_TOKEN_TTL_MS = 50 * 60 * 1000;

function createTorobPayClient({
  baseUrl,
  credentials,
  fetchImpl,
  now,
  timeoutMs,
} = {}) {
  const rawBase = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  const base = (rawBase || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const creds = credentials && typeof credentials === 'object' ? credentials : {};
  const fetchFn = fetchImpl || globalThis.fetch;
  const nowFn = typeof now === 'function' ? now : Date.now;
  const clientTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : DEFAULT_TIMEOUT_MS;

  const credentialSecrets = [
    creds.clientId,
    creds.clientSecret,
    creds.username,
    creds.password,
  ].filter((v) => typeof v === 'string' && v.length > 0);

  let cachedToken = null;
  let cachedTokenExpiresAt = 0;
  let tokenInFlight = null;

  function redact(message, extraSecrets = []) {
    let out = String(message);
    for (const secret of [...credentialSecrets, ...extraSecrets]) {
      if (typeof secret === 'string' && secret.length > 0 && out.includes(secret)) {
        out = out.split(secret).join('[redacted]');
      }
    }
    return out;
  }

  function makeError(code, message, transient, extraSecrets) {
    return {
      code,
      message: redact(message || 'TorobPay request failed', extraSecrets),
      transient: Boolean(transient),
    };
  }

  function tokenExpiryMs(token) {
    try {
      const payloadPart = String(token).split('.')[1];
      if (payloadPart) {
        const payload = JSON.parse(
          Buffer.from(payloadPart, 'base64url').toString('utf8'),
        );
        if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
          return payload.exp * 1000 - TOKEN_EXPIRY_SKEW_MS;
        }
      }
    } catch {}
    return nowFn() + FALLBACK_TOKEN_TTL_MS;
  }

  function extractEnvelopeError(body) {
    if (!body || typeof body !== 'object') return null;
    const err = body.error;
    if (err && typeof err === 'object') {
      const code = err.code !== undefined ? err.code : 'UPSTREAM_ERROR';
      const message =
        typeof err.message === 'string' && err.message
          ? err.message
          : 'TorobPay request failed';
      return { code, message };
    }
    if (typeof err === 'string' && err) {
      return {
        code: body.code !== undefined ? body.code : 'UPSTREAM_ERROR',
        message: err,
      };
    }
    if (body.successful === false) {
      return {
        code: body.code !== undefined ? body.code : 'UPSTREAM_ERROR',
        message:
          typeof body.message === 'string' && body.message
            ? body.message
            : 'TorobPay request failed',
      };
    }
    return null;
  }

  function isAuthCode(code) {
    return code === 1000 || code === '1000';
  }

  async function fetchAccessToken() {
    const authorization =
      'Basic ' +
      Buffer.from(`${creds.clientId ?? ''}:${creds.clientSecret ?? ''}`).toString(
        'base64',
      );

    let response;
    try {
      response = await fetchFn(`${base}/api/online/v1/oauth/token`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: authorization,
        },
        body: JSON.stringify({
          username: creds.username ?? '',
          password: creds.password ?? '',
        }),
        signal: AbortSignal.timeout(clientTimeoutMs),
      });
    } catch (err) {
      const timedOut =
        err && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return {
        ok: false,
        error: makeError(
          timedOut ? 'TIMEOUT' : 'NETWORK_ERROR',
          timedOut
            ? 'TorobPay token request timed out'
            : 'TorobPay network request failed',
          true,
        ),
      };
    }

    let text;
    try {
      text = await response.text();
    } catch {
      return {
        ok: false,
        error: makeError(
          'NETWORK_ERROR',
          'TorobPay network request failed',
          true,
        ),
      };
    }

    let json;
    let parseError = false;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      parseError = true;
    }

    const status = response.status;
    if (parseError) {
      return {
        ok: false,
        error: makeError(
          status >= 400 ? status : 'INVALID_RESPONSE',
          `TorobPay token endpoint returned invalid JSON (HTTP ${status})`,
          true,
        ),
      };
    }

    const accessToken =
      json && typeof json === 'object'
        ? json.access_token ??
          (json.response && typeof json.response === 'object'
            ? json.response.access_token
            : undefined)
        : undefined;

    if (
      status >= 200 &&
      status < 300 &&
      typeof accessToken === 'string' &&
      accessToken.length > 0
    ) {
      return { ok: true, token: accessToken, expiresAt: tokenExpiryMs(accessToken) };
    }

    const envelope = extractEnvelopeError(json);
    const transient =
      status === 429 || status >= 500
        ? true
        : status >= 400
          ? false
          : !envelope;
    return {
      ok: false,
      error: makeError(
        envelope ? envelope.code : status,
        envelope
          ? envelope.message
          : `TorobPay token request failed (HTTP ${status})`,
        transient,
      ),
    };
  }

  function getAccessToken(force = false) {
    if (!force && cachedToken && nowFn() < cachedTokenExpiresAt) {
      return Promise.resolve({ ok: true, token: cachedToken });
    }
    if (tokenInFlight) return tokenInFlight;

    const pending = fetchAccessToken()
      .then((res) => {
        if (res.ok) {
          cachedToken = res.token;
          cachedTokenExpiresAt = res.expiresAt;
          return { ok: true, token: res.token };
        }
        return { ok: false, error: res.error };
      })
      .finally(() => {
        if (tokenInFlight === pending) tokenInFlight = null;
      });
    tokenInFlight = pending;
    return pending;
  }

  async function refreshAfterAuthFailure(usedToken) {
    if (cachedToken && cachedToken === usedToken) {
      cachedToken = null;
      cachedTokenExpiresAt = 0;
      return getAccessToken(true);
    }
    return getAccessToken(false);
  }

  async function rawRequest(path, { method = 'GET', body, timeoutMs: reqTimeoutMs, token } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const secrets = token ? [token] : [];

    let response;
    try {
      response = await fetchFn(`${base}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(reqTimeoutMs ?? clientTimeoutMs),
      });
    } catch (err) {
      const timedOut =
        err && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return {
        ok: false,
        error: makeError(
          timedOut ? 'TIMEOUT' : 'NETWORK_ERROR',
          timedOut
            ? 'TorobPay request timed out'
            : 'TorobPay network request failed',
          true,
          secrets,
        ),
      };
    }

    let text;
    try {
      text = await response.text();
    } catch {
      return {
        ok: false,
        error: makeError(
          'NETWORK_ERROR',
          'TorobPay network request failed',
          true,
          secrets,
        ),
      };
    }

    const status = response.status;
    let json;
    let parseError = false;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      parseError = true;
    }

    if (parseError) {
      return {
        ok: false,
        authFailure: status === 401,
        error: makeError(
          status >= 400 ? status : 'INVALID_RESPONSE',
          `TorobPay returned invalid JSON (HTTP ${status})`,
          true,
          secrets,
        ),
      };
    }

    const envelope = extractEnvelopeError(json);
    const authFailure =
      status === 401 || (envelope && isAuthCode(envelope.code));

    if (status >= 200 && status < 300) {
      if (json && typeof json === 'object' && json.successful === true) {
        return { ok: true, body: json };
      }
      if (envelope) {
        return {
          ok: false,
          authFailure,
          error: makeError(envelope.code, envelope.message, false, secrets),
        };
      }
      return {
        ok: false,
        authFailure,
        error: makeError(
          'INVALID_RESPONSE',
          `Unexpected TorobPay response (HTTP ${status})`,
          true,
          secrets,
        ),
      };
    }

    const transient = status === 429 || status >= 500;
    return {
      ok: false,
      authFailure,
      error: makeError(
        envelope ? envelope.code : status,
        envelope
          ? envelope.message
          : `TorobPay request failed (HTTP ${status})`,
        transient,
        secrets,
      ),
    };
  }

  async function request(path, { method = 'GET', body, timeoutMs: reqTimeoutMs, retryAuth = true } = {}) {
    const tokenResult = await getAccessToken(false);
    if (!tokenResult.ok) return { ok: false, error: tokenResult.error };

    let result = await rawRequest(path, {
      method,
      body,
      timeoutMs: reqTimeoutMs,
      token: tokenResult.token,
    });

    if (retryAuth && result.authFailure) {
      const refreshed = await refreshAfterAuthFailure(tokenResult.token);
      if (!refreshed.ok) return { ok: false, error: refreshed.error };
      result = await rawRequest(path, {
        method,
        body,
        timeoutMs: reqTimeoutMs,
        token: refreshed.token,
      });
    }

    if (result.ok) return { ok: true, body: result.body };
    return { ok: false, error: result.error };
  }

  function safeBody(body) {
    return body && typeof body === 'object' ? body : {};
  }

  function responseOf(body) {
    const safe = safeBody(body);
    return safe.response && typeof safe.response === 'object'
      ? safe.response
      : {};
  }

  async function eligible(amountRial) {
    const res = await request(
      `/api/online/offer/v1/eligible?amount=${encodeURIComponent(amountRial)}`,
      { method: 'GET' },
    );
    if (!res.ok) {
      return {
        ok: false,
        eligible: false,
        title: '',
        description: '',
        error: res.error,
      };
    }
    const response = responseOf(res.body);
    return {
      ok: true,
      eligible: response.eligible === true,
      title:
        typeof response.title_message === 'string'
          ? response.title_message
          : '',
      description:
        typeof response.description === 'string' ? response.description : '',
    };
  }

  async function createPayment(payload) {
    const res = await request('/api/online/payment/v1/token', {
      method: 'POST',
      body: payload ?? {},
    });
    if (!res.ok) return { ok: false, error: res.error };
    const response = responseOf(res.body);
    const body = safeBody(res.body);
    const paymentToken = response.paymentToken ?? body.paymentToken;
    const paymentPageUrl = response.paymentPageUrl ?? body.paymentPageUrl;
    const out = { ok: true };
    if (paymentToken !== undefined) out.paymentToken = paymentToken;
    if (paymentPageUrl !== undefined) out.paymentPageUrl = paymentPageUrl;
    return out;
  }

  function mapTransactionResult(res) {
    if (!res.ok) return { ok: false, error: res.error };
    const response = responseOf(res.body);
    const body = safeBody(res.body);
    const transactionId = response.transactionId ?? body.transactionId;
    const out = { ok: true };
    if (transactionId !== undefined) out.transactionId = transactionId;
    return out;
  }

  async function verify(paymentToken) {
    const res = await request('/api/online/payment/v1/verify', {
      method: 'POST',
      body: { paymentToken },
    });
    return mapTransactionResult(res);
  }

  async function settle(paymentToken) {
    const res = await request('/api/online/payment/v1/settle', {
      method: 'POST',
      body: { paymentToken },
    });
    return mapTransactionResult(res);
  }

  async function status(paymentToken, options = {}) {
    const reqTimeoutMs =
      options &&
      Number.isFinite(options.timeoutMs) &&
      options.timeoutMs > 0
        ? options.timeoutMs
        : undefined;
    const res = await request(
      `/api/online/payment/v1/status?paymentToken=${encodeURIComponent(paymentToken)}`,
      { method: 'GET', timeoutMs: reqTimeoutMs },
    );
    if (!res.ok) return { ok: false, error: res.error };
    const response = responseOf(res.body);
    const body = safeBody(res.body);
    const transactionId = response.transactionId ?? body.transactionId;
    const out = { ok: true };
    if (response.status !== undefined) out.status = response.status;
    if (response.amount !== undefined) out.amount = response.amount;
    if (transactionId !== undefined) out.transactionId = transactionId;
    return out;
  }

  return { eligible, createPayment, verify, settle, status };
}

module.exports = { createTorobPayClient };
