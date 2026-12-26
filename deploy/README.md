# انتقال کامل سایت به هاست ایرانی (میهن‌وب‌هاست)

این سند مراحل دقیق انتقال از GitHub Pages به **هاست NodeJS میهن‌وب‌هاست** را
توضیح می‌دهد؛ همان پلنی که پشتیبانی تأیید کرد:
IP ثابت اشتراکی برای درگاه، اجرای دائمی Node روی cPanel، Node 22 و SSL رایگان.

---

## معماری نهایی

```
atre-shalizar.ir        →  public_html (فایل‌های استاتیک dist)  ← Apache/LiteSpeed
www.atre-shalizar.ir    →  301 به بدون www
api.atre-shalizar.ir    →  اپ Node/Express (پنل + API پرداخت)  ← Passenger
زرین‌پال                →  IP خروجی همین سرور (اشتراکی و ثابت)
```

- سایت استاتیک با FTP از GitHub Actions آپلود می‌شود (بدون build روی هاست).
- اپ Node فقط برای `/api/payment/*` و پنل مدیریت است.
- هر دو روی یک سرور و یک IP هستند؛ همین IP را به زرین‌پال می‌دهید.

---

## ۰) پیش‌نیاز خرید

- پلن **هاست NodeJS پلن ۳ (۱GB)** کافی است؛ اگر تصاویر زیادی اضافه می‌کنید، پلن ۴ (۲GB).
- دامنه باید DNS قابل ویرایش داشته باشد (همان‌جا که دامنه را ثبت کرده‌اید).
- دسترسی به cPanel و FTP.

---

## ۱) DNS

ابتدا TTL رکوردهای فعلی را روی ۳۰۰ ثانیه کم کنید. سپس:

| نوع | نام | مقدار |
|---|---|---|
| A | `@` | IP سرور (از cPanel → Server Information) |
| A | `www` | همان IP |
| A | `api` | همان IP |

**حذف کنید** (مربوط به GitHub Pages است):

- Aهای `185.199.108.153` تا `185.199.111.153`
- AAAAهای `2606:50c0:8000::153` تا `2606:50c0:8003::153`

رکوردهای `MX` و `TXT` (ایمیل/SPF/DKIM) را دست نزنید.

> اگر DNS روی **Cloudflare** است (وضعیت فعلی این دامنه):
> هر سه رکورد را با **Proxy status = DNS only** (ابر خاکستری) بسازید.
> حالت Proxied برای `api` باعث می‌شود درگاه زرین‌پال IP اشتراکی سرور را نبیند و
> تأیید پرداخت رد شود. رکوردهای `AAAA` قدیمی GitHub Pages را هم پاک کنید، وگرنه
> مرورگرهای IPv6 همچنان نسخهٔ قدیمی را می‌بینند.

بررسی:

```bash
nslookup atre-shalizar.ir 8.8.8.8
nslookup api.atre-shalizar.ir 8.8.8.8
```

---

## ۲) ساخت زیردامنه و اپ Node در cPanel

### ۲.۱) گرفتن کد و نصب وابستگی‌های سرور

در cPanel → **Terminal**:

```bash
mkdir -p ~/apps
cd ~/apps
git clone https://github.com/hamedalipour/rice-bloom-search.git atre-api
cd atre-api/panel
npm ci --omit=dev
mkdir -p tmp
touch tmp/restart.txt
```

> اگر مخزن خصوصی است، از توکن/Deploy Key استفاده کنید.
> برای انتشار محتوا از پنل، در ریشهٔ مخزن (`~/apps/atre-api`):
>
> ```bash
> git config user.name "Atre Panel"
> git config user.email "panel@atre-shalizar.ir"
> git remote set-url origin https://<TOKEN>@github.com/hamedalipour/rice-bloom-search.git
> ```
>
> توکن Fine-grained با دسترسی **Contents: Read and write** کافی است.

### ۲.۲) ساخت زیردامنه

