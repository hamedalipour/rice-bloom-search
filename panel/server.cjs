/**
 * پنل مدیریت محلی — فروشگاه عطر شالیزار
 * ----------------------------------------
 * جایگزین کامل Supabase برای مدیریت محتوا:
 *   - مدیریت محصولات  → src/data/products.json
 *   - مدیریت وبلاگ    → src/data/blogPosts.json
 *   - آپلود تصاویر    → public/assets/{products|blog}/
 *   - انتشار          → git add/commit/push (دیپلوی خودکار با GitHub Actions)
 *
 * اجرا:   node panel/server.cjs
 * آدرس:   http://127.0.0.1:3001   (فقط روی سیستم خودت — بدون احراز هویت لازم)
 *
 * نکته: این سرور هرگز روی اینترنت عمومی دیپلوی نمی‌شود؛ فقط ابزار داخلی لوکال است.
 */

const express = require('express');
const multer = require('multer');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const net = require('net');
const tls = require('tls');
const { execFile } = require('child_process');
const { createTorobPayClient } = require('./torobpay.cjs');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const ASSET_DIRS = {
  products: path.join(PUBLIC_DIR, 'assets', 'products'),
  blog: path.join(PUBLIC_DIR, 'assets', 'blog'),
};
const DATA_FILES = {
  products: path.join(ROOT, 'src', 'data', 'products.json'),
  blogPosts: path.join(ROOT, 'src', 'data', 'blogPosts.json'),
  shipping: path.join(ROOT, 'src', 'data', 'shipping.json'),
};

// ---------------------------------------------------------------
// تنظیمات محیط اجرا
// روی هاست اشتراکی، متغیرها از cPanel → Setup Node.js App خوانده می‌شوند.
// برای اجرای محلی، فایل .env ریشه پروژه به‌صورت ساده پارس می‌شود.
// ---------------------------------------------------------------
const ENV_FILE = path.join(ROOT, '.env');
if (fs.existsSync(ENV_FILE)) {
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2].trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    )
      v = v.slice(1, -1);
    process.env[m[1]] = v;
  }
}

// Passenger (cPanel) مسیر سوکت یا شماره پورت را در PORT قرار می‌دهد.
// اگر PORT تنظیم شده باشد یعنی روی هاست مدیریت‌شده اجرا می‌شویم و باید همان را bind کنیم.
const PORT_ENV = String(process.env.PORT || '').trim();
const HAS_PORT_ENV = PORT_ENV !== '';
const IS_MANAGED =
  HAS_PORT_ENV ||
  Boolean(process.env.PASSENGER_APP_ENV) ||
  Boolean(process.env.PASSENGER_BASE_URI);
const IS_PRODUCTION =
  process.env.NODE_ENV === 'production' ||
  process.env.PASSENGER_APP_ENV === 'production';
// پشت Passenger/Apache هستیم؟ فقط در این حالت هدر X-Forwarded-For قابل اعتماد است.
const BEHIND_PASSENGER =
  Boolean(process.env.PASSENGER_APP_ENV) ||
  Boolean(process.env.PASSENGER_BASE_URI);
const PORT = Number(PORT_ENV) || 3001;
const HOST = process.env.HOST || '127.0.0.1';

const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || '';
const ADMIN_ALLOW_IPS = (process.env.ADMIN_ALLOW_IPS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if ((IS_MANAGED || IS_PRODUCTION) && !ADMIN_PASS) {
  console.error(
    '❌ ADMIN_PASS تنظیم نشده است. اجرای پنل روی سرور عمومی بدون رمز مجاز نیست.',
  );
  process.exit(1);
}

const ZARINPAL_MERCHANT_ID = process.env.ZARINPAL_MERCHANT_ID || '';
const ZARINPAL_SANDBOX = process.env.ZARINPAL_SANDBOX !== 'false';
if ((IS_MANAGED || IS_PRODUCTION) && ZARINPAL_SANDBOX) {
  // پیش‌فرض sandbox است؛ روی سرور واقعی اگر ZARINPAL_SANDBOX=false نباشد
  // پرداخت‌ها تستی می‌مانند و پولی جابه‌جا نمی‌شود.
  console.warn(
    '⚠️ زرین‌پال در حالت sandbox است؛ برای درگاه واقعی ZARINPAL_SANDBOX=false را در سرور تنظیم کنید.',
  );
}

const TOROBPAY_CLIENT_ID = process.env.TOROBPAY_CLIENT_ID || '';
const TOROBPAY_CLIENT_SECRET = process.env.TOROBPAY_CLIENT_SECRET || '';
const TOROBPAY_USERNAME = process.env.TOROBPAY_USERNAME || '';
const TOROBPAY_PASSWORD = process.env.TOROBPAY_PASSWORD || '';
const TOROBPAY_ENABLED = process.env.TOROBPAY_ENABLED !== 'false';
const TOROBPAY_BASE_URL = (
  process.env.TOROBPAY_BASE_URL || 'https://cpg.torobpay.com'
).replace(/\/+$/, '');

function isTorobPayConfigured() {
  return (
    TOROBPAY_ENABLED &&
    typeof TOROBPAY_CLIENT_ID === 'string' &&
    TOROBPAY_CLIENT_ID.length > 0 &&
    typeof TOROBPAY_CLIENT_SECRET === 'string' &&
    TOROBPAY_CLIENT_SECRET.length > 0 &&
    typeof TOROBPAY_USERNAME === 'string' &&
    TOROBPAY_USERNAME.length > 0 &&
    typeof TOROBPAY_PASSWORD === 'string' &&
    TOROBPAY_PASSWORD.length > 0
  );
}

let torobPayClient = null;
function getTorobPayClient() {
  if (!isTorobPayConfigured()) return null;
  if (!torobPayClient) {
    torobPayClient = createTorobPayClient({
      baseUrl: TOROBPAY_BASE_URL,
      credentials: {
        clientId: TOROBPAY_CLIENT_ID,
        clientSecret: TOROBPAY_CLIENT_SECRET,
        username: TOROBPAY_USERNAME,
        password: TOROBPAY_PASSWORD,
      },
    });
  }
  return torobPayClient;
}

const ALLOWED_ORIGINS = (
  process.env.CORS_ORIGINS ||
  [
    'https://atre-shalizar.ir',
    'https://www.atre-shalizar.ir',
    'http://localhost:8080',
    'http://localhost:5173',
    'http://localhost:4173',
    'http://127.0.0.1:8080',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:4173',
  ].join(',')
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

// ---- دادهٔ پایدار مشتری و پیکربندی ورود با ایمیل ----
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
const AUTH_SECRET = (() => {
  const fromEnv = String(process.env.AUTH_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  // راز پایدار و تصادفی برای هش کدهای یکبارمصرف؛ اگر نباشد یک‌بار ساخته و ذخیره می‌شود.
  const secretFile = path.join(DATA_DIR, 'auth-secret');
  const readSecret = () => {
    try {
      const saved = fs.readFileSync(secretFile, 'utf8').trim();
      return saved || '';
    } catch {
      return '';
    }
  };
  const saved = readSecret();
  if (saved) return saved;
  const generated = crypto.randomBytes(32).toString('hex');
  try {
    // wx: اگر پروسهٔ دیگری هم‌زمان ساخت، همان مقدار او خوانده می‌شود.
    fs.writeFileSync(secretFile, generated + '\n', { mode: 0o600, flag: 'wx' });
    return generated;
  } catch {
    return readSecret() || generated;
  }
})();

const SMTP_HOST = (process.env.SMTP_HOST || '').trim();
const SMTP_PORT = Number(process.env.SMTP_PORT) || 465;
const SMTP_SECURE =
  String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' ||
  (!process.env.SMTP_SECURE && SMTP_PORT === 465);
const SMTP_USER = (process.env.SMTP_USER || '').trim();
const SMTP_PASS = process.env.SMTP_PASS || '';
const SMTP_HELO = (process.env.SMTP_HELO || 'atre-shalizar.ir').trim();
// برای رلهٔ محلی cPanel که گواهی معتبر دامنه ندارد؛ فقط با هاست لوکال استفاده شود.
const SMTP_SERVERNAME = (process.env.SMTP_SERVERNAME || '').trim();
const SMTP_TLS_INSECURE =
  String(process.env.SMTP_TLS_INSECURE || '').toLowerCase() === 'true' &&
  ['127.0.0.1', 'localhost', '::1'].includes(SMTP_HOST);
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

// ---- اطلاع‌رسانی سفارش (بله / تلگرام / وب‌هوک) ----
// هر کانالی که تنظیم شود، بعد از هر پرداخت موفق پیام می‌گیرد.
// بله برای سرورهای ایرانی مطمئن‌ترین گزینه است؛ تلگرام هم پشتیبانی می‌شود.
const TELEGRAM_BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const TELEGRAM_CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();
const BALE_BOT_TOKEN = (process.env.BALE_BOT_TOKEN || '').trim();
const BALE_CHAT_ID = (process.env.BALE_CHAT_ID || '').trim();
const BALE_API_BASE = (process.env.BALE_API_BASE || 'https://tapi.bale.ai')
  .trim()
  .replace(/\/+$/, '');
const ORDER_WEBHOOK_URL = (process.env.ORDER_WEBHOOK_URL || '').trim();

function notifyChannels() {
  const channels = [];
  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) channels.push('telegram');
  if (BALE_BOT_TOKEN && BALE_CHAT_ID) channels.push('bale');
  if (ORDER_WEBHOOK_URL) channels.push('webhook');
  return channels;
}

function frontendBase() {
  return (process.env.FRONTEND_BASE_URL || 'https://atre-shalizar.ir').replace(
    /\/+$/,
    '',
  );
}

function apiPublicBase(req) {
  if (process.env.API_PUBLIC_URL)
    return process.env.API_PUBLIC_URL.replace(/\/+$/, '');
  const host = String(req.get('host') || '');
  const forwarded = String(req.get('x-forwarded-proto') || '')
    .split(',')[0]
    .trim();
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
  const proto = forwarded || (isLocal ? req.protocol : 'https');
  return `${proto}://${host}`;
}

// ---- ساخت متن پیام سفارش ----
function faNumber(n) {
  return Number(n || 0).toLocaleString('fa-IR');
}

/** ارقام فارسی/عربی → انگلیسی (کیبورد کاربر ممکن است فارسی باشد). */
function toEnglishDigits(input) {
  return String(input == null ? '' : input)
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function normalizeMobile(input) {
  let value = toEnglishDigits(input).replace(/[\s()\-.]/g, '');
  if (value.startsWith('+98')) value = '0' + value.slice(3);
  else if (value.startsWith('0098')) value = '0' + value.slice(4);
  else if (value.startsWith('98') && value.length === 12) value = '0' + value.slice(2);
  else if (value.length === 10 && value.startsWith('9')) value = '0' + value;
  return value;
}

function normalizePostalCode(input) {
  return toEnglishDigits(input).replace(/\D/g, '').slice(0, 10);
}

function cleanText(input, max = 500) {
  return String(input == null ? '' : input).trim().slice(0, max);
}

function faDateTime(iso) {
  try {
    return new Date(iso || Date.now()).toLocaleString('fa-IR', {
      timeZone: 'Asia/Tehran',
      dateStyle: 'short',
      timeStyle: 'short',
    });
  } catch (e) {
    return String(iso || '');
  }
}

function orderNotificationText(order) {
  const c = order.customer || {};
  const items = (order.items || [])
    .map(
      (i) =>
        `• ${i.name}${i.weight ? ` (${i.weight})` : ''} × ${faNumber(i.quantity)} = ${faNumber(
          Number(i.unit_price || 0) * Number(i.quantity || 0),
        )} تومان`,
    )
    .join('\n');

  const lines = [
    '🌾 سفارش پرداخت‌شده — عطر شالیزار',
    '',
    `💳 مبلغ: ${faNumber(order.amount)} تومان`,
    `🧾 کد رهگیری پرداخت: ${order.ref_id || '—'}`,
    `🔖 کد پیگیری سفارش: ${order.tracking_code || '—'}`,
    `🕒 زمان: ${faDateTime(order.paid_at)}`,
  ];
  if (order.shipping && order.shipping.method) {
    const s = order.shipping;
    lines.push(
      s.payer === 'customer'
        ? `🚚 ارسال: ${s.label} — هزینه هنگام تحویل با مشتری`
        : `🚚 ارسال: ${s.label} — هزینه ${faNumber(s.cost)} تومان`,
    );
  }
  lines.push(
    '',
    '📦 اقلام:',
    items || '—',
    '',
    `👤 نام: ${c.name || '—'}`,
    `📱 موبایل: ${c.mobile || '—'}`,
  );
  if (c.province || c.city) {
    lines.push(`🗺️ استان/شهر: ${[c.province, c.city].filter(Boolean).join(' — ')}`);
  }
  if (c.address) lines.push(`📍 آدرس: ${c.address}`);
  if (c.postal_code) lines.push(`📮 کد پستی: ${c.postal_code}`);
  if (c.notes) lines.push(`📝 توضیحات: ${c.notes}`);
  if (c.email) lines.push(`✉️ ایمیل: ${c.email}`);
  lines.push('', 'دیدن سفارش‌ها: https://api.atre-shalizar.ir/');

  // سقف پیام تلگرام/بله ۴۰۹۶ کاراکتر است.
  const text = lines.join('\n');
  return text.length > 3900 ? `${text.slice(0, 3900)}…` : text;
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, body: text.slice(0, 300) };
}

async function notifyPaidOrder(order) {
  const channels = notifyChannels();
  if (!channels.length) {
    console.log(
      `سفارش ${order.id} پرداخت شد اما هیچ کانال اطلاع‌رسانی تنظیم نشده است.`,
    );
    return [];
  }

  const text = orderNotificationText(order);
  const results = [];

  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    try {
      const r = await postJson(
        `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
        { chat_id: TELEGRAM_CHAT_ID, text, disable_web_page_preview: true },
      );
      results.push({ channel: 'telegram', ...r });
    } catch (e) {
      results.push({ channel: 'telegram', ok: false, error: e.message });
    }
  }

  if (BALE_BOT_TOKEN && BALE_CHAT_ID) {
    try {
      const r = await postJson(
        `${BALE_API_BASE}/bot${BALE_BOT_TOKEN}/sendMessage`,
        { chat_id: BALE_CHAT_ID, text },
      );
      results.push({ channel: 'bale', ...r });
    } catch (e) {
      results.push({ channel: 'bale', ok: false, error: e.message });
    }
  }

  if (ORDER_WEBHOOK_URL) {
    try {
      const r = await postJson(ORDER_WEBHOOK_URL, {
        event: 'order.paid',
        order,
        text,
      });
      results.push({ channel: 'webhook', ...r });
    } catch (e) {
      results.push({ channel: 'webhook', ok: false, error: e.message });
    }
  }

  for (const r of results) {
    console.log(
      `اطلاع‌رسانی ${r.channel}: ${r.ok ? 'موفق' : `ناموفق (${r.error || r.status || '?'})`}`,
    );
  }
  return results;
}

const app = express();
app.disable('x-powered-by');
// فقط وقتی Passenger/Apache جلوی اپ است به X-Forwarded-For اعتماد می‌کنیم.
app.set('trust proxy', BEHIND_PASSENGER ? 1 : false);

// مسیرهای عمومی: سلامت سرویس و درگاه پرداخت. بقیهٔ پنل رمز می‌خواهد.
function isPublicApi(req) {
  return (
    req.path === '/api/health' ||
    req.path === '/api/contact' ||
    req.path === '/api/orders/track' ||
    req.path === '/torob_api/v3/products' ||
    req.path.startsWith('/api/payment/') ||
    req.path.startsWith('/api/auth/') ||
    req.path.startsWith('/api/me/')
  );
}

function clientIp(req) {
  // req.ip با trust proxy=1 آخرین hop معتبر (IP واقعی اضافه‌شده توسط Apache) را می‌دهد؛
  // مقدار اول X-Forwarded-For قابل جعل است و استفاده نمی‌شود.
  return String(req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

// محدودیت ساده و درون‌حافظه‌ای برای جلوگیری از ساخت انبوه سفارش/درخواست پرداخت
const rateBuckets = new Map();
function rateLimit({ name, windowMs, max, message }) {
  return (req, res, next) => {
    const key = `${name || 'default'}:${clientIp(req)}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);

    if (!bucket || now - bucket.start > windowMs) {
      rateBuckets.set(key, { start: now, count: 1 });
      if (rateBuckets.size > 5000) {
        for (const [k, v] of rateBuckets) {
          if (now - v.start > windowMs) rateBuckets.delete(k);
        }
      }
      return next();
    }

    bucket.count += 1;
    if (bucket.count > max) {
      res.set(
        'Retry-After',
        String(Math.ceil((bucket.start + windowMs - now) / 1000)),
      );
      return res.status(429).json({
        ok: false,
        error: message || 'تعداد درخواست‌ها زیاد است؛ چند دقیقه بعد دوباره تلاش کنید.',
      });
    }
    return next();
  };
}

const paymentRateLimit = rateLimit({
  name: 'payment',
  windowMs: 10 * 60 * 1000,
  max: 30,
});

const torobpayEligibleRateLimit = rateLimit({
  name: 'torobpay-eligible',
  windowMs: 60 * 1000,
  max: 60,
});

// جستجوی سفارش با کد پیگیری + موبایل؛ سقف بالاتر چون کاربر ممکن است
// کد را اشتباه وارد کند، اما همچنان جلوی حدس‌زدن انبوه را می‌گیرد.
const trackRateLimit = rateLimit({
  name: 'track',
  windowMs: 10 * 60 * 1000,
  max: 60,
  message: 'تعداد جستجو زیاد بود؛ چند دقیقه بعد دوباره تلاش کنید.',
});

// فرم تماس عمومی است؛ سقف پایین تا از اسپم در گروه بله جلوگیری شود.
const contactRateLimit = rateLimit({
  name: 'contact',
  windowMs: 10 * 60 * 1000,
  max: 5,
  message: 'تعداد پیام‌های ارسالی زیاد بود؛ چند دقیقه بعد دوباره تلاش کنید.',
});

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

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

/** روز تقویمی به وقت تهران (برای سقف روزانهٔ ارسال کد). */
function tehranDay(ms) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function hashOtp(email, code) {
  return sha256Hex(`${AUTH_SECRET}:${email}:${code}`);
}

/** فقط خود کد را پاک می‌کند؛ شمارندهٔ روزانه و زمان ارسال برای سقف‌ها می‌ماند. */
function clearOtpCode(record) {
  if (!record || typeof record !== 'object') return;
  delete record.code_hash;
  delete record.expires_at;
  delete record.attempts;
}

const corruptBackedUp = new Set();
function readJsonFile(file, fallback) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return fallback;
    throw e;
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed == null ? fallback : parsed;
  } catch {
    // فایل خراب را هرگز با مقدار پیش‌فرض بازنویسی نکن؛ یک نسخهٔ پشتیبان بگیر و خطا بده.
    if (!corruptBackedUp.has(file)) {
      corruptBackedUp.add(file);
      try {
        fs.copyFileSync(file, `${file}.corrupt-${Date.now()}.bak`);
      } catch {}
    }
    throw new Error(`فایل داده خراب است: ${path.basename(file)}`);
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
    // اگر mutator خطای منطقی برگرداند (مثل سقف آدرس)، تغییری روی دیسک ننویس.
    if (!(result && result.error)) writeJsonFile(file, data);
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
  let newest;
  try {
    newest = visibleOrdersFor(user)
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
  } catch {
    // اگر فایل سفارش‌ها خراب باشد، ورود و نمایش پروفایل نباید از کار بیفتد.
    newest = null;
  }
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

function smtpTlsOptions(extra = {}) {
  const options = { ...extra };
  if (SMTP_SERVERNAME) options.servername = SMTP_SERVERNAME;
  if (SMTP_TLS_INSECURE) options.rejectUnauthorized = false;
  return options;
}

function connectSmtp() {
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    const socket = SMTP_SECURE
      ? tls.connect(smtpTlsOptions({ host: SMTP_HOST, port: SMTP_PORT }), () => {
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
    const secure = tls.connect(smtpTlsOptions({ socket }), () => {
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

// سقف تلاش ناموفق ورود ادمین به‌ازای هر IP (ضد brute-force روی Basic Auth)
const adminAuthFailures = new Map();
const ADMIN_AUTH_MAX_FAILURES = 20;
const ADMIN_AUTH_WINDOW_MS = 10 * 60 * 1000;

function basicAuth(req, res, next) {
  if (isPublicApi(req)) return next();
  if (!ADMIN_PASS) return next(); // فقط اجرای لوکال (روی سرور در بالا بلاک شده)

  if (ADMIN_ALLOW_IPS.length && !ADMIN_ALLOW_IPS.includes(clientIp(req))) {
    return res.status(403).type('text/plain').send('Forbidden');
  }

  const ip = clientIp(req);
  const now = Date.now();
  const failure = adminAuthFailures.get(ip);
  if (
    failure &&
    now - failure.start <= ADMIN_AUTH_WINDOW_MS &&
    failure.count >= ADMIN_AUTH_MAX_FAILURES
  ) {
    res.set(
      'Retry-After',
      String(Math.ceil((failure.start + ADMIN_AUTH_WINDOW_MS - now) / 1000)),
    );
    return res
      .status(429)
      .type('text/plain')
      .send('Too many failed login attempts');
  }

  const header = String(req.get('authorization') || '');
  const match = header.match(/^Basic\s+(.+)$/i);
  if (match) {
    const [user, ...rest] = Buffer.from(match[1], 'base64')
      .toString('utf8')
      .split(':');
    const pass = rest.join(':');
    if (safeEqual(user, ADMIN_USER) && safeEqual(pass, ADMIN_PASS)) {
      adminAuthFailures.delete(ip);
      return next();
    }
    // فقط تلاشِ دارای اعتبارنامهٔ غلط شمرده می‌شود؛ درخواست اول بدون هدر نه.
    if (!failure || now - failure.start > ADMIN_AUTH_WINDOW_MS) {
      adminAuthFailures.set(ip, { start: now, count: 1 });
      if (adminAuthFailures.size > 5000) {
        for (const [k, v] of adminAuthFailures) {
          if (now - v.start > ADMIN_AUTH_WINDOW_MS)
            adminAuthFailures.delete(k);
        }
      }
    } else {
      failure.count += 1;
    }
  }

  res.set(
    'WWW-Authenticate',
    'Basic realm="Atre Shalizar Admin", charset="UTF-8"',
  );
  return res.status(401).type('text/plain').send('Authentication required');
}

app.use((req, res, next) => {
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(
  cors({
    credentials: true,
    origin(origin, cb) {
      // درخواست‌های بدون Origin (curl/سرور) و دامنه‌های مجاز عبور می‌کنند.
      if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
      return cb(null, false);
    },
  }),
);
app.use(express.json({ limit: '2mb' }));
app.use(basicAuth);

// پیش‌نمایش تصاویر آپلودشده داخل پنل
app.use('/assets', express.static(path.join(PUBLIC_DIR, 'assets')));

// رابط کاربری پنل — فایل با نام ui.html نگه داشته می‌شود تا وب‌سرور آن را
// به‌صورت static (بدون Basic Auth) سرو نکند؛ همیشه از این مسیر و بعد از
// میدل‌ور احراز هویت ارسال می‌شود. server.cjs و data/ نباید عمومی شوند.
app.get(['/', '/ui.html'], (req, res) =>
  res.sendFile(path.join(__dirname, 'ui.html')),
);

// ---------- IndexNow: اعلام سریع تغییرات به Bing/Yandex/Seznam بعد از هر انتشار ----------
const INDEXNOW_KEY = 'atre-shalizar-idxnow-7f3a9c2e5b8d416a';
const SITE_HOST = 'atre-shalizar.ir';
function pingIndexNow() {
  try {
    const payload = {
      host: SITE_HOST,
      key: INDEXNOW_KEY,
      keyLocation: `https://${SITE_HOST}/${INDEXNOW_KEY}.txt`,
      urlList: [
        `https://${SITE_HOST}/`,
        `https://${SITE_HOST}/shop/`,
        `https://${SITE_HOST}/blog/`,
        `https://${SITE_HOST}/category/berenj/`,
        `https://${SITE_HOST}/category/chai/`,
        ...readJson(DATA_FILES.products).map((p) => `https://${SITE_HOST}/product/${p.slug}/`),
        ...readJson(DATA_FILES.blogPosts)
          .filter((b) => b.published !== false)
          .map((b) => `https://${SITE_HOST}/blog/${b.slug}/`),
      ],
    };
    fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
    })
      .then((r) => console.log(`IndexNow: ${r.status} (${payload.urlList.length} URL اعلام شد)`))
      .catch((e) => console.log('IndexNow ping ناموفق (بی‌اهمیت): ' + e.message));
  } catch (e) {
    console.log('IndexNow ping ناموفق (بی‌اهمیت): ' + e.message);
  }
}

// ---------- ابزارهای کمکی ----------
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
  // اعتبارسنجی قبل از نوشتن: هرگز فایل خراب روی دیسک نگذار
  const serialized = JSON.stringify(data, null, 2) + '\n';
  JSON.parse(serialized); // sanity check
  // نوشتن اتمیک: ابتدا فایل موقت، سپس rename تا با قطع برق فایل نصفه نماند
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, serialized, 'utf8');
  fs.renameSync(tmp, file);
}

function sanitizeFilename(name) {
  return String(name || 'file').replace(/[^a-zA-Z0-9.-]/g, '_');
}

function ensureAssetDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function listAssets(dir, urlPrefix) {
  ensureAssetDir(dir);
  return fs
    .readdirSync(dir)
    .filter((f) => !f.startsWith('.'))
    .map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { filename: f, url: `${urlPrefix}/${f}`, size: st.size, modified: st.mtime };
    })
    .sort((a, b) => b.modified - a.modified);
}

function runGit(args) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd: ROOT, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr, error }),
    );
  });
}