در cPanel → **Domains / Subdomains** زیردامنهٔ `api.atre-shalizar.ir` را بسازید و
Document Root را خارج از `public_html` بگذارید:

```
/home/USER/apps/atre-api/panel
```

> این پوشه را در مرحلهٔ قبل ساخته‌اید؛ اگر cPanel هنگام ساخت زیردامنه هشدار داد،
> مسیر را دقیقاً همین بگذارید.

### ۲.۳) ساخت اپ Node

cPanel → **Setup Node.js App** → Create Application:

- **Node.js version:** 22
- **Application mode:** Production
- **Application root:** `apps/atre-api/panel`
- **Application URL:** `api.atre-shalizar.ir`
- **Application startup file:** `server.cjs`

> **چرا Application root همان `panel` است؟** چون cPanel وابستگی‌ها را از
> `package.json` همان پوشه نصب می‌کند. اگر ریشهٔ اپ `apps/atre-api` باشد، cPanel
> سعی می‌کند وابستگی‌های سنگین فرانت‌اند (Vite/React) را هم نصب کند؛ در حالی که
> سرور فقط به `express`، `cors` و `multer` نیاز دارد. مخزن کامل در
> `apps/atre-api` clone می‌شود تا `src/data` و `public/assets` در دسترس سرور باشند.

سپس در همان صفحه، **Environment Variables** را وارد کنید:

```
NODE_ENV=production
ZARINPAL_MERCHANT_ID=<merchant-id>
ZARINPAL_SANDBOX=true
FRONTEND_BASE_URL=https://atre-shalizar.ir
API_PUBLIC_URL=https://api.atre-shalizar.ir
ADMIN_USER=<username>
ADMIN_PASS=<strong-password>
ADMIN_ALLOW_IPS=
CORS_ORIGINS=https://atre-shalizar.ir,https://www.atre-shalizar.ir
ALLOW_GIT_PUBLISH=true
TOROBPAY_CLIENT_ID=<torobpay-client-id>
TOROBPAY_CLIENT_SECRET=<torobpay-client-secret>
TOROBPAY_USERNAME=<torobpay-username>
TOROBPAY_PASSWORD=<torobpay-password>
TOROBPAY_ENABLED=true
TOROBPAY_BASE_URL=https://cpg.torobpay.com
```

> `NODE_ENV=production` باعث می‌شود اگر `ADMIN_PASS` خالی باشد، اپ عمداً بالا نیاید.
> `ADMIN_ALLOW_IPS` را بعداً می‌توانید با IP خانه/اداره پر کنید.
> اگر cPanel دکمهٔ **Run NPM Install** نشان داد، می‌توانید یک‌بار بزنید؛ چون
> `package.json` همین پوشه فقط سه وابستگی سبک دارد.

**راه مطمئن‌تر (توصیه‌شده):** همین متغیرها را در فایل `~/apps/atre-api/.env`
بگذارید. `server.cjs` این فایل را خودش می‌خواند و مقدارهای موجود در محیط cPanel را
بازنویسی نمی‌کند:

```bash
cat > ~/apps/atre-api/.env <<'EOF'
NODE_ENV=production
ZARINPAL_MERCHANT_ID=
ZARINPAL_SANDBOX=true
FRONTEND_BASE_URL=https://atre-shalizar.ir
API_PUBLIC_URL=https://api.atre-shalizar.ir
ADMIN_USER=admin
ADMIN_PASS=یک-رمز-قوی
CORS_ORIGINS=https://atre-shalizar.ir,https://www.atre-shalizar.ir
ALLOW_GIT_PUBLISH=false
TOROBPAY_CLIENT_ID=
TOROBPAY_CLIENT_SECRET=
TOROBPAY_USERNAME=
TOROBPAY_PASSWORD=
TOROBPAY_ENABLED=true
TOROBPAY_BASE_URL=https://cpg.torobpay.com
EOF
chmod 600 ~/apps/atre-api/.env
```

> تجربه: ویرایش Environment Variables از UI در چند نوبت با بازسازی اپ از دست رفت و
> باعث ری‌استارت ناخواسته شد؛ فایل `.env` پایدارتر است. این فایل هم با قواعد
> امنیتی `.htaccess` (بخش ۲.۵) از دسترس عمومی خارج می‌شود.

> **درگاه تورب‌پی (TorobPay):** مقادیر `TOROBPAY_*` فقط سمت سرور استفاده می‌شوند؛
> هرگز آن‌ها را در فرانت‌اند یا گیت قرار ندهید و فقط در `.env` سرور (یا
> Environment Variables) نگه دارید. درگاه تنها وقتی فعال می‌شود که هر چهار مقدار
> `TOROBPAY_CLIENT_ID`، `TOROBPAY_CLIENT_SECRET`، `TOROBPAY_USERNAME` و
> `TOROBPAY_PASSWORD` تنظیم شده باشند؛ اگر یکی خالی باشد غیرفعال می‌ماند. تنها مقدار
> دقیق `TOROBPAY_ENABLED=false` درگاه را غیرفعال می‌کند. آدرس بازگشت (callback) که
> باید در پنل تورب‌پی ثبت شود:
> `https://api.atre-shalizar.ir/api/payment/torobpay/callback`

### ۲.۴) ری‌استارت و SSL

1. در Setup Node.js App روی **Restart** بزنید (یا `touch ~/apps/atre-api/panel/tmp/restart.txt`).

> ⚠️ **AutoSSL روی این پلن فعال نیست.** هم دکمهٔ «رایگان SSL» در پنل
> («متاسفانه عملیات با خطا مواجه شد») و هم `uapi SSL start_autossl_check`
> با خطای `You do not have the feature "autossl"` رد می‌شوند. گواهی را باید
> دستی با Let's Encrypt گرفت.

**گرفتن گواهی با acme.sh (تست‌شده و کار می‌کند):**

```bash
# ۱) پیش‌نیاز: DNS باید همین حالا به این سرور اشاره کند (چالش HTTP-01)
cd ~ && curl -sSf https://get.acme.sh | sh -s email=admin@atre-shalizar.ir
~/.acme.sh/acme.sh --set-default-ca --server letsencrypt

# ۲) صدور برای هر سه نام؛ هر دامنه webroot خودش را دارد
~/.acme.sh/acme.sh --issue \
  -d atre-shalizar.ir     -w /home/USER/public_html \
  -d www.atre-shalizar.ir -w /home/USER/public_html \
  -d api.atre-shalizar.ir -w /home/USER/apps/atre-api/panel \
  --keylength 2048
```

نکته‌ها:
- کلید **RSA 2048** بزنید؛ نسخهٔ cPanel این هاست کلید EC را در `install_ssl` رد می‌کند
  (`Invalid base64` + `need "key_algorithm"`).
- `--keylength 2048` عمداً آمده است.
- پوشهٔ `panel` به‌عنوان webroot کار می‌کند چون LiteSpeed فایل‌های
  `/.well-known/acme-challenge/` را قبل از Passenger سرو می‌کند (تست شد: ۲۰۰).

**نصب گواهی در cPanel (روش درست):**

مقدار PEM چندخطی را با آرگومان خط فرمان به `uapi` ندهید؛ خراب می‌شود. با HTTP API
و بدنهٔ form-encoded نصب کنید:

```bash
~/.acme.sh/acme.sh --install-cert -d atre-shalizar.ir \
  --key-file /home/USER/apps/.le-key.pem \
  --fullchain-file /home/USER/apps/.le-fullchain.pem \
  --reloadcmd "bash /home/USER/apps/reinstall-cert.sh"
```

`reinstall-cert.sh` (توکن API را از cPanel → Manage API Tokens بسازید):

```bash
curl -k -s -H "Authorization: cpanel USER:TOKEN" \
  --data-urlencode "domain=$dom" \
  --data-urlencode "cert@$CERT" \
  --data-urlencode "key@$KEY" \
  --data-urlencode "cabundle@$CA" \
  https://127.0.0.1:2083/execute/SSL/install_ssl
```