// ---------- Torob API v3 ----------
// مستندات: https://panel.torob.com/s/torobApiV3
// endpoint: POST /torob_api/v3/products  (Content-Type: application/json)
// همهٔ ورودی‌ها در body می‌آیند: page_urls | page_uniques | page+sort | cursor+sort
const TOROB_API_VERSION = 'torob_api_v3';
const TOROB_SITE_BASE = (
  process.env.TOROB_SITE_BASE || 'https://atre-shalizar.ir'
).replace(/\/+$/, '');
const TOROB_PAGE_SIZE = 100;
const TOROB_DEFAULT_DATE_ADDED = '2026-12-25T00:00:00+03:30';
// توکن JWT ترب فقط وقتی هدر X-Torob-Token ارسال شود اعتبارسنجی می‌شود؛
// چون کاتالوگ عمومی است، به‌صورت پیش‌فرض ورودی بدون توکن هم پاسخ می‌گیرد.
// برای اجباری‌کردن توکن: TOROB_REQUIRE_TOKEN=true در .env
const TOROB_REQUIRE_TOKEN = ['1', 'true', 'yes'].includes(
  String(process.env.TOROB_REQUIRE_TOKEN || '').toLowerCase(),
);
const TOROB_PUBLIC_KEY_PEM = (() => {
  const raw = String(process.env.TOROB_PUBLIC_KEY || '').trim() ||
    'MCowBQYDK2VwAyEAt6Mu4T0pBORY11W+QeM35UsmLO3vsf+6yKpFDEImFk0=';
  const normalized = raw.replace(/\\n/g, '\n');
  return normalized.includes('BEGIN PUBLIC KEY')
    ? normalized
    : `-----BEGIN PUBLIC KEY-----\n${normalized}\n-----END PUBLIC KEY-----`;
})();
let torobPublicKey = null;
try {
  torobPublicKey = crypto.createPublicKey(TOROB_PUBLIC_KEY_PEM);
} catch (e) {
  console.warn('[torob] کلید عمومی ترب نامعتبر است: ' + e.message);
}

const TOROB_CATEGORY_NAMES = {
  tarom: 'برنج طارم',
  hashemi: 'برنج هاشمی',
  fajr: 'برنج فجر',
  shirodi: 'برنج شیرودی',
  'chai-siah': 'چای سیاه',
  'chai-chob': 'چای چوب',
  damnoosh: 'دمنوش',
  badam: 'بادام آستانه',
  gerdoo: 'گردو',
};

// date_added باید برای هر محصول ثابت بماند؛ محصولات فعلی از زمان راه‌اندازی
// در ترب همین تاریخ را دارند و محصولات جدید تاریخ فایل محصولات را می‌گیرند.
const TOROB_DATE_ADDED_BY_SLUG = {
  'berenj-hashemi-moattar': TOROB_DEFAULT_DATE_ADDED,
  'chai-siah-lahijan-daraje-yek': TOROB_DEFAULT_DATE_ADDED,
  'chai-bahareh-momtaz-shomal': TOROB_DEFAULT_DATE_ADDED,
  'chai-sabz-barooti-gilan': TOROB_DEFAULT_DATE_ADDED,
  'badam-astane': TOROB_DEFAULT_DATE_ADDED,
  'badam-astane-daraje-yek': TOROB_DEFAULT_DATE_ADDED,
  'gerdoo-toyserkan': TOROB_DEFAULT_DATE_ADDED,
  'gerdoo-bedoon-post': TOROB_DEFAULT_DATE_ADDED,
};

function torobAbsoluteUrl(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return TOROB_SITE_BASE + (s.startsWith('/') ? s : '/' + s);
}

function torobNormalizeUrl(raw) {
  const s = String(raw || '').trim();
  try {
    const u = new URL(s, TOROB_SITE_BASE + '/');
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    let pathname = u.pathname.replace(/\/+/g, '/').replace(/\/+$/, '');
    if (!pathname) pathname = '/';
    return host + pathname;
  } catch {
    return s;
  }
}