اجرای این اسکریپت برای سه دامنهٔ `atre-shalizar.ir`، `www` و `api` انجام می‌شود.
کرون خودکار acme.sh (ساعت ۱، ۷، ۱۳، ۱۹) تمدید می‌کند و `reloadcmd` گواهی تازه را
دوباره در cPanel نصب می‌کند؛ پس از تمدید کاری لازم نیست.

بررسی:

```bash
curl -sI https://atre-shalizar.ir/ | head -3     # 200 و HSTS
curl -i https://api.atre-shalizar.ir/api/health   # 200 و JSON با sandbox:true
curl -i https://api.atre-shalizar.ir/api/data     # 401 (نیاز به رمز)
```

### ۲.۵) قواعد امنیتی `.htaccess` (اجباری)

بدون این بلوک، فایل‌های `server.cjs` و `torobpay.cjs` و `data/orders.json`
(شامل آدرس و تلفن مشتری‌ها) به‌صورت مستقیم قابل دانلود می‌شوند. cPanel هنگام ساخت
اپ یک `.htaccess` می‌سازد؛ این بخش را به انتهای آن اضافه کنید (نمونهٔ کامل:
`panel/.htaccess.example`):

```apache
<IfModule mod_rewrite.c>
  RewriteEngine On
  RewriteRule (^|/)(server\.cjs|torobpay\.cjs|package\.json|package-lock\.json|stderr\.log)$ - [F,L]
  RewriteRule (^|/)\.env - [F,L]
  RewriteRule ^(data|node_modules|tmp|public)(/|$) - [F,L]
</IfModule>
```

> فایل `.htaccess` روی سرور زنده توسط cPanel مدیریت می‌شود و workflow گیت‌هاب آن را
> بازنویسی نمی‌کند؛ پس این قاعده را باید دستی در `.htaccess` سرور هم به‌روزرسانی کنید.

نکات مهم این استک (LiteSpeed + Passenger):

- `<FilesMatch>…Require all denied</FilesMatch>` **نادیده گرفته می‌شود**؛ فقط
  `mod_rewrite` با پرچم `[F,L]` واقعاً فایل را می‌بندد.
- هرگز `[R=404,L]` ننویسید؛ Passenger را از کار می‌اندازد و همهٔ `/api/*` ها ۴۰۳ می‌شوند.
- بررسی از بیرون: `/server.cjs` و `/torobpay.cjs` باید ۴۰۳ بدهند و `/api/health` باید ۲۰۰ بماند.
- اگر اپ را Destroy/Create کردید، این بلوک را دوباره اضافه کنید.

### ۲.۶) گیرهای شناخته‌شدهٔ این هاست

| مشکل | علت | راه‌حل |
|---|---|---|
| `sshing` روی پورت ۲۲ قطع می‌شود (`kex_exchange_identification`) | فایروال هاست | کارها را با Cron + اسکریپت یا FTP انجام دهید |
| بعد از چند درخواست پشت‌سرهم، صفحهٔ CAPTCHA یا قطع cPanel | BitNinja WAF، IP شما را گری‌لیست می‌کند | `ftp://` را باز کنید و `your_IP_is_greylisted_README.txt` را بخوانید؛ لینک `spam_delist` را در مرورگر باز و CAPTCHA را حل کنید (تعداد محدود) |
| `curl http://127.0.0.1/api/...` روی خود سرور ۴۰۳ می‌دهد | درخواست محلی به vhost دیگری می‌رسد | فقط تست بیرونی معتبر است |
| UI با `https://IP:2083` باز نمی‌شود | گواهی خودامضا | از `http://IP:2082` استفاده کنید |
| اپ پس از ری‌استارت بالا نمی‌آید | ثبت قدیمی `PassengerApps` با `/usr/bin/node` | اپ را در Node.js Selector حذف و دوباره بسازید (Node 22، Production، root=`apps/atre-api/panel`) |