function torobAcceptedAudiences(req) {
  const set = new Set(['api.atre-shalizar.ir', 'atre-shalizar.ir']);
  const candidates = [req.get('host'), req.get('x-forwarded-host')];
  try {
    if (process.env.API_PUBLIC_URL) {
      candidates.push(new URL(process.env.API_PUBLIC_URL).host);
    }
  } catch {
    // نادیده بگیر؛ فقط host درخواست بررسی می‌شود
  }
  for (const raw of candidates) {
    const host = String(raw || '').split(',')[0].trim().toLowerCase();
    if (host) set.add(host);
  }
  return set;
}

function verifyTorobToken(req) {
  const token = String(req.get('x-torob-token') || '').trim();
  if (!token) return { ok: false, reason: 'missing X-Torob-Token header' };
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed token' };

  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed token payload' };
  }
  if (!header || header.alg !== 'EdDSA') {
    return { ok: false, reason: 'unexpected token algorithm' };
  }
  if (!torobPublicKey) return { ok: false, reason: 'public key unavailable' };

  let signature;
  try {
    signature = Buffer.from(parts[2], 'base64url');
  } catch {
    return { ok: false, reason: 'malformed token signature' };
  }
  let signatureOk = false;
  try {
    signatureOk = crypto.verify(
      null,
      Buffer.from(parts[0] + '.' + parts[1]),
      torobPublicKey,
      signature,
    );
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) return { ok: false, reason: 'invalid signature' };

  const now = Math.floor(Date.now() / 1000);
  const exp = Number(payload && payload.exp);
  if (!Number.isFinite(exp)) return { ok: false, reason: 'token exp is missing' };
  if (now >= exp + 30) return { ok: false, reason: 'token is expired' };
  if (payload.nbf !== undefined) {
    const nbf = Number(payload.nbf);
    if (Number.isFinite(nbf) && now + 30 < nbf) {
      return { ok: false, reason: 'token is not valid yet' };
    }
  }
  const aud = String((payload && payload.aud) || '').toLowerCase();
  if (!aud || !torobAcceptedAudiences(req).has(aud)) {
    return { ok: false, reason: 'token audience mismatch' };
  }
  return { ok: true };
}

function compareTorobIds(a, b) {
  const x = String(a);
  const y = String(b);
  if (/^\d+$/.test(x) && /^\d+$/.test(y)) {
    const nx = BigInt(x);
    const ny = BigInt(y);
    if (nx < ny) return -1;
    if (nx > ny) return 1;
    return 0;
  }
  return x < y ? -1 : x > y ? 1 : 0;
}

function torobProductEntry(product, updatedAt) {
  const slug = String(product.slug || '').trim();
  if (!slug) return null;

  const weights = (Array.isArray(product.weights) ? product.weights : [])
    .filter(
      (w) =>
        w &&
        w.value !== undefined &&
        Number.isFinite(Number(w.price)) &&
        Number(w.price) > 0,
    )
    .map((w) => ({ value: String(w.value), price: Math.round(Number(w.price)) }));
  const basePrice = Math.round(Number(product.price) || 0);
  const currentPrice = weights.length ? weights[0].price : Math.max(0, basePrice);
  const defaultWeight = weights[0] || null;

  const categoryName = TOROB_CATEGORY_NAMES[product.category] || '';
  const mainImage = torobAbsoluteUrl(product.image);
  const dateAdded = TOROB_DATE_ADDED_BY_SLUG[slug] || updatedAt;
  const dateUpdated =
    Date.parse(updatedAt) >= Date.parse(dateAdded) ? updatedAt : dateAdded;

  const spec = {};
  if (categoryName) spec['دسته‌بندی'] = categoryName;
  if (product.origin) spec['خاستگاه'] = String(product.origin).slice(0, 200);
  if (defaultWeight) spec['وزن'] = defaultWeight.value;
  if (weights.length > 1) {
    spec['وزن‌های موجود'] = weights
      .map((w) => w.value)
      .join('، ')
      .slice(0, 300);
  }

  const shortDesc = String(product.metaDescription || product.description || '')
    .trim()
    .slice(0, 500);
  const availability =
    product.inStock !== undefined
      ? Boolean(product.inStock)
      : product.in_stock !== undefined
        ? Boolean(product.in_stock)
        : true;

  const item = {
    page_unique: slug,
    page_url: `${TOROB_SITE_BASE}/product/${encodeURIComponent(slug)}/`,
    product_group_id:
      product.id !== undefined && product.id !== null
        ? String(product.id)
        : null,
    title: String(product.name || slug).trim().slice(0, 500),
    subtitle: null,
    current_price: currentPrice,
    old_price: null,
    availability,
    category_name: categoryName || null,
    image_links: mainImage ? [mainImage] : [],
    short_desc: shortDesc || null,
    spec,
    guarantee: null,
    installment_providers: isTorobPayConfigured() ? ['torobpay'] : null,
    date_added: dateAdded,
    date_updated: dateUpdated,
  };

  return {
    id: product.id !== undefined && product.id !== null ? String(product.id) : slug,
    slug,
    pageUrl: item.page_url,
    item,
  };
}

function torobCatalog() {
  const products = readJson(DATA_FILES.products);
  let updatedAt = new Date().toISOString();
  try {
    updatedAt = new Date(fs.statSync(DATA_FILES.products).mtimeMs).toISOString();
  } catch {
    // از زمان فعلی استفاده می‌شود
  }
  return (Array.isArray(products) ? products : [])
    .map((p) => torobProductEntry(p || {}, updatedAt))
    .filter(Boolean);
}

function torobSortEntries(entries, sort) {
  const list = entries.slice();
  if (sort === 'product_id_desc') {
    list.sort(
      (a, b) =>
        compareTorobIds(b.id, a.id) || compareTorobIds(b.slug, a.slug),
    );
  } else {
    const field = sort === 'date_updated_desc' ? 'date_updated' : 'date_added';
    list.sort((a, b) => {
      const diff = Date.parse(b.item[field]) - Date.parse(a.item[field]);
      if (Number.isFinite(diff) && diff !== 0) return diff;
      return compareTorobIds(b.id, a.id) || compareTorobIds(b.slug, a.slug);
    });
  }
  return list;
}

function torobLookupResponse(entries) {
  return {
    api_version: TOROB_API_VERSION,
    current_page: 1,
    total: entries.length,
    max_pages: 1,
    next_cursor: null,
    products: entries.map((e) => e.item),
  };
}

function handleTorobProducts(req, res) {
  const token = verifyTorobToken(req);
  if (!token.ok) {
    if (TOROB_REQUIRE_TOKEN) {
      return res.status(401).json({ error: 'unauthorized: ' + token.reason });
    }
    // در حالت عمومی، توکن نامعتبر را فقط لاگ می‌کنیم؛ کاتالوگ عمومی است.
    if (token.reason !== 'missing X-Torob-Token header') {
      console.warn(
        `[torob] درخواست بدون توکن معتبر (${clientIp(req)}): ${token.reason}`,
      );
    }
  }

  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'request body must be a JSON object' });
  }
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
  const hasUrls = has('page_urls');
  const hasUniques = has('page_uniques');

  if (hasUrls && hasUniques) {
    return res.status(400).json({
      error: 'only one of page_urls or page_uniques can be provided',
    });
  }
  if (
    (hasUrls || hasUniques) &&
    (has('page') || has('cursor') || has('sort') || has('limit') || has('size'))
  ) {
    return res.status(400).json({
      error: 'lookup parameters cannot be combined with page, cursor or sort',
    });
  }

  let entries;
  try {
    entries = torobCatalog();
  } catch (e) {
    console.error('[torob] خواندن محصولات ناموفق بود:', e.message);
    return res.status(500).json({ error: 'failed to load products' });
  }

  if (hasUrls) {
    const urls = body.page_urls;
    if (
      !Array.isArray(urls) ||
      urls.length === 0 ||
      !urls.every((u) => typeof u === 'string' && u.trim())
    ) {
      return res
        .status(400)
        .json({ error: 'page_urls must be a non-empty list of strings' });
    }
    const byUrl = new Map();
    for (const e of entries) {
      byUrl.set(torobNormalizeUrl(e.pageUrl), e);
    }
    const seen = new Set();
    const found = [];
    for (const raw of urls) {
      const e = byUrl.get(torobNormalizeUrl(raw));
      if (e && !seen.has(e.slug)) {
        seen.add(e.slug);
        found.push(e);
      }
    }
    return res.json(torobLookupResponse(found));
  }

  if (hasUniques) {
    const uniques = body.page_uniques;
    if (
      !Array.isArray(uniques) ||
      uniques.length === 0 ||
      !uniques.every((u) => typeof u === 'string' && u.trim())
    ) {
      return res.status(400).json({
        error: 'page_uniques must be a non-empty list of strings',
      });
    }
    const byUnique = new Map(entries.map((e) => [e.slug, e]));
    const seen = new Set();
    const found = [];
    for (const raw of uniques) {
      const key = raw.trim();
      const e = byUnique.get(key);
      if (e && !seen.has(e.slug)) {
        seen.add(e.slug);
        found.push(e);
      }
    }
    return res.json(torobLookupResponse(found));
  }

  const sort = typeof body.sort === 'string' ? body.sort.trim() : '';
  if (!sort) {
    return res.status(400).json({ error: 'sort parameter is not provided' });
  }
  const validSorts = ['date_added_desc', 'date_updated_desc', 'product_id_desc'];
  if (!validSorts.includes(sort)) {
    return res.status(400).json({
      error:
        'invalid sort parameter; expected date_added_desc, date_updated_desc or product_id_desc',
    });
  }

  if (has('cursor') || sort === 'product_id_desc') {
    if (has('page') || has('limit') || has('size')) {
      return res.status(400).json({
        error: 'page, limit and size cannot be used with cursor-based pagination',
      });
    }
    if (sort !== 'product_id_desc') {
      return res.status(400).json({
        error: 'cursor-based pagination requires sort=product_id_desc',
      });
    }
    let cursor = null;
    if (has('cursor')) {
      if (typeof body.cursor !== 'string' || !body.cursor.trim()) {
        return res
          .status(400)
          .json({ error: 'cursor must be a non-empty string' });
      }
      cursor = body.cursor.trim();
    }
    const sorted = torobSortEntries(entries, 'product_id_desc');
    const filtered = cursor
      ? sorted.filter((e) => compareTorobIds(e.id, cursor) < 0)
      : sorted;
    const pageItems = filtered.slice(0, TOROB_PAGE_SIZE);
    const nextCursor =
      filtered.length > TOROB_PAGE_SIZE
        ? pageItems[pageItems.length - 1].id
        : null;
    return res.json({
      api_version: TOROB_API_VERSION,
      total: null,
      max_pages: null,
      next_cursor: nextCursor,
      products: pageItems.map((e) => e.item),
    });
  }

  // صفحه‌بندی با page + sort
  if (!has('page')) {
    return res.status(400).json({ error: 'page parameter is not provided' });
  }
  const page = body.page;
  if (!Number.isInteger(page) || page < 1) {
    return res
      .status(400)
      .json({ error: 'page must be an integer greater than or equal to 1' });
  }
  if (sort !== 'date_added_desc' && sort !== 'date_updated_desc') {
    return res.status(400).json({
      error: 'invalid sort parameter for page-based pagination',
    });
  }
  const sorted = torobSortEntries(entries, sort);
  const total = sorted.length;
  const maxPages = Math.max(1, Math.ceil(total / TOROB_PAGE_SIZE));
  const start = (page - 1) * TOROB_PAGE_SIZE;
  const pageItems = sorted.slice(start, start + TOROB_PAGE_SIZE);
  return res.json({
    api_version: TOROB_API_VERSION,
    current_page: page,
    total,
    max_pages: maxPages,
    next_cursor: null,
    products: pageItems.map((e) => e.item),
  });
}

// ---------- مسیرهای API ----------
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'atre-panel',
    time: new Date().toISOString(),
    node: process.version,
    sandbox: ZARINPAL_SANDBOX,
    merchantConfigured: Boolean(ZARINPAL_MERCHANT_ID),
    notifyChannels: notifyChannels(),
  });
});

// ---------- Torob API v3 ----------
// https://panel.torob.com/s/torobApiV3
app.post('/torob_api/v3/products', handleTorobProducts);
app.get('/torob_api/v3/products', (_req, res) => {
  res.set('Allow', 'POST');
  return res.status(405).json({
    error: 'use POST with Content-Type: application/json (Torob API v3)',
  });
});