---

## ۳) تنظیم GitHub برای آپلود استاتیک

در GitHub → Settings → Secrets and variables → Actions:

**Secrets**

| نام | مقدار |
|---|---|
| `FTP_SERVER` | مثلاً `ftp.atre-shalizar.ir` یا IP سرور |
| `FTP_USERNAME` | کاربر FTP |
| `FTP_PASSWORD` | رمز FTP (بدون کاراکتر کاما) |

**Variables**

| نام | مقدار |
|---|---|
| `DEPLOY_FTP` | `true` |
| `VITE_PANEL_API_BASE` | `https://api.atre-shalizar.ir` |
| `FTP_SERVER_DIR` | `/public_html/` — اگر FTP مستقیم به public_html وصل می‌شود: `/` |

سپس از تب Actions workflow **Deploy to Iranian host (FTP)** را یک‌بار دستی اجرا کنید.

> تا قبل از انتقال DNS می‌توانید `DEPLOY_FTP` را `false` بگذارید؛ workflow
> GitHub Pages همچنان نسخهٔ قبلی را منتشر می‌کند و امکان بازگشت سریع وجود دارد.

---

## ۴) تنظیم زرین‌پال

1. در cPanel → Terminal، IP خروجی را بگیرید:

```bash
curl -4 -s https://ifconfig.me
```

2. همین IPv4 را در پنل زرین‌پال به‌عنوان **IP سرور** ثبت کنید.
3. دامنه/آدرس بازگشت: `https://atre-shalizar.ir`
4. ابتدا با `ZARINPAL_SANDBOX=true` یک پرداخت آزمایشی انجام دهید:
   - محصول را به سبد اضافه کنید → `/checkout/` → تکمیل **اطلاعات ارسال** (نام، موبایل، استان، شهر، آدرس، کد پستی — همه اجباری) → `ادامه به پرداخت`
   - پس از بازگشت باید پیام «پرداخت با موفقیت انجام شد» ببینید؛ همان‌جا **کد پیگیری ۸ رقمی سفارش** و **کد رهگیری پرداخت** نمایش داده می‌شود
   - مشتری از `/track/` با «کد پیگیری + شماره موبایل» وضعیت را می‌بیند
   - در تب «سفارش‌ها»ی پنل، دکمه‌های «در حال آماده‌سازی / ارسال شد / تحویل شد» وضعیت پیگیری مشتری را به‌روز می‌کنند
   - در `~/apps/atre-api/panel/data/orders.json` سفارش با `status: "paid"` ثبت شود
   - سرور همین فیلدها را مستقل از مرورگر اعتبارسنجی می‌کند (موبایل `09xxxxxxxxx`، کد پستی ۱۰ رقم) و پیام سفارش در بله شامل استان/شهر/کد پستی است.
5. بعد از موفقیت، در Environment Variables مقدار `ZARINPAL_SANDBOX=false` را بگذارید،
   اپ را Restart کنید و یک پرداخت واقعی کوچک تست کنید.

> مبلغ‌ها با `currency: "IRT"` (تومان) ارسال می‌شوند و سرور مبلغ را از روی
> `products.json` دوباره محاسبه می‌کند؛ تغییر قیمت در مرورگر بی‌اثر است.

---

## ۵) انتشار محتوا از پنل

- آدرس پنل: `https://api.atre-shalizar.ir/` (با نام کاربری/رمز Basic Auth)
- ذخیرهٔ محصول/مقاله → دکمهٔ «انتشار» → `git commit/push` → GitHub Actions
  دوباره build می‌کند و با FTP روی `public_html` می‌نشیند.
- `ALLOW_GIT_PUBLISH=true` فقط وقتی معنا دارد که توکن گیت روی سرور تنظیم شده باشد.
- سفارش‌ها در `panel/data/orders.json` ذخیره می‌شوند (در git نیست).

### اطلاع‌رسانی خرید جدید

تب «سفارش‌ها» در پنل، همهٔ سفارش‌ها (نام، موبایل، آدرس، اقلام، مبلغ، وضعیت و کد
رهگیری) را نشان می‌دهد و هر دقیقه خودکار تازه می‌شود. علاوه بر آن، سرور می‌تواند بعد
از هر پرداخت موفق به «بله»، «تلگرام» یا یک وب‌هوک پیام بفرستد.

**ساده‌ترین راه: ربات بله** (در ایران بدون فیلترشکن کار می‌کند)

1. در بله به `@BaleBot` پیام بدهید و یک ربات بسازید؛ توکن را بردارید.
2. ربات را در یک گفتگو/گروه استارت کنید و `chat_id` را بگیرید:
   `https://tapi.bale.ai/bot<TOKEN>/getUpdates`
3. در `~/apps/atre-api/.env` این دو خط را اضافه کنید:

```env
BALE_BOT_TOKEN="..."
BALE_CHAT_ID="..."
```

4. اپ را Restart کنید و در تب «سفارش‌ها» دکمهٔ «ارسال پیام آزمایشی» را بزنید.

**تلگرام** (اگر سرور به `api.telegram.org` دسترسی داشت):

```env
TELEGRAM_BOT_TOKEN="..."
TELEGRAM_CHAT_ID="..."
```

**وب‌هوک** (برای SMS/CRM/سرویس دلخواه؛ بدنهٔ JSON شامل `event`, `order`, `text` است):

```env
ORDER_WEBHOOK_URL="https://example.com/hook"
```

> بدون هیچ کدام از این‌ها هم سفارش ثبت می‌شود و در تب «سفارش‌ها» دیده می‌شود؛
> فقط پیام لحظه‌ای نمی‌آید. وضعیت کانال‌ها: `GET /api/notify/status`
> و `notifyChannels` در `GET /api/health`.

### به‌روزرسانی کد اپ (بدون پنل)

یک Cron Job در cPanel (هر ۱۰ دقیقه):

```bash
cd /home/USER/apps/atre-api && \
  BEFORE=$(git rev-parse HEAD) && \
  git pull --ff-only && \
  AFTER=$(git rev-parse HEAD) && \
  [ "$BEFORE" != "$AFTER" ] && touch panel/tmp/restart.txt
```

---

## ۶) چک‌لیست بعد از انتقال

- [ ] `https://atre-shalizar.ir/` باز می‌شود و گواهی SSL معتبر است
- [ ] `http://` به `https://` و `www` به بدون‌www ریدایرکت می‌شود
- [ ] `/cart/` و `/checkout/` صفحه می‌دهند (نه ۴۰۴)
- [ ] `https://atre-shalizar.ir/sitemap.xml` شامل ۲۲ URL اسلش‌دار است
- [ ] `https://atre-shalizar.ir/robots.txt` درست است
- [ ] `https://api.atre-shalizar.ir/` بدون رمز ۴۰۱ می‌دهد
- [ ] هدر `X-Robots-Tag: noindex` روی API هست
- [ ] پرداخت sandbox موفق و سفارش `paid` ثبت شد
- [ ] پرداخت واقعی با مبلغ درست (تومان) انجام شد
- [ ] کانال اطلاع‌رسانی (بله/تلگرام/وب‌هوک) تنظیم شد و پیام آزمایشی رسید
- [ ] در Search Console سایتمپ دوباره Submit شد
- [ ] برای URLهای اصلی «درخواست ایندکس» زده شد

---

## ۷) بازگشت اضطراری

اگر سرور ایران مشکل جدی داشت:

1. DNS را به IPهای GitHub Pages برگردانید.
2. `DEPLOY_FTP` را `false` کنید.
3. نسخهٔ Pages هنوز در دسترس است (workflow قدیمی فعال می‌ماند).

> بعد از اطمینان کامل می‌توانید workflow قدیمی Pages را حذف/غیرفعال کنید.