// خواندن همه داده‌ها
app.get('/api/data', (req, res) => {
  try {
    res.json({
      ok: true,
      products: readJson(DATA_FILES.products),
      blogPosts: readJson(DATA_FILES.blogPosts),
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ذخیره محصول (ایجاد/ویرایش)
app.post('/api/products/save', (req, res) => {
  try {
    const p = req.body || {};
    if (!p.name || !String(p.name).trim()) return res.status(400).json({ ok: false, error: 'نام محصول الزامی است' });
    if (!p.slug || !/^[a-z0-9-]+$/.test(p.slug)) return res.status(400).json({ ok: false, error: 'اسلاگ فقط حروف کوچک انگلیسی، عدد و خط تیره' });
    if (!Number.isFinite(Number(p.price)) || Number(p.price) <= 0) return res.status(400).json({ ok: false, error: 'قیمت نامعتبر است' });

    const items = readJson(DATA_FILES.products);
    const product = {
      id: p.id || crypto.randomUUID(),
      name: String(p.name).trim(),
      slug: String(p.slug).trim(),
      category: String(p.category || 'tarom'),
      price: Number(p.price),
      originalPrice: p.originalPrice ? Number(p.originalPrice) : null,
      image: p.image || '/placeholder.svg',
      description: String(p.description || ''),
      longDescription: String(p.longDescription || ''),
      origin: String(p.origin || ''),
      features: Array.isArray(p.features) ? p.features.filter(Boolean).map(String) : [],
      weights: Array.isArray(p.weights)
        ? p.weights
            .filter((w) => w && w.value)
            .map((w) => ({ value: String(w.value), price: Number(w.price) || Number(p.price) }))
        : [],
      rating: Math.min(5, Math.max(0, Number(p.rating) || 0)),
      reviewCount: Math.max(0, Number(p.reviewCount) || 0),
      inStock: !!p.inStock,
      metaTitle: p.metaTitle ? String(p.metaTitle).trim().slice(0, 70) : null,
      metaDescription: p.metaDescription ? String(p.metaDescription).trim().slice(0, 165) : null,
    };

    const idx = items.findIndex((x) => x.id === product.id);
    if (idx >= 0) items[idx] = { ...items[idx], ...product };
    else items.unshift(product);
    writeJson(DATA_FILES.products, items);
    res.json({ ok: true, products: items });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// حذف محصول
app.post('/api/products/delete', (req, res) => {
  try {
    const { id } = req.body || {};
    if (!id) return res.status(400).json({ ok: false, error: 'شناسه محصول الزامی است' });
    const items = readJson(DATA_FILES.products).filter((x) => x.id !== id);
    writeJson(DATA_FILES.products, items);
    res.json({ ok: true, products: items });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ذخیره مقاله وبلاگ (ایجاد/ویرایش)
app.post('/api/blog/save', (req, res) => {
  try {
    const p = req.body || {};
    if (!p.title || !String(p.title).trim()) return res.status(400).json({ ok: false, error: 'عنوان الزامی است' });
    if (!p.slug || !/^[a-z0-9-]+$/.test(p.slug)) return res.status(400).json({ ok: false, error: 'اسلاگ فقط حروف کوچک انگلیسی، عدد و خط تیره' });

    const items = readJson(DATA_FILES.blogPosts);
    const now = new Date().toISOString();
    const post = {
      id: p.id || crypto.randomUUID(),
      title: String(p.title).trim(),
      slug: String(p.slug).trim(),
      excerpt: String(p.excerpt || ''),
      content: String(p.content || ''),
      featured_image_url: p.featured_image_url || '/placeholder.svg',
      published: !!p.published,
      published_at: p.published ? (p.published_at || now) : null,
      created_at: p.created_at || now,
      updated_at: now,
      meta_title: p.meta_title ? String(p.meta_title) : String(p.title).trim(),
      meta_description: p.meta_description ? String(p.meta_description) : String(p.excerpt || p.title).slice(0, 160),
      tags: p.category ? [String(p.category)] : ['عمومی'],
    };

    const idx = items.findIndex((x) => x.id === post.id);
    if (idx >= 0) items[idx] = { ...items[idx], ...post, id: items[idx].id, created_at: items[idx].created_at };
    else items.unshift(post);
    writeJson(DATA_FILES.blogPosts, items);
    res.json({ ok: true, blogPosts: items });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// حذف مقاله
app.post('/api/blog/delete', (req, res) => {
  try {
    const { id } = req.body || {};
    if (!id) return res.status(400).json({ ok: false, error: 'شناسه مقاله الزامی است' });
    const items = readJson(DATA_FILES.blogPosts).filter((x) => x.id !== id);
    writeJson(DATA_FILES.blogPosts, items);
    res.json({ ok: true, blogPosts: items });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// آپلود تصویر: POST /api/upload/products یا /api/upload/blog
// پسوند فقط از فهرست سفید می‌آید؛ mimetype و نام فایل هر دو قابل جعل‌اند و
// پسوندهایی مثل .html/.svg/.php نباید روی هاست ذخیره و سرو شوند.
const UPLOAD_IMAGE_EXTS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
};
const makeUpload = (dir) =>
  multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => {
        ensureAssetDir(dir);
        cb(null, dir);
      },
      filename: (req, file, cb) =>
        cb(
          null,
          `${Date.now()}-${crypto.randomBytes(3).toString('hex')}${UPLOAD_IMAGE_EXTS[file.mimetype] || '.jpg'}`,
        ),
    }),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) =>
      UPLOAD_IMAGE_EXTS[file.mimetype]
        ? cb(null, true)
        : cb(new Error('فقط فایل تصویری مجاز است')),
  });

['products', 'blog'].forEach((key) => {
  app.post(`/api/upload/${key}`, (req, res) => {
    makeUpload(ASSET_DIRS[key]).single('file')(req, res, (err) => {
      if (err) return res.status(400).json({ ok: false, error: err.message });
      if (!req.file) return res.status(400).json({ ok: false, error: 'فایلی انتخاب نشده است' });
      res.json({ ok: true, url: `/assets/${key}/${req.file.filename}`, filename: req.file.filename });
    });
  });
});

// فهرست تصاویر
app.get('/api/assets/:dir', (req, res) => {
  const dir = ASSET_DIRS[req.params.dir];
  if (!dir) return res.status(400).json({ ok: false, error: 'مسیر نامعتبر' });
  res.json({ ok: true, assets: listAssets(dir, `/assets/${req.params.dir}`) });
});

// حذف تصویر
app.post('/api/assets/delete', (req, res) => {
  try {
    const { dir, filename } = req.body || {};
    const target = ASSET_DIRS[dir];
    if (!target) return res.status(400).json({ ok: false, error: 'مسیر نامعتبر' });
    if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\'))
      return res.status(400).json({ ok: false, error: 'نام فایل نامعتبر است' });
    const fp = path.join(target, filename);
    if (!fs.existsSync(fp)) return res.status(404).json({ ok: false, error: 'فایل یافت نشد' });
    fs.unlinkSync(fp);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// وضعیت گیت
app.get('/api/git/status', async (req, res) => {
  const st = await runGit(['status', '--porcelain', '-b']);
  const log = await runGit(['log', '-3', '--oneline']);
  if (!st.ok) {
    return res.status(500).json({
      ok: false,
      error: st.stderr || 'خطای گیت',
      hint: /Function not implemented|Unable to write/i.test(st.stderr || '')
        ? 'باگ شناخته‌شده گیت روی درایو ReFS است. گیت را به نسخه ۲.۵۰+ آپگرید کن: winget upgrade --id Git.Git'
        : undefined,
    });
  }
  res.json({ ok: true, status: st.stdout, recentCommits: log.stdout });
});

// انتشار: add → commit → push
app.post('/api/git/publish', async (req, res) => {
  if (process.env.ALLOW_GIT_PUBLISH !== 'true') {
    return res.status(403).json({
      ok: false,
      error:
        'انتشار گیت در این سرور غیرفعال است. برای فعال‌سازی ALLOW_GIT_PUBLISH=true را تنظیم کنید.',
    });
  }
  const message =
    (req.body && typeof req.body.message === 'string' && req.body.message.trim()) ||
    `به‌روزرسانی محتوا از پنل مدیریت — ${new Date().toLocaleString('fa-IR')}`;
  const log = [];
  try {
    const add = await runGit(['add', '-A']);
    log.push(add.stdout + add.stderr);
    if (!add.ok) throw Object.assign(new Error('git add ناموفق'), { detail: add.stderr });

    const st = await runGit(['status', '--porcelain']);
    if (!st.stdout.trim()) return res.json({ ok: true, pushed: false, note: 'تغییری برای انتشار وجود ندارد', log });

    const commit = await runGit(['commit', '-m', message]);
    log.push(commit.stdout + commit.stderr);
    if (!commit.ok) throw Object.assign(new Error('git commit ناموفق'), { detail: commit.stderr });

    const push = await runGit(['push', 'origin', 'main']);
    log.push(push.stdout + push.stderr);
    if (!push.ok && /fetch first|rejected|non-fast-forward/i.test(push.stderr + push.stdout)) {
      // ریموت جلوتر است: rebase و تلاش مجدد
      const pull = await runGit(['pull', '--rebase', 'origin', 'main']);
      log.push('⟳ pull --rebase:\n' + pull.stdout + pull.stderr);
      if (!pull.ok)
        return res.status(500).json({
          ok: false,
          pushed: false,
          committed: true,
          error: 'pull --rebase ناموفق بود (احتمالاً تداخل). آن را دستی حل کن.',
          detail: pull.stderr,
          log,
        });
      const push2 = await runGit(['push', 'origin', 'main']);
      log.push(push2.stdout + push2.stderr);
      if (push2.ok) {
        pingIndexNow();
        return res.json({ ok: true, pushed: true, note: 'پس از rebase، تغییرات پوش شد؛ دیپلوی Actions شروع می‌شود.', log });
      }
      return res.status(500).json({
        ok: false,
        pushed: false,
        committed: true,
        error: 'حتی پس از rebase پوش ناموفق بود.',
        detail: push2.stderr,
        log,
      });
    }
    if (!push.ok)
      return res.status(500).json({
        ok: false,
        pushed: false,
        committed: true,
        error: 'کامیت انجام شد ولی push ناموفق بود (اتصال اینترنت/دسترسی را چک کن)',
        detail: push.stderr,
        log,
      });

    pingIndexNow();
    res.json({ ok: true, pushed: true, note: 'تغییرات به گیت‌هاب پوش شد؛ دیپلوی خودکار Actions شروع می‌شود.', log });
  } catch (e) {
    const hint =
      /Function not implemented|Unable to write/i.test(String(e.detail || e.message))
        ? 'باگ شناخته‌شده گیت روی درایو ReFS: گیت را به نسخه ۲.۵۰+ آپگرید کن (winget upgrade --id Git.Git)'
        : undefined;
    res.status(500).json({ ok: false, error: e.message, detail: e.detail, hint, log });
  }
});



// ---------- داده سفارشات ----------
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const ORDERS_DIR = path.dirname(ORDERS_FILE);
if (!fs.existsSync(ORDERS_DIR)) fs.mkdirSync(ORDERS_DIR, { recursive: true });

// تنظیمات زرین‌پال (ZARINPAL_MERCHANT_ID و ZARINPAL_SANDBOX بالای فایل خوانده شده‌اند)
function zarinpalBase() {
  return ZARINPAL_SANDBOX
    ? 'https://sandbox.zarinpal.com/pg/v4/payment'
    : 'https://payment.zarinpal.com/pg/v4/payment';
}
function zarinpalStartUrl(authority) {
  return ZARINPAL_SANDBOX
    ? `https://sandbox.zarinpal.com/pg/StartPay/${authority}`
    : `https://payment.zarinpal.com/pg/StartPay/${authority}`;
}

// ---- صف نوشتن سفارش‌ها: جلوگیری از گم‌شدن سفارش در درخواست‌های هم‌زمان ----
// علاوه بر صف درون‌پروسه، قفل فایلی هم گرفته می‌شود تا چند worker Passenger
// هم‌زمان فایل را بازنویسی نکنند و سفارش از دست نرود.
let ordersQueue = Promise.resolve();
function updateOrders(mutator) {
  const run = async () =>
    withFileLock(ORDERS_FILE, async () => {
      const orders = readJsonOrders();
      const result = await mutator(orders);
      if (!(result && result.error)) writeJsonOrders(orders);
      return result;
    });
  const next = ordersQueue.then(run, run);
  ordersQueue = next.catch(() => {});
  return next;
}

// ---- محاسبهٔ مبلغ در سرور (جلوگیری از دست‌کاری قیمت در مرورگر) ----
function calculateOrderTotal(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('اقلام سفارش ارسال نشده است');
  }
  if (items.length > 50) throw new Error('تعداد اقلام سفارش بیش از حد مجاز است');

  const products = readJson(DATA_FILES.products);
  const normalized = [];
  let total = 0;

  for (const raw of items) {
    const product = products.find(
      (p) =>
        String(p.id) === String(raw && raw.id) ||
        (raw && raw.slug && p.slug === raw.slug),
    );
    if (!product) throw new Error('محصول سفارش یافت نشد');
    if (product.inStock === false) {
      throw new Error(`محصول «${product.name}» موجود نیست`);
    }

    const quantity = Number(raw.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new Error('تعداد محصول نامعتبر است');
    }

    const weights = Array.isArray(product.weights) ? product.weights : [];
    let weightValue = null;
    let unitPrice;

    if (raw.weight) {
      const match = weights.find((w) => w.value === raw.weight);
      if (!match) {
        throw new Error(`وزن انتخابی برای «${product.name}» نامعتبر است`);
      }
      weightValue = match.value;
      unitPrice = Number(match.price);
    } else if (weights.length > 0) {
      weightValue = weights[0].value;
      unitPrice = Number(weights[0].price);
    } else {
      unitPrice = Number(product.price);
    }

    if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
      throw new Error('قیمت محصول نامعتبر است');
    }

    total += unitPrice * quantity;
    normalized.push({
      id: product.id,
      slug: product.slug,
      name: product.name,
      weight: weightValue,
      quantity,
      unit_price: unitPrice,
    });
  }

  return { total, items: normalized };
}

// ---- روش‌های ارسال و هزینهٔ پست (منبع نرخ: src/data/shipping.json) ----
const SHIPPING_FALLBACK = {
  post: {
    label: 'پست پیشتاز',
    payer: 'order',
    baseGrams: 500,
    baseCost: 60000,
    stepGrams: 500,
    stepCost: 25000,
  },
  tipax: { label: 'تیپاکس', payer: 'customer' },
  peyk: {
    label: 'پیک موتوری',
    payer: 'customer',
    availableProvinces: ['تهران'],
    availableCities: ['لاهیجان'],
  },
};

const SHIPPING_METHOD_IDS = ['post', 'tipax', 'peyk'];

function shippingMethods() {
  const config = readJson(DATA_FILES.shipping);
  const methods = config && config.methods;
  if (!methods || typeof methods !== 'object') return SHIPPING_FALLBACK;
  return { ...SHIPPING_FALLBACK, ...methods };
}

/** وزن یک قلم («نیم کیلوگرم»، «1 کیلو گرم»، «۵ کیلوگرم») → گرم */
function weightToGrams(weight) {
  const raw = toEnglishDigits(String(weight == null ? '' : weight).trim())
    .replace(/\u200c/g, ' ')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک');
  if (!raw) return 1000;
  if (raw.includes('نیم')) return 500;

  const gramMatch = raw.match(/([\d.]+)\s*گرم/);
  if (gramMatch) {
    const grams = parseFloat(gramMatch[1]);
    if (grams > 0) return Math.round(grams);
  }

  const kgMatch = raw.match(/([\d.]+)\s*کیلو/);
  if (kgMatch) {
    const kg = parseFloat(kgMatch[1]);
    if (kg > 0) return Math.round(kg * 1000);
  }

  const bare = raw.match(/^([\d.]+)$/);
  if (bare) {
    const kg = parseFloat(bare[1]);
    if (kg > 0) return Math.round(kg * 1000);
  }

  return 1000;
}

function orderWeightGrams(items) {
  return (items || []).reduce(
    (sum, item) =>
      sum + weightToGrams(item.weight) * Math.max(1, Number(item.quantity) || 1),
    0,
  );
}

/** هزینهٔ پست پیشتاز پله‌ای بر اساس وزن */
function postShippingCost(grams, methodConfig) {
  const cfg = methodConfig || SHIPPING_FALLBACK.post;
  const total = Math.max(0, Math.ceil(Number(grams) || 0));
  const baseGrams = Number(cfg.baseGrams) || 500;
  const baseCost = Number(cfg.baseCost) || 0;
  const stepGrams = Number(cfg.stepGrams) || 500;
  const stepCost = Number(cfg.stepCost) || 0;
  if (total <= baseGrams) return baseCost;
  return baseCost + Math.ceil((total - baseGrams) / stepGrams) * stepCost;
}

/**
 * حذف فاصله/نیم‌فاصله و یکسان‌سازی «ی/ک» برای مقایسهٔ نام استان و شهر
 */
function normalizePlaceName(value) {
  return String(value == null ? '' : value)
    .replace(/[\s\u200c\u200f\u200e]/g, '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک');
}

/**
 * پیک موتوری فقط برای استان تهران و شهر لاهیجان فعال است
 * (محدودیت‌ها در src/data/shipping.json قابل تنظیم‌اند).
 */
function isShippingMethodAvailable(id, methodConfig, location) {
  if (id !== 'peyk') return true;
  const cfg = methodConfig || {};
  const provinces = Array.isArray(cfg.availableProvinces) ? cfg.availableProvinces : [];
  const cities = Array.isArray(cfg.availableCities) ? cfg.availableCities : [];
  // اگر محدودیتی تنظیم نشده باشد، پیک برای همه فعال است.
  if (provinces.length === 0 && cities.length === 0) return true;

  const province = normalizePlaceName(location && location.province);
  const city = normalizePlaceName(location && location.city);
  const provinceOk =
    province.length > 0 &&
    provinces.some((p) => normalizePlaceName(p) === province);
  const cityOk =
    city.length > 0 && cities.some((c) => normalizePlaceName(c) === city);
  return provinceOk || cityOk;
}

/**
 * اطلاعات ارسال سفارش: هزینهٔ پست به مبلغ اضافه می‌شود؛ تیپاکس و پیک
 * هزینه‌شان هنگام تحویل با مشتری است.
 */
function shippingInfo(method, items, location) {
  const id = String(method || '').trim();
  if (!SHIPPING_METHOD_IDS.includes(id)) return null;

  const methods = shippingMethods();
  const cfg = methods[id] || SHIPPING_FALLBACK[id] || {};
  if (!isShippingMethodAvailable(id, cfg, location)) return null;

  const grams = orderWeightGrams(items);
  const payer = cfg.payer === 'customer' ? 'customer' : 'order';
  const cost = payer === 'order' ? postShippingCost(grams, cfg) : 0;

  return {
    method: id,
    label: cfg.label || id,
    payer,
    cost,
    grams,
  };
}

// ---- بررسی امکان پرداخت قسطی ترب‌پی (ورودی به تومان) ----
app.get(
  '/api/payment/torobpay/eligible',
  torobpayEligibleRateLimit,
  async (req, res) => {
    try {
      const amount = Number(req.query.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return res.status(200).json({ ok: true, eligible: false });
      }
      const rial = Math.round(amount) * 10;
      if (!Number.isInteger(rial) || rial < 200000 || rial > 1000000000) {
        return res.status(200).json({ ok: true, eligible: false });
      }
      const client = getTorobPayClient();
      if (!client) {
        return res.status(200).json({ ok: true, eligible: false });
      }
      const result = await client.eligible(rial);
      if (result && result.ok && result.eligible === true) {
        return res.status(200).json({
          ok: true,
          eligible: true,
          title: result.title,
          description: result.description,
        });
      }
      if (result && result.error) {
        console.error(
          'TorobPay eligible check failed:',
          result.error.code,
          result.error.message,
        );
      }
      return res.status(200).json({ ok: true, eligible: false });
    } catch (e) {
      console.error(
        'TorobPay eligible endpoint error:',
        (e && (e.code || e.message)) || 'unexpected',
      );
      return res.status(200).json({ ok: true, eligible: false });
    }
  },
);

// ---- ساخت مشترک سفارش پرداخت (اعتبارسنجی، قیمت‌گذاری، ارسال و درج سفارش) ----
// validation/shipping errors as {ok:false,status,body}; pricing errors still throw.
async function buildCheckoutOrder(req, { gateway, callbackUrl }) {
  const {
    amount,
    items,
    description,
    customer_name,
    customer_email,
    customer_mobile,
    customer_address,
    customer_province,
    customer_city,
    customer_postal_code,
    customer_notes,
    shipping_method,
  } = req.body || {};

  // ---- اعتبارسنجی اطلاعات ارسال (سمت سرور، مستقل از اعتبارسنجی مرورگر) ----
  const name = cleanText(customer_name, 120);
  const account = await sessionFromRequest(req).catch(() => null);
  let email = cleanText(customer_email, 120);
  if (account) {
    email = account.user.email;
  } else if (email) {
    email = normalizeEmail(email);
  }
  const mobile = normalizeMobile(customer_mobile);
  const province = cleanText(customer_province, 60);
  const city = cleanText(customer_city, 60);
  const address = cleanText(customer_address, 500);
  const postalCode = normalizePostalCode(customer_postal_code);
  const notes = cleanText(customer_notes, 500);

  const fieldErrors = {};
  if (name.length < 3) fieldErrors.customer_name = 'نام و نام خانوادگی را کامل وارد کنید.';
  if (!/^09\d{9}$/.test(mobile)) fieldErrors.customer_mobile = 'شماره موبایل باید ۱۱ رقم و با ۰۹ شروع شود.';
  if (!province) fieldErrors.customer_province = 'استان را انتخاب کنید.';
  if (city.length < 2) fieldErrors.customer_city = 'نام شهر را وارد کنید.';
  if (address.length < 10) fieldErrors.customer_address = 'آدرس کامل را وارد کنید.';
  if (!/^\d{10}$/.test(postalCode)) fieldErrors.customer_postal_code = 'کد پستی باید ۱۰ رقم باشد.';
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    fieldErrors.customer_email = 'ایمیل معتبر نیست.';
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      status: 400,
      body: {
        ok: false,
        error: 'اطلاعات ارسال کامل نیست. لطفاً فیلدهای مشخص‌شده را اصلاح کنید.',
        fields: fieldErrors,
      },
    };
  }

  // مبلغ نهایی را خود سرور از روی محصولات حساب می‌کند؛ amount کلاینت فقط برای مقایسه است.
  const priced = calculateOrderTotal(items);

  // روش ارسال اجباری است؛ هزینهٔ پست به مبلغ اضافه می‌شود.
  // پیک موتوری فقط برای تهران و لاهیجان مجاز است.
  const shipping = shippingInfo(shipping_method, priced.items, { province, city });
  if (!shipping) {
    const knownMethod = SHIPPING_METHOD_IDS.includes(
      String(shipping_method || '').trim(),
    );
    return {
      ok: false,
      status: 400,
      body: {
        ok: false,
        error: knownMethod
          ? 'پیک موتوری فقط برای تهران و لاهیجان فعال است.'
          : 'روش ارسال را انتخاب کنید (پست پیشتاز، تیپاکس یا پیک موتوری).',
        fields: {
          shipping_method: knownMethod
            ? 'پیک موتوری فقط برای تهران و لاهیجان فعال است؛ روش ارسال دیگری انتخاب کنید.'
            : 'روش ارسال را انتخاب کنید.',
        },
      },
    };
  }

  const payable = priced.total + shipping.cost;
  const clientAmount = Number(amount);
  if (
    Number.isFinite(clientAmount) &&
    clientAmount > 0 &&
    Math.abs(clientAmount - payable) > 1
  ) {
    console.warn('Payment amount mismatch', {
      clientAmount,
      serverAmount: payable,
      itemsTotal: priced.total,
      shippingCost: shipping.cost,
    });
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  // آدرس بازگشت همیشه به همین سرور است؛ از کلاینت گرفته نمی‌شود.
  const order = {
    id,
    created_at: now,
    updated_at: now,
    amount: payable,
    currency: 'IRT',
    status: 'pending',
    payment_gateway: gateway,
    items_total: priced.total,
    shipping: {
      method: shipping.method,
      label: shipping.label,
      cost: shipping.cost,
      payer: shipping.payer,
      weight_grams: shipping.grams,
    },
    items: priced.items,
    customer: {
      name,
      email,
      mobile,
      province,
      city,
      address,
      postal_code: postalCode,
      notes,
    },
    callback_url: callbackUrl,
    description: description || '',
    authority: null,
    ref_id: null,
    paid_at: null,
  };

  await updateOrders((orders) => {
    order.tracking_code = generateTrackingCode(orders);
    if (gateway === 'torobpay') {
      order.gateway_transaction_id = order.tracking_code;
      order.settlement_status = null;
      order.settled_at = null;
      order.settle_error = null;
      order.verify_started_at = null;
      order.verify_error = null;
      order.last_reconciled_at = null;
    }
    orders.unshift(order);
  });

  return { ok: true, order, priced, shipping, payable };
}

// ---- درخواست پرداخت (ساخت سفارش + دریافت Authority از درگاه) ----
app.post('/api/payment/request', paymentRateLimit, async (req, res) => {
  try {
    const rawGateway = req.body ? req.body.gateway : undefined;
    const gateway =
      rawGateway === undefined || rawGateway === null || rawGateway === ''
        ? 'zarinpal'
        : rawGateway;
    if (gateway !== 'zarinpal' && gateway !== 'torobpay') {
      return res.status(400).json({
        ok: false,
        error: 'درگاه پرداخت نامعتبر است',
      });
    }

    if (gateway === 'zarinpal' && !ZARINPAL_MERCHANT_ID) {
      return res.status(500).json({
        ok: false,
        error: 'درگاه پرداخت پیکربندی نشده است (ZARINPAL_MERCHANT_ID)',
      });
    }
    if (gateway === 'torobpay' && !isTorobPayConfigured()) {
      return res.status(503).json({
        ok: false,
        error: 'درگاه ترب‌پی پیکربندی نشده است',
      });
    }

    const description = (req.body && req.body.description) || '';

    if (gateway === 'zarinpal') {
      const callbackUrl = `${apiPublicBase(req)}/api/payment/verify`;
      const built = await buildCheckoutOrder(req, { gateway, callbackUrl });
      if (!built.ok) return res.status(built.status).json(built.body);
      const { order, priced, shipping, payable } = built;
      const id = order.id;

      const payload = {
        merchant_id: ZARINPAL_MERCHANT_ID,
        currency: 'IRT',
        amount: payable,
        callback_url: callbackUrl,
        description: description || `سفارش ${id}`,
        metadata: {
          ...(order.customer.mobile ? { mobile: order.customer.mobile } : {}),
          ...(order.customer.email ? { email: order.customer.email } : {}),
          order_id: id,
        },
      };

      let authority = null;
      let gatewayUrl = null;
      let gatewayMessage = '';

      try {
        const rr = await fetch(`${zarinpalBase()}/request.json`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(payload),
        });
        const data = await rr.json();
        const code = data?.data?.code ?? data?.code;
        authority = data?.data?.authority ?? data?.authority ?? null;
        gatewayMessage =
          data?.data?.message || data?.errors?.[0]?.message || '';

        if (code === 100 && authority) {
          gatewayUrl = zarinpalStartUrl(authority);
          await updateOrders((orders) => {
            const target = orders.find((o) => o.id === id);
            if (target) {
              target.authority = authority;
              target.updated_at = new Date().toISOString();
            }
          });
        } else {
          console.error('ZarinPal request error:', data);
          authority = null;
        }
      } catch (e) {
        console.error('ZarinPal request failed:', e.message);
        gatewayMessage = 'اتصال به درگاه پرداخت برقرار نشد';
      }

      // اگر Authority ساخته نشد، سفارش را pending رها نکن.
      if (!authority) {
        await updateOrders((orders) => {
          const target = orders.find((o) => o.id === id);
          if (target) {
            target.status = 'failed';
            target.updated_at = new Date().toISOString();
            target.fail_message = gatewayMessage || 'ایجاد پرداخت ناموفق بود';
          }
        });
      }

      return res.json({
        ok: Boolean(authority),
        gateway: 'zarinpal',
        authority,
        url: gatewayUrl,
        message: authority
          ? 'درگاه پرداخت ایجاد شد'
          : gatewayMessage || 'اتصال به درگاه پرداخت ناموفق بود',
        orderId: id,
        trackingCode: order.tracking_code || null,
        amount: payable,
        itemsTotal: priced.total,
        shippingCost: shipping.cost,
      });
    }

    // ---- ترب‌پی ----
    const callbackUrl = `${apiPublicBase(req)}/api/payment/torobpay/callback`;
    const built = await buildCheckoutOrder(req, {
      gateway: 'torobpay',
      callbackUrl,
    });
    if (!built.ok) return res.status(built.status).json(built.body);
    const { order, priced, shipping, payable } = built;

    const products = readJson(DATA_FILES.products);
    const catalog = Array.isArray(products) ? products : [];
    const categoryFor = (item) => {
      const product = catalog.find(
        (p) =>
          p &&
          (String(p.id) === String(item.id) ||
            (item.slug && p.slug === item.slug)),
      );
      return product &&
        typeof product.category === 'string' &&
        product.category
        ? product.category
        : 'other';
    };

    const payload = {
      amount: payable * 10,
      paymentMethodTypeDto: 'ONLINE_CREDIT',
      returnURL: callbackUrl,
      transactionId: order.tracking_code,
      customer_full_name: order.customer.name,
      address: order.customer.address,
      postalCode: order.customer.postal_code,
      city: order.customer.city,
      province: order.customer.province,
      registration_phone_number: order.customer.mobile,
      cartList: [
        {
          cartId: order.id,
          totalAmount: payable * 10,
          shippingAmount: shipping.cost * 10,
          taxAmount: 0,
          isTaxIncluded: false,
          isShipmentIncluded: true,
          cartItems: order.items.map((item) => ({
            id: String(item.id),
            count: item.quantity,
            name: item.name,
            category: categoryFor(item),
            amount: item.unit_price * item.quantity * 10,
            commissionType: '0',
          })),
        },
      ],
    };

    const client = getTorobPayClient();
    let paymentToken = null;
    let paymentPageUrl = null;
    let gatewayMessage = '';

    try {
      const result = await client.createPayment(payload);
      if (result && result.ok && result.paymentToken && result.paymentPageUrl) {
        paymentToken = String(result.paymentToken);
        paymentPageUrl = String(result.paymentPageUrl);
      } else {
        const err = result && result.error;
        console.error(
          'TorobPay request error:',
          (err && err.code) || 'INVALID_RESPONSE',
          (err && err.message) || '',
        );
        gatewayMessage =
          (err && typeof err.message === 'string' && err.message) ||
          'ایجاد پرداخت ناموفق بود';
      }
    } catch (e) {
      console.error(
        'TorobPay request failed:',
        (e && (e.code || e.message)) || 'unexpected',
      );
      gatewayMessage = 'اتصال به درگاه پرداخت برقرار نشد';
    }

    if (!paymentToken) {
      await updateOrders((orders) => {
        const target = orders.find((o) => o.id === order.id);
        if (target) {
          target.status = 'failed';
          target.updated_at = new Date().toISOString();
          target.fail_message = gatewayMessage || 'ایجاد پرداخت ناموفق بود';
        }
      });
      return res.json({
        ok: false,
        gateway: 'torobpay',
        message: gatewayMessage || 'ایجاد پرداخت ناموفق بود',
      });
    }

    await updateOrders((orders) => {
      const target = orders.find((o) => o.id === order.id);
      if (target) {
        target.authority = paymentToken;
        target.updated_at = new Date().toISOString();
      }
    });

    return res.json({
      ok: true,
      gateway: 'torobpay',
      authority: paymentToken,
      url: paymentPageUrl,
      message: 'درگاه پرداخت ایجاد شد',
      orderId: order.id,
      trackingCode: order.tracking_code || null,
      amount: payable,
      itemsTotal: priced.total,
      shippingCost: shipping.cost,
    });
  } catch (e) {
    const status = /سفارش|محصول|تعداد|وزن|قیمت/.test(e.message) ? 400 : 500;
    return res.status(status).json({ ok: false, error: e.message });
  }
});

// ---- تایید پرداخت: منطق مشترک برای callback گیت‌وی و درخواست دستی ----
async function verifyAuthority(authority) {
  const found = await updateOrders((orders) => {
    const order = orders.find(
      (o) => o.authority === authority && o.payment_gateway !== 'torobpay',
    );
    if (!order) return { missing: true };
    if (order.status === 'paid') return { order, alreadyPaid: true };
    return { order };
  });

  if (found.missing) {
    return { ok: false, code: 404, message: 'سفارش یافت نشد' };
  }
  if (found.alreadyPaid) {
    return {
      ok: true,
      code: 101,
      message: 'پرداخت قبلاً تایید شده است',
      ref_id: found.order.ref_id,
      tracking_code: found.order.tracking_code || null,
      card_pan: found.order.card_pan || null,
    };
  }

  const order = found.order;
  let code = null;
  let refId = null;
  let cardPan = null;
  let message = '';

  try {
    const rr = await fetch(`${zarinpalBase()}/verify.json`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        merchant_id: ZARINPAL_MERCHANT_ID,
        amount: order.amount,
        authority,
      }),
    });
    const data = await rr.json();
    code = data?.data?.code ?? data?.code ?? null;
    refId = data?.data?.ref_id ?? data?.ref_id ?? null;
    cardPan = data?.data?.card_pan ?? data?.card_pan ?? null;
    message = data?.data?.message || data?.errors?.[0]?.message || '';

    if (code !== 100 && code !== 101) {
      console.error('ZarinPal verify error:', data);
    }
  } catch (e) {
    console.error('ZarinPal verify failed:', e.message);
    message = 'خطا در ارتباط با درگاه پرداخت';
  }

  const paid = code === 100 || code === 101;

  await updateOrders((orders) => {
    const target = orders.find(
      (o) => o.authority === authority && o.payment_gateway !== 'torobpay',
    );
    if (!target) return;
    target.updated_at = new Date().toISOString();
    if (paid) {
      target.status = 'paid';
      target.ref_id = refId || target.ref_id || null;
      target.card_pan = cardPan || target.card_pan || null;
      target.paid_at = target.paid_at || new Date().toISOString();
      target.verify_code = code;
    } else {
      target.status = 'failed';
      target.verify_code = code;
      target.fail_message = message || 'تایید پرداخت ناموفق بود';
    }
  });

  if (paid) {
    const paidOrder = {
      ...order,
      status: 'paid',
      ref_id: refId || order.ref_id || null,
      card_pan: cardPan || order.card_pan || null,
      paid_at: order.paid_at || new Date().toISOString(),
    };
    // بدون await: کاربر نباید برای ارسال پیام، معطلِ درگاه بماند.
    notifyPaidOrder(paidOrder).catch((e) =>
      console.log('اطلاع‌رسانی سفارش ناموفق: ' + e.message),
    );
  }

  return {
    ok: paid,
    code,
    message: paid
      ? 'پرداخت با موفقیت تایید شد'
      : message || 'تایید پرداخت ناموفق بود',
    ref_id: refId,
    tracking_code: order.tracking_code || null,
    card_pan: cardPan,
  };
}

// ---- callback گیت‌وی: زرین‌پال کاربر را با ?Authority=...&Status=OK برمی‌گرداند ----
app.get('/api/payment/verify', async (req, res) => {
  const authority = String(
    req.query.Authority || req.query.authority || '',
  ).trim();
  const status = String(req.query.Status || req.query.status || '').trim();

  const redirectFail = () =>
    res.redirect(
      302,
      `${frontendBase()}/checkout/?payment=fail${
        authority ? `&authority=${encodeURIComponent(authority)}` : ''
      }`,
    );

  if (!authority) return redirectFail();

  if (status && status.toUpperCase() !== 'OK') {
    await updateOrders((orders) => {
      const order = orders.find(
        (o) => o.authority === authority && o.payment_gateway !== 'torobpay',
      );
      if (order && order.status === 'pending') {
        order.status = 'canceled';
        order.updated_at = new Date().toISOString();
      }
    });
    return redirectFail();
  }

  const result = await verifyAuthority(authority);
  if (result.ok) {
    const params = new URLSearchParams({
      payment: 'success',
      authority,
    });
    if (result.tracking_code) params.set('code', result.tracking_code);
    if (result.ref_id) params.set('ref', String(result.ref_id));
    return res.redirect(
      302,
      `${frontendBase()}/checkout/?${params.toString()}`,
    );
  }
  return redirectFail();
});

// ---- تایید دستی (سازگاری با نسخه‌های قبلی/آزمایش) ----
app.post('/api/payment/verify', paymentRateLimit, async (req, res) => {
  try {
    const authority = String((req.body || {}).authority || '').trim();
    if (!authority) {
      return res
        .status(400)
        .json({ ok: false, error: 'شناسه پرداخت ارسال نشده است' });
    }
    const result = await verifyAuthority(authority);
    const status = result.ok ? 200 : result.code === 404 ? 404 : 400;
    return res.status(status).json(result);
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// ---- ترب‌پی: callback، تایید/تسویه، ایدمپوتنسی و تطبیق تنبل ----
const TOROBPAY_VERIFY_CLAIM_TTL_MS = 2 * 60 * 1000;
const TOROBPAY_RECONCILE_THROTTLE_MS = 60 * 1000;
const TOROBPAY_RECONCILE_STATUS_TIMEOUT_MS = 4000;

function isDefinitiveTorobPayVerifyCode(code) {
  return [1005, 1007, 1048, 1099].includes(Number(code));
}

function torobPayErrorText(error, fallback = 'پرداخت ناموفق بود') {
  if (error && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim().slice(0, 500);
  }
  if (error && error.code !== undefined && error.code !== null) {
    return `TorobPay error ${String(error.code).slice(0, 40)}`;
  }
  return fallback;
}

function torobPayCheckoutRedirect(res, payment, order) {
  const params = new URLSearchParams();
  params.set('payment', payment);
  if (order && order.tracking_code) {
    params.set('code', String(order.tracking_code));
  }
  if (payment === 'success' && order && order.ref_id) {
    params.set('ref', String(order.ref_id));
  }
  return res.redirect(302, `${frontendBase()}/checkout/?${params.toString()}`);
}

async function markTorobPayOrderPaid(orderId, { refId, verifyCode } = {}) {
  const result = await updateOrders((orders) => {
    const order = orders.find(
      (o) => o.id === orderId && o.payment_gateway === 'torobpay',
    );
    if (!order) return null;
    if (order.status === 'paid') {
      return { order: { ...order }, transitioned: false };
    }
    const now = new Date().toISOString();
    order.status = 'paid';
    order.paid_at = order.paid_at || now;
    order.updated_at = now;
    const cleanRef =
      refId !== undefined && refId !== null ? String(refId).trim() : '';
    if (cleanRef) {
      order.ref_id = cleanRef.slice(0, 120);
    } else if (!order.ref_id) {
      order.ref_id = order.gateway_transaction_id || null;
    }
    if (verifyCode !== undefined && verifyCode !== null) {
      order.verify_code = verifyCode;
    }
    order.fail_message = null;
    order.verify_error = null;
    order.verify_started_at = null;
    return { order: { ...order }, transitioned: true };
  });
  if (!result || !result.order) return null;
  if (result.transitioned) {
    notifyPaidOrder(result.order).catch((e) =>
      console.log('اطلاع‌رسانی سفارش ناموفق: ' + ((e && e.message) || '')),
    );
  }
  return result;
}

async function markTorobPayOrderFailed(
  orderId,
  { message, verifyCode, verifyError } = {},
) {
  return updateOrders((orders) => {
    const order = orders.find(
      (o) => o.id === orderId && o.payment_gateway === 'torobpay',
    );
    if (!order) return null;
    if (order.status === 'paid') return { ...order };
    const now = new Date().toISOString();
    order.status = 'failed';
    order.updated_at = now;
    const text =
      message !== undefined && message !== null ? String(message).trim() : '';
    if (text) {
      order.fail_message = text.slice(0, 500);
    } else if (!order.fail_message) {
      order.fail_message = 'پرداخت ناموفق بود';
    }
    if (verifyCode !== undefined && verifyCode !== null) {
      order.verify_code = verifyCode;
    }
    const errorText =
      verifyError !== undefined && verifyError !== null
        ? String(verifyError).trim()
        : text;
    if (errorText) order.verify_error = errorText.slice(0, 500);
    order.verify_started_at = null;
    return { ...order };
  });
}

async function markTorobPayOrderSettled(orderId) {
  await updateOrders((orders) => {
    const order = orders.find(
      (o) => o.id === orderId && o.payment_gateway === 'torobpay',
    );
    if (!order || order.status !== 'paid') return;
    if (order.settlement_status === 'settled') return;
    const now = new Date().toISOString();
    order.settlement_status = 'settled';
    order.settled_at = order.settled_at || now;
    order.settle_error = null;
    order.updated_at = now;
  });
}

async function settleTorobPayOrder(orderId) {
  const latestOrder = () =>
    readJsonOrders().find(
      (o) => o.id === orderId && o.payment_gateway === 'torobpay',
    ) || null;
  const client = getTorobPayClient();
  const order = latestOrder();
  if (!client || !order) return order;
  if (
    order.status !== 'paid' ||
    order.settlement_status === 'settled' ||
    !order.authority
  ) {
    return order;
  }

  const token = order.authority;
  const callSettle = async () => {
    try {
      const result = await client.settle(token);
      if (result && typeof result === 'object') return result;
      return {
        ok: false,
        error: {
          code: 'INVALID_RESPONSE',
          message: 'پاسخ نامعتبر از درگاه پرداخت',
          transient: false,
        },
      };
    } catch (e) {
      return {
        ok: false,
        error: {
          code: (e && e.code) || 'UNEXPECTED',
          message: 'اتصال به درگاه پرداخت برقرار نشد',
          transient: true,
        },
      };
    }
  };

  let result = await callSettle();
  if (!result.ok && result.error && result.error.transient) {
    result = await callSettle();
  }

  let settled = Boolean(result.ok);
  let settleError = null;
  if (!settled) {
    const error = result.error || {};
    settleError = torobPayErrorText(error, 'تسویه پرداخت ناموفق بود');
    if (String(error.code) === '1053') {
      let check = null;
      try {
        check = await client.status(token, {
          timeoutMs: TOROBPAY_RECONCILE_STATUS_TIMEOUT_MS,
        });
      } catch (e) {
        check = null;
      }
      if (
        check &&
        check.ok &&
        String(check.status || '').toUpperCase() === 'SETTLE'
      ) {
        settled = true;
        settleError = null;
      }
    }
  }

  await updateOrders((orders) => {
    const target = orders.find(
      (o) => o.id === orderId && o.payment_gateway === 'torobpay',
    );
    if (!target) return;
    // وضعیت پرداخت را هرگز به عقب برنمی‌گردانیم؛ فقط نتیجهٔ تسویه ثبت می‌شود.
    if (target.settlement_status === 'settled') return;
    if (target.status !== 'paid') return;
    const now = new Date().toISOString();
    if (settled) {
      target.settlement_status = 'settled';
      target.settled_at = now;
      target.settle_error = null;
    } else {
      target.settlement_status = 'failed';
      target.settle_error = settleError || 'تسویه پرداخت ناموفق بود';
    }
    target.updated_at = now;
  });
  return latestOrder();
}

async function reconcileTorobPayOrder(orderId, { force = false } = {}) {
  const latestOrder = () =>
    readJsonOrders().find(
      (o) => o.id === orderId && o.payment_gateway === 'torobpay',
    ) || null;
  const client = getTorobPayClient();
  if (!client) return latestOrder();

  const claim = await updateOrders((orders) => {
    const order = orders.find(
      (o) => o.id === orderId && o.payment_gateway === 'torobpay',
    );
    if (!order) return { missing: true };
    if (order.status === 'paid' || !order.authority) {
      return { skip: true };
    }
    const now = Date.now();
    if (!force && order.last_reconciled_at) {
      const last = Date.parse(order.last_reconciled_at);
      if (Number.isFinite(last) && now - last < TOROBPAY_RECONCILE_THROTTLE_MS) {
        return { skip: true };
      }
    }
    order.last_reconciled_at = new Date(now).toISOString();
    return { skip: false, order: { ...order } };
  });
  if (!claim || claim.skip || claim.missing) return latestOrder();

  let statusResult = null;
  try {
    statusResult = await client.status(claim.order.authority, {
      timeoutMs: TOROBPAY_RECONCILE_STATUS_TIMEOUT_MS,
    });
  } catch (e) {
    statusResult = null;
  }
  if (statusResult && statusResult.ok) {
    const status = String(statusResult.status || '').toUpperCase();
    const refId =
      statusResult.transactionId || claim.order.gateway_transaction_id || null;
    if (status === 'SETTLE') {
      const paid = await markTorobPayOrderPaid(orderId, { refId });
      if (paid) await markTorobPayOrderSettled(orderId);
    } else if (status === 'VERIFY') {
      const paid = await markTorobPayOrderPaid(orderId, { refId });
      if (paid) {
        try {
          await settleTorobPayOrder(orderId);
        } catch (e) {
          // وضعیت paid حفظ می‌شود؛ خطای تسویه در settleTorobPayOrder ثبت می‌شود.
        }
      }
    } else if (status === 'REVERT') {
      await markTorobPayOrderFailed(orderId, {
        message: 'پرداخت توسط درگاه لغو شد',
        verifyError: 'پرداخت توسط درگاه لغو شد',
      });
    }
  }
  return latestOrder();
}

// ---- callback ترب‌پی: همیشه 302 به صفحهٔ پرداخت فروشگاه ----
app.post(
  '/api/payment/torobpay/callback',
  express.urlencoded({ extended: false }),
  async (req, res) => {
    let claimedOrderId = null;
    const clearClaim = async () => {
      await updateOrders((orders) => {
        const target = orders.find(
          (o) =>
            o.id === claimedOrderId && o.payment_gateway === 'torobpay',
        );
        if (target && target.verify_started_at) {
          target.verify_started_at = null;
          return;
        }
        return { error: 'noop' };
      });
    };
    try {
      if (!req.is('application/x-www-form-urlencoded')) {
        return torobPayCheckoutRedirect(res, 'fail');
      }
      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? req.body
          : {};
      const transactionId =
        typeof body.transactionId === 'string' ? body.transactionId.trim() : '';
      const state = typeof body.state === 'string' ? body.state.trim() : '';
      const amount = typeof body.amount === 'string' ? body.amount.trim() : '';

      if (!transactionId || !state) {
        return torobPayCheckoutRedirect(res, 'fail');
      }

      const order = readJsonOrders().find(
        (o) =>
          o.payment_gateway === 'torobpay' &&
          String(o.gateway_transaction_id || '') === transactionId,
      );
      if (!order) return torobPayCheckoutRedirect(res, 'fail');

      const expectedRial = Number(order.amount || 0) * 10;
      const parsedAmount = /^\d+$/.test(amount) ? Number(amount) : NaN;
      if (
        !amount ||
        !Number.isSafeInteger(parsedAmount) ||
        !Number.isFinite(expectedRial) ||
        parsedAmount !== expectedRial
      ) {
        console.warn(
          `TorobPay callback amount rejected: order=${order.id} callback=${
            amount ? amount.slice(0, 40) : 'missing'
          } expected=${expectedRial}`,
        );
        return torobPayCheckoutRedirect(res, 'fail', order);
      }

      if (state !== 'OK') {
        if (order.status === 'pending') {
          await markTorobPayOrderFailed(order.id, {
            message: 'پرداخت ناموفق بود',
          });
        }
        const latest =
          readJsonOrders().find((o) => o.id === order.id) || order;
        return torobPayCheckoutRedirect(res, 'fail', latest);
      }

      const client = getTorobPayClient();
      if (!client) return torobPayCheckoutRedirect(res, 'fail', order);

      const claim = await updateOrders((orders) => {
        const current = orders.find(
          (o) =>
            o.id === order.id &&
            o.payment_gateway === 'torobpay' &&
            String(o.gateway_transaction_id || '') === transactionId,
        );
        if (!current) return { missing: true };
        if (current.status === 'paid') {
          return { alreadyPaid: true, order: { ...current } };
        }
        if (current.status === 'failed') {
          return { error: 'failed', failed: true, order: { ...current } };
        }
        const authority =
          typeof current.authority === 'string' ? current.authority.trim() : '';
        if (!authority) {
          return {
            error: 'missing-authority',
            missingAuthority: true,
            order: { ...current },
          };
        }
        const now = Date.now();
        const startedAt = current.verify_started_at
          ? Date.parse(current.verify_started_at)
          : 0;
        if (
          Number.isFinite(startedAt) &&
          startedAt > 0 &&
          now - startedAt < TOROBPAY_VERIFY_CLAIM_TTL_MS
        ) {
          return { busy: true, order: { ...current } };
        }
        current.verify_started_at = new Date(now).toISOString();
        return { claimed: true, order: { ...current } };
      });

      if (!claim || claim.missing) {
        return torobPayCheckoutRedirect(res, 'fail');
      }

      if (claim.failed || claim.missingAuthority) {
        return torobPayCheckoutRedirect(res, 'fail', claim.order);
      }

      if (claim.alreadyPaid) {
        if (claim.order.settlement_status !== 'settled') {
          try {
            await settleTorobPayOrder(order.id);
          } catch (e) {
            // تلاش مجدد تسویه در callback تکراری best-effort است.
          }
        }
        const latest =
          readJsonOrders().find((o) => o.id === order.id) || claim.order;
        return torobPayCheckoutRedirect(res, 'success', latest);
      }

      if (claim.busy) {
        const deadline = Date.now() + 25000;
        let current = claim.order;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          const latest = readJsonOrders().find((o) => o.id === order.id);
          if (!latest) return torobPayCheckoutRedirect(res, 'fail');
          current = latest;
          if (current.status === 'paid') {
            return torobPayCheckoutRedirect(res, 'success', current);
          }
          if (current.status === 'failed') {
            return torobPayCheckoutRedirect(res, 'fail', current);
          }
          if (!current.verify_started_at) {
            return torobPayCheckoutRedirect(res, 'pending', current);
          }
        }
        const latest =
          readJsonOrders().find((o) => o.id === order.id) || current;
        if (latest.status === 'paid') {
          return torobPayCheckoutRedirect(res, 'success', latest);
        }
        if (latest.status === 'failed') {
          return torobPayCheckoutRedirect(res, 'fail', latest);
        }
        return torobPayCheckoutRedirect(res, 'pending', latest);
      }

      // claim.claimed === true: فقط همین callback تایید/تسویه را انجام می‌دهد.
      claimedOrderId = claim.order.id;

      let verifyResult;
      try {
        verifyResult = await client.verify(claim.order.authority);
      } catch (e) {
        verifyResult = {
          ok: false,
          error: {
            code: (e && e.code) || 'UNEXPECTED',
            message: 'تایید پرداخت ناموفق بود',
            transient: true,
          },
        };
      }

      if (verifyResult && verifyResult.ok) {
        const refId =
          verifyResult.transactionId ||
          claim.order.gateway_transaction_id ||
          null;
        const paid = await markTorobPayOrderPaid(claim.order.id, { refId });
        if (!paid) {
          return torobPayCheckoutRedirect(res, 'fail');
        }
        try {
          await settleTorobPayOrder(claim.order.id);
        } catch (e) {
          // paid باقی می‌ماند؛ خطای تسویه داخل settleTorobPayOrder ثبت می‌شود.
        }
        const latest =
          readJsonOrders().find((o) => o.id === claim.order.id) || paid.order;
        return torobPayCheckoutRedirect(res, 'success', latest);
      }

      const verifyError = (verifyResult && verifyResult.error) || {
        code: 'UNKNOWN',
        message: 'تایید پرداخت ناموفق بود',
      };
      const verifyText = torobPayErrorText(verifyError);

      let statusResult = null;
      try {
        statusResult = await client.status(claim.order.authority, {
          timeoutMs: TOROBPAY_RECONCILE_STATUS_TIMEOUT_MS,
        });
      } catch (e) {
        statusResult = null;
      }

      if (statusResult && statusResult.ok) {
        const status = String(statusResult.status || '').toUpperCase();
        const refId =
          statusResult.transactionId ||
          claim.order.gateway_transaction_id ||
          null;
        if (status === 'SETTLE') {
          const paid = await markTorobPayOrderPaid(claim.order.id, { refId });
          if (paid) await markTorobPayOrderSettled(claim.order.id);
        } else if (status === 'VERIFY') {
          const paid = await markTorobPayOrderPaid(claim.order.id, { refId });
          if (paid) {
            try {
              await settleTorobPayOrder(claim.order.id);
            } catch (e) {
              // خطای تسویه در settleTorobPayOrder ثبت می‌شود.
            }
          }
        } else if (status === 'REVERT') {
          await markTorobPayOrderFailed(claim.order.id, {
            message: verifyText,
            verifyCode: verifyError.code,
            verifyError: verifyText,
          });
        } else {
          await updateOrders((orders) => {
            const target = orders.find((o) => o.id === claim.order.id);
            if (!target || target.status === 'paid') return;
            target.verify_code =
              verifyError.code !== undefined ? verifyError.code : null;
            target.verify_error = verifyText;
            target.verify_started_at = null;
            target.updated_at = new Date().toISOString();
          });
        }
      } else if (isDefinitiveTorobPayVerifyCode(verifyError.code)) {
        await markTorobPayOrderFailed(claim.order.id, {
          message: verifyText,
          verifyCode: verifyError.code,
          verifyError: verifyText,
        });
      } else {
        await updateOrders((orders) => {
          const target = orders.find((o) => o.id === claim.order.id);
          if (!target || target.status === 'paid') return;
          target.verify_code =
            verifyError.code !== undefined ? verifyError.code : null;
          target.verify_error = verifyText;
          target.verify_started_at = null;
          target.updated_at = new Date().toISOString();
        });
      }

      const latest =
        readJsonOrders().find((o) => o.id === claim.order.id) || claim.order;
      if (latest.status === 'paid') {
        return torobPayCheckoutRedirect(res, 'success', latest);
      }
      if (latest.status === 'failed') {
        return torobPayCheckoutRedirect(res, 'fail', latest);
      }
      return torobPayCheckoutRedirect(res, 'pending', latest);
    } catch (e) {
      console.error(
        'TorobPay callback error:',
        (e && (e.code || e.name)) || 'unexpected',
      );
      if (!res.headersSent) return torobPayCheckoutRedirect(res, 'fail');
      return undefined;
    } finally {
      if (claimedOrderId) {
        try {
          await clearClaim();
        } catch (e) {
          console.error(
            'TorobPay callback claim cleanup error:',
            (e && (e.code || e.name)) || 'unexpected',
          );
        }
      }
    }
  },
);

// خطاهای بدنه (مثل JSON نامعتبر که پیش از route پارس می‌شود) هم باید 302 شوند.
app.use((err, req, res, next) => {
  if (req.path !== '/api/payment/torobpay/callback') return next(err);
  if (res.headersSent) return next(err);
  console.error(
    'TorobPay callback request error:',
    (err && (err.type || err.code || err.name)) || 'unexpected',
  );
  return torobPayCheckoutRedirect(res, 'fail');
});

// ---- لیست سفارشات (برای مراجع admin) ----
app.get('/api/orders', async (_req, res) => {
  try {
    const initial = readJsonOrders();
    const targets = initial
      .filter(
        (o) =>
          o.payment_gateway === 'torobpay' &&
          o.status !== 'paid' &&
          o.authority,
      )
      .slice(0, 10);
    for (const order of targets) {
      try {
        await reconcileTorobPayOrder(order.id);
      } catch (e) {
        console.error(
          'TorobPay order reconcile failed:',
          (e && (e.code || e.name)) || 'unexpected',
        );
      }
    }
    const orders = readJsonOrders();
    res.json({ ok: true, orders });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---- پیگیری عمومی سفارش (بدون رمز پنل) ----
// با «کد پیگیری ۸ رقمی + موبایل» یا با authority بلافاصله بعد از پرداخت.
app.get('/api/orders/track', trackRateLimit, async (req, res) => {
  try {
    const authority = String(req.query.authority || '').trim();
    const code = String(req.query.code || '').trim();
    const mobile = normalizeMobile(req.query.mobile || '');

    if (!authority && (!/^\d{8}$/.test(code) || !/^09\d{9}$/.test(mobile))) {
      return res.status(400).json({
        ok: false,
        error: 'کد پیگیری ۸ رقمی و شماره موبایل سفارش را وارد کنید.',
      });
    }

    const orders = readJsonOrders();
    let order = authority
      ? orders.find((o) => String(o.authority || '') === authority)
      : orders.find(
          (o) =>
            String(o.tracking_code || '') === code &&
            normalizeMobile((o.customer || {}).mobile) === mobile,
        );

    if (!order) {
      return res.status(404).json({
        ok: false,
        error: 'سفارشی با این مشخصات پیدا نشد. کد پیگیری و شماره موبایل را بررسی کنید.',
      });
    }

    if (
      order.payment_gateway === 'torobpay' &&
      order.status !== 'paid' &&
      order.authority
    ) {
      try {
        const reconciled = await reconcileTorobPayOrder(order.id);
        if (reconciled) {
          order = reconciled;
        } else {
          order = readJsonOrders().find((o) => o.id === order.id) || order;
        }
      } catch (e) {
        console.error(
          'TorobPay track reconcile failed:',
          (e && (e.code || e.name)) || 'unexpected',
        );
      }
    }

    return res.json({ ok: true, order: publicOrderView(order) });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'خطا در خواندن سفارش' });
  }
});

// ---- تغییر وضعیت آماده‌سازی/ارسال سفارش (فقط پنل با رمز) ----
app.post('/api/orders/:id/fulfillment', async (req, res) => {
  try {
    const status = String((req.body || {}).status || '').trim();
    if (!FULFILLMENT_STATUSES.includes(status)) {
      return res.status(400).json({
        ok: false,
        error: 'وضعیت ارسال نامعتبر است (processing / shipped / delivered).',
      });
    }

    const updated = await updateOrders((orders) => {
      const order = orders.find((o) => o.id === req.params.id);
      if (!order) return null;
      order.fulfillment_status = status;
      order.updated_at = new Date().toISOString();
      if (status === 'shipped' && !order.shipped_at) {
        order.shipped_at = new Date().toISOString();
      }
      if (status === 'delivered' && !order.delivered_at) {
        order.delivered_at = new Date().toISOString();
      }
      return {
        id: order.id,
        tracking_code: order.tracking_code || null,
        fulfillment_status: order.fulfillment_status,
      };
    });

    if (!updated) {
      return res.status(404).json({ ok: false, error: 'سفارش پیدا نشد.' });
    }
    return res.json({ ok: true, order: updated });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
});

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

const authIpLimit = rateLimit({ name: 'auth-send', windowMs: 10 * 60 * 1000, max: 15 });
const authVerifyLimit = rateLimit({ name: 'auth-verify', windowMs: 10 * 60 * 1000, max: 40 });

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
    const today = tehranDay(now);
    const code = String(crypto.randomInt(100000, 1000000));

    // بررسی سقف‌ها و ثبت رکورد داخل قفل انجام می‌شود تا چند پروسه هم‌زمان از حد عبور نکنند.
    const reserved = await updateJsonFile(OTP_FILE, {}, (store) => {
      for (const [key, value] of Object.entries(store)) {
        if (!value) continue;
        if (value.expires_at && Date.parse(value.expires_at) <= now) {
          // شمارندهٔ روزانه و زمان آخرین ارسال حفظ می‌شود؛ فقط خود کد منقضی پاک می‌شود.
          clearOtpCode(value);
          if (!value.day && !value.sent_at) delete store[key];
        }
      }
      const existing = store[email];
      if (existing && existing.sent_at && now - Date.parse(existing.sent_at) < OTP_RESEND_MS) {
        return { error: 'resend' };
      }
      if (existing && existing.day === today && Number(existing.day_count || 0) >= OTP_MAX_PER_DAY) {
        return { error: 'daily' };
      }
      store[email] = {
        code_hash: hashOtp(email, code),
        expires_at: new Date(now + OTP_TTL_MS).toISOString(),
        attempts: 0,
        sent_at: new Date(now).toISOString(),
        day: today,
        day_count: (existing && existing.day === today ? Number(existing.day_count || 0) : 0) + 1,
      };
      return { ok: true };
    });

    if (reserved.error === 'resend') {
      return res.status(429).json({ ok: false, error: 'کد قبلی همین الان ارسال شده؛ کمی بعد دوباره تلاش کنید.' });
    }
    if (reserved.error === 'daily') {
      return res.status(429).json({ ok: false, error: 'تعداد درخواست کد امروز زیاد بود؛ فردا دوباره تلاش کنید.' });
    }

    try {
      await sendOtpEmail(email, code);
    } catch (e) {
      const hash = hashOtp(email, code);
      await updateJsonFile(OTP_FILE, {}, (store) => {
        if (store[email] && store[email].code_hash === hash) delete store[email];
      });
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

app.post('/api/auth/verify-otp', authVerifyLimit, trustedOrigin, jsonBodyOnly, async (req, res) => {
  try {
    const email = normalizeEmail((req.body || {}).email);
    const code = String((req.body || {}).code || '').replace(/\D/g, '').slice(0, 6);
    if (!isValidEmail(email) || code.length !== 6) {
      return res.status(400).json({ ok: false, error: 'کد ورود نامعتبر یا منقضی شده است.' });
    }

    const now = Date.now();
    // خواندن، شمردن تلاش و مصرف کد در یک قفل انجام می‌شود تا حدس هم‌زمان از سقف عبور نکند.
    const check = await updateJsonFile(OTP_FILE, {}, (store) => {
      const record = store[email];
      if (!record || !record.code_hash || !record.expires_at || Date.parse(record.expires_at) <= now) {
        return { status: 400 };
      }
      if (Number(record.attempts || 0) >= OTP_MAX_ATTEMPTS) {
        clearOtpCode(record);
        return { status: 429 };
      }
      record.attempts = Number(record.attempts || 0) + 1;
      if (!safeEqual(record.code_hash, hashOtp(email, code))) return { status: 400 };
      clearOtpCode(record);
      return { ok: true };
    });

    if (check.status === 429) {
      return res.status(429).json({ ok: false, error: 'تعداد تلاش زیاد بود؛ کد تازه بگیرید.' });
    }
    if (!check.ok) {
      return res.status(400).json({ ok: false, error: 'کد ورود نامعتبر یا منقضی شده است.' });
    }

    const nowIso = new Date().toISOString();
    const user = await updateJsonFile(USERS_FILE, [], (users) => {
      let found = users.find((u) => u.email === email);
      if (found) {
        found.last_login_at = nowIso;
        found.email_verified_at = found.email_verified_at || nowIso;
        return found;
      }
      let newest = null;
      try {
        newest = readJsonOrders()
          .filter((o) => normalizeEmail((o.customer || {}).email) === email)
          .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
      } catch {
        // فایل سفارش‌ها خراب است؛ ساخت حساب باید همچنان انجام شود.
        newest = null;
      }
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
  let failed = false;
  try {
    const token = parseCookies(req)[AUTH_COOKIE_NAME];
    if (token) {
      const hash = sha256Hex(token);
      await updateJsonFile(SESSIONS_FILE, [], (sessions) => {
        const index = sessions.findIndex((s) => s.token_hash === hash);
        if (index >= 0) sessions.splice(index, 1);
      });
    }
  } catch (e) {
    failed = true;
  }
  // حتی اگر ذخیره‌سازی خطا داد، کوکی مرورگر پاک شود تا کاربر گیر نکند.
  clearSessionCookie(res);
  if (failed) return res.status(500).json({ ok: false, error: 'خطا در خروج.' });
  return res.json({ ok: true });
});

app.get('/api/auth/me', requireCustomer, (req, res) => {
  let orders = [];
  try {
    orders = visibleOrdersFor(req.customer).filter((o) =>
      ['paid', 'pending'].includes(o.status),
    );
  } catch {
    // فایل سفارش‌ها خراب است؛ نشست و ورود نباید قطع شود.
    orders = [];
  }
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

// ---- پروفایل مشتری: سفارش‌ها، اتصال سفارش قدیمی و آدرس‌ها ----
const claimRateLimit = rateLimit({
  name: 'claim',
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
    if (user.addresses.some((a) => a.id !== target.id && sameAddress(a, value))) {
      return { error: 'این آدرس قبلاً در حساب شما ذخیره شده است.' };
    }
    Object.assign(target, value);
    return {
      addresses: user.addresses.map(publicAddress),
      default_address_id: user.default_address_id || null,
    };
  });

  if (result && result.error) return res.status(400).json({ ok: false, error: result.error });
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

// ---- وضعیت کانال‌های اطلاع‌رسانی ----
app.get('/api/notify/status', (_req, res) => {
  res.json({ ok: true, channels: notifyChannels() });
});

// ---- فرم تماس سایت: پیام مشتری به گروه بله ----
function buildContactMessage({ name, email, phone, message }) {
  const lines = ['📩 پیام جدید از فرم تماس', '', `👤 نام: ${name}`];
  if (phone) lines.push(`📞 تماس: ${phone}`);
  if (email) lines.push(`✉️ ایمیل: ${email}`);
  lines.push('', '💬 متن پیام:', message);
  lines.push('', `🕒 ${faDateTime(new Date().toISOString())}`);

  const text = lines.join('\n');
  return text.length > 3900 ? `${text.slice(0, 3900)}…` : text;
}

app.post(
  '/api/contact',
  contactRateLimit,
  trustedOrigin,
  jsonBodyOnly,
  async (req, res) => {
    const body = req.body || {};
    const name = cleanText(body.name, 80);
    const message = cleanText(body.message, 4000);
    const email = normalizeEmail(body.email);
    const rawPhone = cleanText(body.phone, 30);
    const phone = rawPhone ? normalizeMobile(rawPhone) : '';

    if (name.length < 2) {
      return res
        .status(400)
        .json({ ok: false, error: 'نام را کامل وارد کنید.', fields: { name: 'نام را کامل وارد کنید.' } });
    }
    if (message.length < 5) {
      return res.status(400).json({
        ok: false,
        error: 'متن پیام را بنویسید.',
        fields: { message: 'متن پیام را بنویسید.' },
      });
    }
    if (email && !isValidEmail(email)) {
      return res.status(400).json({
        ok: false,
        error: 'ایمیل معتبر نیست.',
        fields: { email: 'ایمیل معتبر نیست.' },
      });
    }
    if (phone && !/^09\d{9}$/.test(phone)) {
      return res.status(400).json({
        ok: false,
        error: 'شماره تماس معتبر نیست.',
        fields: { phone: 'شماره تماس معتبر نیست.' },
      });
    }

    if (!BALE_BOT_TOKEN || !BALE_CHAT_ID) {
      return res.status(503).json({
        ok: false,
        error: 'ارسال پیام موقتاً ممکن نیست؛ لطفاً با تلفن فروشگاه تماس بگیرید.',
      });
    }

    const text = buildContactMessage({ name, email, phone, message });
    try {
      const r = await postJson(`${BALE_API_BASE}/bot${BALE_BOT_TOKEN}/sendMessage`, {
        chat_id: BALE_CHAT_ID,
        text,
      });
      if (!r.ok) {
        console.error(`ارسال پیام فرم تماس به بله ناموفق بود (${r.status}).`);
        return res.status(502).json({
          ok: false,
          error: 'ارسال پیام ناموفق بود؛ لطفاً دوباره تلاش کنید یا تلفنی تماس بگیرید.',
        });
      }
      return res.json({ ok: true });
    } catch (e) {
      console.error('ارسال پیام فرم تماس به بله با خطا مواجه شد:', e.message);
      return res.status(502).json({
        ok: false,
        error: 'ارسال پیام ناموفق بود؛ لطفاً دوباره تلاش کنید یا تلفنی تماس بگیرید.',
      });
    }
  },
);

// ---- ارسال پیام آزمایشی به کانال‌های تنظیم‌شده ----
app.post('/api/notify/test', async (_req, res) => {
  const sample = {
    id: `TEST-${Date.now()}`,
    amount: 325000,
    currency: 'IRT',
    status: 'paid',
    ref_id: 'TEST-000000',
    paid_at: new Date().toISOString(),
    items: [
      {
        name: 'چای سیاه لاهیجان درجه یک (قلم)',
        weight: 'نیم کیلو گرم',
        quantity: 1,
        unit_price: 325000,
      },
    ],
    customer: {
      name: 'پیام آزمایشی',
      mobile: '09120000000',
      address: 'این پیام فقط برای تست اطلاع‌رسانی است.',
    },
  };
  try {
    const results = await notifyPaidOrder(sample);
    if (!results.length) {
      return res.status(400).json({
        ok: false,
        error:
          'هیچ کانال اطلاع‌رسانی تنظیم نشده است. در .env یکی از بله/تلگرام/وب‌هوک را پر کنید.',
      });
    }
    return res.json({ ok: results.some((r) => r.ok), results });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
});

function readJsonOrders() {
  const parsed = readJsonFile(ORDERS_FILE, []);
  return Array.isArray(parsed) ? parsed : [];
}

function writeJsonOrders(data) {
  // حداکثر ۵۰۰۰ سفارش اخیر نگه داشته می‌شود تا فایل بی‌نهایت بزرگ نشود.
  const serialized = JSON.stringify(data.slice(0, 5000), null, 2) + '\n';
  JSON.parse(serialized); // sanity check
  const tmp = `${ORDERS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, serialized, 'utf8');
  fs.renameSync(tmp, ORDERS_FILE);
}

// ---------- پیگیری سفارش: کد ۸ رقمی + وضعیت آماده‌سازی/ارسال ----------
const FULFILLMENT_STATUSES = ['processing', 'shipped', 'delivered'];

/** کد پیگیری ۸ رقمی یکتا برای هر سفارش */
function generateTrackingCode(orders) {
  const used = new Set(
    (orders || []).map((o) => String(o.tracking_code || '')).filter(Boolean),
  );
  for (let i = 0; i < 50; i += 1) {
    const code = String(crypto.randomInt(10000000, 100000000));
    if (!used.has(code)) return code;
  }
  return String(Date.now()).slice(-8);
}

/** سفارش‌های قدیمی که کد پیگیری ندارند، یک‌بار در شروع سرور کد می‌گیرند. */
async function ensureTrackingCodes() {
  await withFileLock(ORDERS_FILE, async () => {
    const orders = readJsonOrders();
    if (!orders.length) return;
    const used = new Set(
      orders.map((o) => String(o.tracking_code || '')).filter(Boolean),
    );
    let changed = 0;
    for (const order of orders) {
      if (order.tracking_code) continue;
      let code = '';
      do {
        code = String(crypto.randomInt(10000000, 100000000));
      } while (used.has(code));
      used.add(code);
      order.tracking_code = code;
      changed += 1;
    }
    if (changed) {
      writeJsonOrders(orders);
      console.log(`  ▸ کد پیگیری برای ${changed} سفارش قدیمی ساخته شد`);
    }
  });
}

/** وضعیت قابل‌نمایش برای مشتری (ترکیب پرداخت + وضعیت ارسال) */
function customerOrderStatus(order) {
  const status = String((order && order.status) || 'pending');
  const fulfillment = String((order && order.fulfillment_status) || '');
  if (status === 'paid') {
    if (fulfillment === 'delivered') {
      return { key: 'delivered', label: 'تحویل شده', step: 4 };
    }
    if (fulfillment === 'shipped') {
      return { key: 'shipped', label: 'ارسال شده', step: 3 };
    }
    return { key: 'processing', label: 'در حال آماده‌سازی', step: 2 };
  }
  if (status === 'pending') {
    return { key: 'pending', label: 'در انتظار پرداخت', step: 1 };
  }
  if (status === 'canceled') {
    return { key: 'canceled', label: 'لغو شده', step: 0 };
  }
  return { key: 'failed', label: 'پرداخت ناموفق', step: 0 };
}

function maskMobile(mobile) {
  const value = normalizeMobile(mobile);
  if (!/^09\d{9}$/.test(value)) return '';
  return `${value.slice(0, 4)}***${value.slice(-4)}`;
}

/** فقط اطلاعات لازم برای نمایش به مشتری؛ آدرس و ایمیل برنمی‌گردد. */
function publicOrderView(order) {
  const st = customerOrderStatus(order);
  const c = order.customer || {};
  return {
    tracking_code: order.tracking_code || null,
    status: order.status || 'pending',
    status_key: st.key,
    status_label: st.label,
    step: st.step,
    amount: Number(order.amount || 0),
    items_total: Number(order.items_total || order.amount || 0),
    shipping: order.shipping
      ? {
          method: order.shipping.method,
          label: order.shipping.label,
          cost: Number(order.shipping.cost || 0),
          payer: order.shipping.payer,
        }
      : null,
    items: (order.items || []).map((i) => ({
      name: i.name,
      weight: i.weight || null,
      quantity: Number(i.quantity || 0),
      unit_price: Number(i.unit_price || 0),
    })),
    customer: {
      name: c.name || '',
      province: c.province || '',
      city: c.city || '',
      mobile: maskMobile(c.mobile),
    },
    created_at: order.created_at || null,
    paid_at: order.paid_at || null,
    shipped_at: order.shipped_at || null,
    delivered_at: order.delivered_at || null,
    ref_id: order.ref_id || null,
  };
}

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

// خطاهای JSON نامعتبر (مثلاً از Torob API) باید پاسخ JSON با کد ۴۰۰ بگیرند.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (
    err &&
    (err.type === 'entity.parse.failed' ||
      (err instanceof SyntaxError && err.status === 400))
  ) {
    return res.status(400).json({ error: 'invalid JSON request body' });
  }
  console.error('Unhandled error:', err);
  return res.status(err && err.status ? err.status : 500).json({
    error: 'internal server error',
  });
});

// ---------- شروع ----------
function onListening() {
  console.log('');
  console.log('  🌾 پنل مدیریت عطر شالیزار');
  if (HAS_PORT_ENV) {
    console.log('  ▸ اجرا روی Passenger (cPanel)');
    console.log(
      `  ▸ دامنه:      ${process.env.API_PUBLIC_URL || 'https://api.atre-shalizar.ir'}`,
    );
  } else {
    console.log(`  ▸ آدرس:      http://${HOST}:${PORT}`);
  }
  console.log(`  ▸ محصولات:   ${DATA_FILES.products}`);
  console.log(`  ▸ وبلاگ:     ${DATA_FILES.blogPosts}`);
  console.log(`  ▸ تصاویر:    ${ASSET_DIRS.products}`);
  console.log(
    `  ▸ درگاه:     ${ZARINPAL_SANDBOX ? 'sandbox' : 'production'}${
      ZARINPAL_MERCHANT_ID ? '' : ' (merchant تنظیم نشده)'
    }`,
  );
  console.log('  ▸ برای بستن این پنجره را ببند (Ctrl+C)');
  console.log('');
}

// روی هاست مدیریت‌شده، پلتفرم خودش پورت/سوکت را تعیین می‌کند و باید همهٔ
// اینترفیس‌ها bind شود؛ اجرای دستی فقط روی لوکال‌هاست.
ensureTrackingCodes().catch((e) => {
  console.error('ساخت کد پیگیری سفارش‌های قدیمی ناموفق بود:', e.message);
});

const server = HAS_PORT_ENV
  ? app.listen(PORT, onListening)
  : app.listen(PORT, HOST, onListening);

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error('');
    console.error(
      `⛔ پورت ${PORT} اشغال است — احتمالاً پنل قبلاً در یک پنجره دیگر باز است.`,
    );
    console.error(
      '   راه‌حل: پنجره قبلی پنل را ببند، یا در Task Manager پردازه node را End Task کن.',
    );
    console.error('');
  } else {
    console.error('⛔ خطا در اجرای سرور پنل:', e && e.message ? e.message : e);
  }
  process.exit(1);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}