---

## ۸) وضعیت انتقال (آخرین به‌روزرسانی)

**انجام‌شده**

- [x] ساخت زیردامنهٔ `api.atre-shalizar.ir` با docroot در `apps/atre-api/panel`
- [x] اپ Node 22 روی Passenger ساخته شد و `https://…/api/health` بیرونی ۲۰۰ می‌دهد
- [x] `.env` روی سرور تنظیم شد (`ZARINPAL_SANDBOX=true`، بدون merchant ID)
- [x] قواعد امنیتی `.htaccess` اعمال شد؛ `/server.cjs`، `/torobpay.cjs` و `/data/orders.json` → ۴۰۳
- [x] Secrets/Variables گیت‌هاب تنظیم و استاتیک با FTP روی `public_html` منتشر شد
      (`index.php`, `css/`, `images/`, `js/`, `php.ini` پاک شدند؛ `cgi-bin/` حفظ شد)
- [x] سایت روی IP سرور با SNI دامنه تست شد: HTML درست، canonical و متا درست
- [x] رکوردهای DNS در Cloudflare به `89.39.208.237` تغییر کرد (DNS only، بدون پروکسی)
- [x] گواهی **Let's Encrypt** برای `atre-shalizar.ir`، `www` و `api` صادر و نصب شد
      (اعتبار تا ۲۰ فوریه ۲۰۲۷) + تمدید خودکار با acme.sh و نصب دوباره در cPanel
- [x] HSTS فعال شد؛ `http→https` و `www→بدون www` با گواهی معتبر تست شد
- [x] IP خروجی سرور برای زرین‌پال تأیید شد: `89.39.208.237`
- [x] `ZARINPAL_MERCHANT_ID` در `.env` ثبت و `ZARINPAL_SANDBOX=false` شد
- [x] درخواست پرداخت **واقعی** از سرور تست شد و زرین‌پال Authority برگرداند
      (`/api/health` → `sandbox:false, merchantConfigured:true`)

**باقی‌مانده**

- [ ] یک پرداخت واقعی از مرورگر تا انتها، برای تأیید callback و `status: paid`
- [ ] ادغام PR #2 و Submit سایتمپ در Search Console

---

## ۹) ورود مشتری با ایمیل

ورود مشتری **اختیاری** است؛ خرید مهمان و صفحهٔ `/track/` بدون ورود کار می‌کنند. ورود با کد یکبارمصرف ۶ رقمی به ایمیل انجام می‌شود و تا وقتی SMTP تنظیم نشده باشد، ورود با پیام «ورود با ایمیل فعلاً فعال نیست» غیرفعال می‌ماند (سایت و خرید سالم می‌مانند).

### ۹.۱) ساخت صندوق ایمیل

1. cPanel → **Email Accounts** → **Create**.
2. آدرس: `no-reply@atre-shalizar.ir` با رمز قوی (این رمز همان `SMTP_PASS` است).
3. پس از ساخت، از همان صفحه **Connect Devices** → اطلاعات SMTP را بردارید (معمولاً `mail.atre-shalizar.ir`، پورت `465`، SSL/TLS).

### ۹.۲) تنظیم متغیرهای محیطی

cPanel → **Setup Node.js App** → اپ `atre-api` → **Environment Variables**:

```
SMTP_HOST=mail.atre-shalizar.ir
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=no-reply@atre-shalizar.ir
SMTP_PASS=<رمز صندوق ایمیل>
MAIL_FROM=عطر شالیزار <no-reply@atre-shalizar.ir>
AUTH_COOKIE_DOMAIN=.atre-shalizar.ir
```

سپس **Restart** کنید. نیازی به `npm install` نیست؛ ارسال ایمیل بدون وابستگی و با `node:net`/`node:tls` انجام می‌شود.

> روی Passenger مقدار `MAIL_PROVIDER=console` پذیرفته نمی‌شود؛ اگر SMTP تنظیم نشده باشد ورود عمداً غیرفعال می‌ماند، نه اینکه خطا بدهد.

#### رلهٔ محلی cPanel (وقتی گواهی `mail.atre-shalizar.ir` معتبر نیست)

روی بعضی هاست‌های اشتراکی، سرویس SMTP با گواهی سرور (`nphost4.parsblog.com`) پاسخ می‌دهد و گواهی معتبر برای `mail.atre-shalizar.ir` ندارد. در این حالت به‌جای SMTP عمومی، از رلهٔ محلی همان سرور استفاده کنید:

```
SMTP_HOST=127.0.0.1
SMTP_PORT=465
SMTP_SECURE=true
SMTP_SERVERNAME=nphost4.parsblog.com
SMTP_TLS_INSECURE=true
SMTP_USER=no-reply@atre-shalizar.ir
SMTP_PASS=<رمز صندوق ایمیل>
SMTP_HELO=atre-shalizar.ir
MAIL_FROM=عطر شالیزار <no-reply@atre-shalizar.ir>
AUTH_COOKIE_DOMAIN=.atre-shalizar.ir
```

`SMTP_TLS_INSECURE` فقط وقتی مجاز است که `SMTP_HOST` روی لوکال (`127.0.0.1`) باشد؛ چون ترافیک از خود سرور خارج نمی‌شود. هرگز آن را برای SMTP اینترنتی روشن نکنید.

### ۹.۳) بررسی و تست

- `GET https://api.atre-shalizar.ir/api/auth/status` باید `enabled: true` برگرداند.
- چون DNS دامنه روی **Cloudflare** است، cPanel نمی‌تواند رکوردهای SPF/DKIM را نصب کند. این رکوردها را در Cloudflare (DNS only / ابر خاکستری) اضافه کنید:
  - `TXT` روی `@` با مقدار `v=spf1 ip4:89.39.208.237 ~all`
  - `TXT` روی `default._domainkey` با مقدار DKIM که در cPanel → **Email Deliverability** زیر «Suggested Record» نمایش داده می‌شود (با `v=DKIM1; k=rsa; p=...`)
  - (اختیاری) `TXT` روی `_dmarc` با مقدار `v=DMARC1; p=none; rua=mailto:hamedalipour38@gmail.com`
  - برای دریافت ایمیل: `A` روی `mail` → `89.39.208.237` (DNS only) و `MX` روی `@` → `mail.atre-shalizar.ir` با اولویت ۱۰.
- یک ایمیل آزمایشی به Gmail بفرستید و پوشهٔ Spam را هم ببینید؛ اگر در Spam رفت، SPF/DKIM/DMARC را کامل کنید.
- یک ورود واقعی با ایمیل فروشگاه تست کنید و سفارش قدیمی `59779115` را با موبایل `09015137562` در تب «اتصال سفارش» به حساب وصل کنید.

### ۹.۴) داده‌ها و امنیت

- `users.json`، `sessions.json` و `otp.json` در `panel/data/` ذخیره می‌شوند و هرگز از وب قابل دسترسی نیستند.
- راز امضای کدهای یکبارمصرف به‌صورت خودکار در `panel/data/auth-secret` ساخته می‌شود؛ می‌توانید با `AUTH_SECRET` مقدار پایدار خودتان را بدهید. این فایل را همراه داده‌ها بک‌آپ بگیرید.
- کوکی نشست `atre_session` از نوع HttpOnly با `SameSite=Lax` و روی دامنهٔ `.atre-shalizar.ir` تنظیم می‌شود.
- محدودیت نرخ بر اساس IP واقعی است و فقط پشت Passenger/Apache به `X-Forwarded-For` اعتماد می‌کند؛ اپ Node را مستقیم روی اینترنت باز نکنید.
- استقرار شامل دو بخش است: `panel/server.cjs` با Fileman آپلود و اپ Restart شود؛ فرانت‌اند با همان GitHub Actions FTP منتشر می‌شود.


