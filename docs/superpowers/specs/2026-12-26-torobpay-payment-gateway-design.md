# درگاه پرداخت ترب‌پی (TorobPay)

## چرا

سایت عطر شالیزار الان فقط با زرین‌پال پرداخت آنلاین می‌گیرد. اضافه‌کردن ترب‌پی به مشتریان واجد شرایط امکان «خرید قسطی» می‌دهد و درعین‌حال نباید مسیر فعلی زرین‌پال را خراب کند. صاحب سایت تصمیم گرفت ترب‌پی **گزینهٔ دوم کنار زرین‌پال** باشد، نه جایگزین آن.

## هدف‌ها

- نمایش گزینهٔ «خرید قسطی با ترب‌پی» در مرحلهٔ پرداخت فقط وقتی ترب‌پی برای مبلغ سبد `eligible=true` برگرداند (و اگر خطا/نامشخص بود، نمایش داده نشود).
- ایجاد سفارش با همان قوانین قیمت‌گذاری، وزن، موجودی و هزینهٔ ارسال فعلی و هدایت مشتری به `paymentPageUrl` ترب‌پی.
- دریافت callback ترب‌پی به‌صورت POST، تایید سمت سرور با `verify`، ثبت سفارش پرداخت‌شده، اطلاع‌رسانی موجود (`notifyPaidOrder`) و بازگرداندن مشتری به صفحهٔ نتیجه در سایت.
- فعال‌شدن `installment_providers: ["torobpay"]` در کاتالوگ Torob API وقتی ترب‌پی پیکربندی شده باشد.
- حفظ کامل رفتار فعلی زرین‌پال و امکان انتخاب آن حتی وقتی ترب‌پی خطا می‌دهد.

## غیرهدف‌ها

- حذف یا تغییر قرارداد فعلی زرین‌پال.
- پنل مدیریت برای settle/refund/گزارش ترب‌پی، یا ویرایش سفارش با endpoint `update`.
- پرداخت با کیف پول، ارز غیر از ریال/تومان، یا تغییر موتور قیمت‌گذاری و ارسال.
- ذخیره‌کردن اعتبارنامه‌های ترب‌پی در مخزن یا ارسال آن‌ها به مرورگر.

## ضدهدف‌ها

- هرگز بر اساس `state=OK` یا `amount` موجود در callback سفارش را paid نکنیم؛ فقط `verify` موفق سمت سرور ملاک است.
- هرگز `client_secret`، `password`، `access_token` یا `paymentToken` را در پاسخ عمومی/URL بازگشت/لاگ نگذاریم.
- هرگز به‌خاطر خطای ترب‌پی، پرداخت زرین‌پال را از کار نیندازیم یا گزینهٔ زرین‌پال را پنهان نکنیم.
- گزینهٔ ترب‌پی را وقتی eligibility مثبت نیست یا درخواست شکست خورده نمایش ندهیم (fail-closed).

## محدودیت‌ها و یافته‌های مستندات TorobPay CPG

- آدرس پایه: `https://cpg.torobpay.com` (قابل override با `TOROBPAY_BASE_URL` برای تست).
- اعتبارنامه‌ها: `client_id`، `client_secret`، `username`، `password`. توکن ثابت از کاربر لازم نیست؛ سرور خودش JWT می‌گیرد.
- احراز هویت OAuth: `POST /api/online/v1/oauth/token` با هدر `Authorization: Basic base64(client_id:client_secret)` و بدنهٔ JSON شامل `username` و `password`؛ پاسخ `{ access_token }` که تا ۱ ساعت معتبر است.
- بقیهٔ endpointها با `Authorization: Bearer <JWT>` و بدنهٔ JSON هستند؛ خطاها معمولاً `{ successful: false, error: { code, message, data, user_message } }`.
- استعلام eligibility: `GET /api/online/offer/v1/eligible?amount=<Rial>`؛ پاسخ موفق `{ successful: true, response: { eligible, title_message, description } }`. مبلغ به **ریال** و بین ۲۰۰٬۰۰۰ تا ۱٬۰۰۰٬۰۰۰٬۰۰۰ ریال است (= ۲۰٬۰۰۰ تا ۱۰۰٬۰۰۰٬۰۰۰ تومان). اگر `eligible=false` بود نباید گزینه نمایش داده شود.
- ساخت پرداخت: `POST /api/online/payment/v1/token` با فیلدهای اجباری `amount` (ریال)، `paymentMethodTypeDto: "ONLINE_CREDIT"`، `returnURL`، `transactionId`، `cartList`، `address`، `postalCode`، `customer_full_name`، `city`، `province`، `registration_phone_number`. پاسخ: `paymentToken` و `paymentPageUrl`. توکن پرداخت ۱۵ دقیقه اعتبار دارد.
- بازگشت کاربر: ترب‌پی با متد **POST** و `Content-Type: application/x-www-form-urlencoded` به `returnURL` کاربر را برمی‌گرداند؛ بدنه شامل `transactionId`، `state` (`OK` یا `FAILED`) و `amount` (ریال) است.
- تایید: `POST /api/online/payment/v1/verify` با `{ paymentToken }`؛ خروجی موفق `{ response: { transactionId } }`. سپس تسویه نهایی: `POST /api/online/payment/v1/settle` با `{ paymentToken }` که باید همان روز انجام شود (در صورت عدم فراخوانی، طبق مستندات بعد از ۱۰ دقیقه خودکار settle می‌شود).
- وضعیت: `GET /api/online/payment/v1/status?paymentToken=...` با خروجی `{ response: { status, amount, transactionId } }` که `status` یکی از `PENDING`، `VERIFY`، `SETTLE`، `REVERT` است. (`VERIFY` یعنی سفارش در `W_FOR_SETTLE` است؛ `SETTLE` یعنی تایید/تسویه شده؛ `REVERT` یعنی ناموفق/لغو شده.)
- مستندات دربارهٔ idempotent بودن `verify`/`settle` تکراری یا retry شدن callback توسط ترب‌پی چیزی نگفته است؛ بنابراین طراحی نباید به retry ترب‌پی تکیه کند و باید با `status` وضعیت را تشخیص دهد.
- لایه‌های cancel/update برای این فاز لازم نیستند؛ revert هم فقط در صورت نیاز به پاک‌سازی خطا استفاده می‌شود.
- کد فعلی پرداخت در `panel/server.cjs` (بدون وابستگی جدید؛ فقط `express`، `cors`، `multer`)، سفارش‌ها در `panel/data/orders.json` با قفل فایل، callback زرین‌پال `GET /api/payment/verify`، و کلاینت فرانت در `src/lib/zarinpal.ts` و `src/pages/Checkout.tsx` است.
- استقرار پنل با `.github/workflows/deploy-panel.yml` فقط `panel/server.cjs` و `src/data/products.json` را با FTP آپلود می‌کند؛ فایل‌های جدید پنل باید به همان workflow اضافه شوند.

## رویکردها

1. **افزودن حداقلی کنار کد فعلی (انتخاب شد).** یک ماژول جدا برای OAuth و API ترب‌پی، افزودن پارامتر `gateway` به همان endpoint موجود (پیش‌فرض زرین‌پال)، callback جداگانهٔ POST برای ترب‌پی، و نمایش گزینهٔ ترب‌پی فقط در صورت eligibility. مسیر زرین‌پال دست‌نخورده می‌ماند؛ کم‌ریسک‌ترین و سریع‌ترین مسیر است.
2. لایهٔ انتزاعی مشترک درگاه‌ها. زرین‌پال هم به یک اینترفیس مشترک منتقل می‌شود؛ برای درگاه‌های آینده تمیزتر است ولی مسیر پرداخت فعلی و تست‌هایش را دستکاری می‌کند و ریسک بالاتری دارد. رد شد.

## طراحی

### تنظیمات سرور

- متغیرهای محیطی روی سرور (از قبل توسط صاحب سایت قرار داده شده‌اند):
  - `TOROBPAY_CLIENT_ID`
  - `TOROBPAY_CLIENT_SECRET`
  - `TOROBPAY_USERNAME`
  - `TOROBPAY_PASSWORD`
- اختیاری: `TOROBPAY_BASE_URL` (پیش‌فرض `https://cpg.torobpay.com`، برای تست به سرور mock اشاره می‌کند) و `TOROBPAY_ENABLED` (اگر دقیقاً `"false"` باشد خاموش است).
- `isTorobPayConfigured()` وقتی true است که `TOROBPAY_ENABLED !== 'false'` و هر چهار مقدار اعتبارنامه غیرخالی باشند. بدون این چهار مقدار، ترب‌پی بی‌صدا غیرفعال است (eligibility همیشه false، درخواست پرداخت با خطای پیکربندی رد می‌شود، `installment_providers` در کاتالوگ نمی‌آید).
- این متغیرها فقط در سرور خوانده می‌شوند و هیچ‌کدام در باندل فرانت یا پاسخ API ظاهر نمی‌شوند.

### ماژول `panel/torobpay.cjs`

- بدون وابستگی npm جدید؛ از `fetch` داخلی Node 22 استفاده می‌کند.
- خروجی: ساخت کلاینت با تزریق `baseUrl`، `credentials`، `fetchImpl` و `now` برای تست. متدها: `eligible(amountRial)`، `createPayment(payload)`، `verify(paymentToken)`، `settle(paymentToken)`، `status(paymentToken)` و در صورت نیاز `revert(paymentToken)`.
- متد `status` برای تشخیص وضعیت واقعی سفارش در خطاهای مبهم verify/settle و بازیابی callback گم‌شده استفاده می‌شود (نگاشت `status` به paid/failed در بخش callback).
- کش توکن OAuth در حافظهٔ هر پروسه: توکن را با `exp` داخل JWT (منهای حاشیهٔ ۶۰ ثانیه) یا حداکثر ۵۰ دقیقه کش می‌کند و درخواست‌های هم‌زمان برای گرفتن توکن را در یک Promise مشترک ادغام می‌کند.
- در خطای احراز هویت (HTTP 401 یا کد 1000)، یک بار توکن را تازه می‌کند و درخواست را دوباره می‌فرستد.
- همهٔ فراخوانی‌ها تایم‌اوت دارند (مثلاً ۱۰ ثانیه) و خروجی ساخت‌یافته `{ ok, response, error }` برمی‌گردانند تا مسیرهای بالادستی تصمیم بگیرند. متن خطاهای حساس (اعتبارنامه‌ها/توکن) هرگز لاگ نمی‌شود؛ فقط کد/پیام خطای ترب‌پی.
- ارسال `Basic` با `Buffer.from(`${client_id}:${client_secret}`).toString('base64')` ساخته می‌شود.

### APIهای بک‌اند

همهٔ مسیرهای جدید زیر `/api/payment/` هستند و از فیلتر عمومی موجود عبور می‌کنند؛ نیازی به احراز هویت مشتری نیست.

#### ۱) استعلام eligibility

- `GET /api/payment/torobpay/eligible?amount=<تومان>` با محدودیت نرخ سبک (مثلاً ۶۰ درخواست در دقیقه به ازای IP).
- اگر ترب‌پی پیکربندی نشده باشد: `200 { ok: true, eligible: false }`.
- `amount` باید عدد مثبت متناهی باشد؛ به ریال تبدیل می‌شود (`Math.round(amount) * 10`) و اگر خارج از بازهٔ ۲۰۰٬۰۰۰ تا ۱٬۰۰۰٬۰۰۰٬۰۰۰ ریال باشد بدون تماس با ترب‌پی `eligible:false` برمی‌گردد.
- در غیر این صورت `eligible(amountRial)` صدا زده می‌شود. در موفقیت: `200 { ok:true, eligible, title: title_message, description }`. در خطای شبکه/ترب‌پی: `200 { ok:true, eligible:false }` (fail-closed) و لاگ خطای بدون اطلاعات حساس.
- مبلغ این endpoint فقط برای نمایش است؛ مبلغ واقعی پرداخت در مرحلهٔ ساخت سفارش سمت سرور از کاتالوگ محاسبه می‌شود.

#### ۲) ساخت پرداخت در `POST /api/payment/request` موجود

- پارامتر جدید بدنه: `gateway` با مقادیر `"zarinpal"` (پیش‌فرض وقتی نیامده) یا `"torobpay"`. هر مقدار دیگری → `400`.
- منطق مشترک فعلی (اعتبارسنجی اطلاعات مشتری، `calculateOrderTotal`، `shippingInfo`، ساخت آبجکت سفارش، `updateOrders` و تولید `tracking_code`) به یک تابع داخلی مشترک استخراج می‌شود تا زرین‌پال و ترب‌پی دقیقاً یک قیمت و یک اعتبارسنجی داشته باشند. بررسی `ZARINPAL_MERCHANT_ID` از ابتدای route برداشته و فقط داخل شاخهٔ زرین‌پال انجام می‌شود.
- شاخهٔ زرین‌پال همان رفتار و همان پاسخ فعلی را حفظ می‌کند (فقط فیلد `gateway: "zarinpal"` اضافه می‌شود).
- شاخهٔ ترب‌پی:
  - اگر پیکربندی نباشد → `503 { ok:false, error: 'درگاه ترب‌پی پیکربندی نشده است' }` بدون ساخت سفارش.
  - سفارش با `payment_gateway: 'torobpay'` و `gateway_transaction_id = order.tracking_code` ساخته می‌شود؛ `callback_url` برابر `${apiPublicBase(req)}/api/payment/torobpay/callback` است (هرگز از کلاینت گرفته نمی‌شود). کد پیگیری ۸ رقمی عددی به‌عنوان `transactionId` انتخاب شد چون در مستندات نمونهٔ عددی آمده و از قبل در همهٔ سفارش‌ها یکتاست؛ UUID با خط تیره ریسک محدودیت قالب ناشناخته را داشت.
  - payload ترب‌پی:
    - `amount = payable * 10` (ریال، عدد صحیح)
    - `paymentMethodTypeDto = "ONLINE_CREDIT"`
    - `returnURL = callback_url`
    - `transactionId = order.tracking_code`
    - `address`، `postalCode`، `customer_full_name` (نام مشتری)، `city`، `province`، `registration_phone_number` (موبایل واردشده در checkout)
    - `cartList`: یک cart با `cartId = order.id`، `totalAmount = payable * 10`، `shippingAmount = shipping.cost * 10`، `taxAmount = 0`، `isTaxIncluded = false`، `isShipmentIncluded = true` (چون `payable` شامل هزینهٔ ارسال است)
    - `cartItems`: برای هر قلم سفارش: `id` (شناسهٔ محصول)، `name`، `count = quantity`، `amount = unit_price * quantity * 10` (مجموع سطر به ریال)، `category` (مقدار `category` محصول از کاتالوگ)، `commissionType = "0"`.
  - در موفقیت: `authority` (و در نتیجه `payment_token`) برابر `paymentToken` ذخیره می‌شود و پاسخ `{ ok:true, gateway:'torobpay', authority: paymentToken, url: paymentPageUrl, orderId, trackingCode, amount, itemsTotal, shippingCost, message }` برمی‌گردد. `authority` را نگه می‌داریم تا مسیرهای پیگیری فعلی که با `authority` کار می‌کنند بدون تغییر کار کنند.
  - در خطای ساخت پرداخت: سفارش `failed` می‌شود (مثل رفتار فعلی زرین‌پال) و پاسخ `{ ok:false, message }` با HTTP 200 مطابق الگوی فعلی فرانت برمی‌گردد.

#### ۳) callback ترب‌پی

- `POST /api/payment/torobpay/callback` با `express.urlencoded({ extended: false })` مخصوص همین route (middleware JSON سراسری نباید مانع شود). بدون نیاز به احراز هویت/CORS چون از سرور ترب‌پی می‌آید.
- ورودی: `transactionId`، `state`، `amount` (form-urlencoded).
- پیدا کردن سفارش فقط با `payment_gateway === 'torobpay'` و `gateway_transaction_id === transactionId`؛ `amount` باید موجود و برابر `order.amount * 10` (ریال) باشد؛ در غیر این صورت بدون تماس با verify/status و بدون تغییر سفارش به ریدایرکت `payment=fail` پاسخ داده می‌شود (مقدار مغایر فقط لاگ می‌شود و ملاک paid/failed شدن نیست).
- اگر سفارش پیدا نشد → `302` به `${frontendBase()}/checkout/?payment=fail`.
- اگر سفارش از قبل `paid` است → بدون اطلاع‌رسانی تکراری، `302` به صفحهٔ موفقیت (idempotent). اگر `settlement_status` هنوز `settled` نیست، یک تلاش best-effort برای settle مجاز است.
- اگر `state !== "OK"`:
  - اگر سفارش `pending` است → `status: 'failed'`، `fail_message`، `updated_at`.
  - `302` به `${frontendBase()}/checkout/?payment=fail&code=<tracking_code>`.
- اگر `state === "OK"`:
  - **سریال‌سازی و callback تکراری:** داخل `updateOrders` یک claim اتمی با `verify_started_at` گرفته می‌شود. اگر claim فعالِ کمتر از ۲ دقیقه متعلق به درخواست دیگری باشد، این درخواست تا ۲۵ ثانیه (هر ۲۵۰ms) وضعیت سفارش را از فایل سفارش‌ها دنبال می‌کند: اگر `paid` شد → ریدایرکت موفق، اگر `failed` شد → ریدایرکت fail، و اگر هنوز در حال بررسی بود → ریدایرکت به `${frontendBase()}/checkout/?payment=pending&code=<tracking_code>`. claim قدیمی‌تر از ۲ دقیقه قابل تصاحب مجدد است.
  - **verify:** `verify(paymentToken)` صدا زده می‌شود. فقط `ok:true` قطعی ملاک paid شدن است. در صورت خطا، قبل از هر تصمیم نهایی `status(paymentToken)` صدا زده می‌شود:
    - اگر `status` برابر `VERIFY` یا `SETTLE` باشد → پرداخت انجام شده؛ سفارش paid می‌شود (و اگر `VERIFY` بود settle تلاش می‌شود). این حالت کد `1053 invalid order state` در verify تکراری/نیمه‌کاره را هم پوشش می‌دهد.
    - اگر `status` برابر `REVERT` باشد → سفارش failed می‌شود.
    - اگر `status` برابر `PENDING` باشد یا `status`/`verify` خطای شبکه/تایم‌اوت/5xx بدهند → سفارش **failed نمی‌شود**؛ `pending` می‌ماند، `verify_error`/`verify_code` ثبت می‌شود و به `/checkout/?payment=pending&code=<tracking_code>` ریدایرکت می‌شود تا بعداً reconcile شود.
    - خطاهای قطعی مثل `1005 invalid token`، `1007 no order`، `1048 not matching` یا `1099 merchant inactive` (وقتی status هم عدم پرداخت را تایید کرد) → `failed`.
  - **settle:** بعد از verify موفق (یا status=`VERIFY`) `settle(paymentToken)` بلافاصله صدا زده می‌شود؛ در خطای موقت یک بار دیگر تلاش می‌شود. اگر settle خطای `1053` داد، `status` صدا زده می‌شود: `SETTLE` یعنی settled. در غیر این صورت `settlement_status='failed'`، `settle_error` ثبت می‌شود؛ طبق مستندات اگر settle فراخوانی نشود ترب‌پی بعد از ۱۰ دقیقه خودکار settle می‌کند، بنابراین سفارش paid می‌ماند و خطای settle آن را از paid خارج نمی‌کند.
  - **paid شدن:** سفارش `status: 'paid'`، `paid_at`، `ref_id` برابر `transactionId` پاسخ verify/status (یا در نبود آن `gateway_transaction_id`)، `verify_code` و حذف `fail_message`/`verify_error` می‌گیرد؛ `settlement_status`/`settled_at`/`settle_error` ثبت می‌شوند. `notifyPaidOrder(paidOrder)` بدون await (مثل زرین‌پال) فقط در گذار به paid صدا زده می‌شود. `verify_started_at` پاک می‌شود.
  - `302` به `${frontendBase()}/checkout/?payment=success&code=<tracking_code>&ref=<ref_id>`؛ **بدون** قرار دادن `authority`/`paymentToken` در URL.
- **بازیابی callback گم‌شده / verify مبهم:** تابع `reconcileTorobPayOrder(order)` برای سفارش‌های ترب‌پی که paid نیستند (با throttle ۶۰ ثانیه‌ای روی `last_reconciled_at`) `status(paymentToken)` را صدا می‌زند:
  - `SETTLE` یا `VERIFY` → همان مسیر paid شدن (و settle در صورت `VERIFY`) با اطلاع‌رسانی یک‌باره؛
  - `REVERT` → failed (اگر قبلاً paid نبوده)؛
  - `PENDING` یا خطا → بدون تغییر (سفارش pending می‌ماند).
  این بازیابی به‌صورت lazy در `GET /api/orders/track` (وقتی سفارش ترب‌پی پیدا می‌شود) و `GET /api/orders` (برای سفارش‌های ترب‌پی معلق، با تایم‌اوت کوتاه و غیرمهلک) و callback تکراری اجرا می‌شود؛ هیچ cron یا وابستگی جدیدی لازم نیست و هرگز سفارش paid را به failed برنمی‌گرداند.
- callback همیشه پاسخ ریدایرکت ۳۰۲ می‌دهد و جزئیات خطا را به کاربر/URL لو نمی‌دهد.

### مدل سفارش (`panel/data/orders.json`)

- فیلدهای جدید:
  - `payment_gateway`: `"zarinpal"` یا `"torobpay"`.
  - `gateway_transaction_id`: شناسهٔ تراکنش ما که به ترب‌پی دادیم (برای ترب‌پی برابر `order.tracking_code`).
  - `authority`: برای زرین‌پال همان Authority؛ برای ترب‌پی `paymentToken` (برای سازگاری با `/api/orders/track?authority=...` و صفحهٔ بازگشت).
  - `verify_started_at` / `verify_error` / `last_reconciled_at`: فقط برای ترب‌پی (claim، خطای موقت verify، throttle بازیابی).
  - `settlement_status` / `settled_at` / `settle_error`: فقط برای ترب‌پی.
- `ref_id` مثل قبل کد رهگیری پرداخت است و در admin/پیام‌ها/پیگیری نمایش داده می‌شود.
- سفارش‌های قدیمی که `payment_gateway` ندارند zarinpal فرض می‌شوند؛ admin و پیگیری بدون تغییر کار می‌کنند.
- `publicOrderView` نباید `authority`/`payment_token`/`gateway_transaction_id` را برخلاف رفتار فعلی افشا کند (بررسی شود که فقط فیلدهای عمومی فعلی برگردند).

### فرانت‌اند

- فایل جدید `src/lib/torobpay.ts`: تابع `checkTorobPayEligibility(amountToman)` که `GET ${API_BASE}/api/payment/torobpay/eligible?amount=...` را صدا می‌زند و `{ eligible, title, description }` برمی‌گرداند؛ خطای شبکه → `eligible:false`.
- `src/lib/zarinpal.ts`: `ZarinpalRequestInput` فیلد اختیاری `gateway?: "zarinpal" | "torobpay"` می‌گیرد و همان را به `/api/payment/request` می‌فرستد. نام و امضای `requestPayment` برای بقیهٔ کدها سازگار می‌ماند.
- `src/pages/Checkout.tsx`:
  - در مرحلهٔ ۲ (پرداخت) و هنگام تغییر `grandTotal` (با debounce حدود ۴۰۰ms) eligibility صدا زده می‌شود؛ در حال بررسی/خطا/`eligible=false` فقط زرین‌پال نمایش داده می‌شود.
  - در صورت `eligible=true` دو گزینهٔ قابل انتخاب نمایش داده می‌شود: «پرداخت آنلاین با زرین‌پال» (پیش‌فرض) و «خرید قسطی با ترب‌پی» با متن `title`/`description` برگشتی از سرور. دکمهٔ پرداخت با روش انتخابی، `gateway` مناسب را به `requestPayment` می‌دهد. در صورت خطای درخواست ترب‌پی، پیام خطای سرور نمایش داده می‌شود و زرین‌پال همچنان در دسترس است.
  - `returning` در صفحهٔ بازگشت به `Boolean(authority) || Boolean(payment)` تغییر می‌کند تا نتیجهٔ ترب‌پی (که authority در URL ندارد) هم صفحهٔ موفق/ناموفق را نشان دهد. `payment=success` همچنان سبد و پیش‌نویس را پاک می‌کند؛ `payment=fail` و حالت جدید `payment=pending` سبد را نگه می‌دارند.
  - حالت `payment=pending` یک کارت «وضعیت پرداخت در حال بررسی است» با کد پیگیری (در صورت وجود) نمایش می‌دهد؛ نه پیام موفقیت و نه پیام قطعی ناموفق. سبد حفظ می‌شود و کاربر راهنمایی می‌شود با کد پیگیری + موبایل در صفحهٔ پیگیری وضعیت را ببیند (همان مسیر سمت سرور reconcile را فعال می‌کند).
  - در success با `code` و `ref` موجود، واکشی `trackOrder` انجام نمی‌شود؛ رفتار فعلی برای زرین‌پال حفظ می‌شود.
- متن‌ها فارسی و هم‌سبک صفحهٔ فعلی؛ در صورت eligibility نامشخص هیچ ادعای «قسطی» نمایش داده نمی‌شود.

### کاتالوگ Torob API

- در `panel/server.cjs` هنگام ساخت محصولات Torob API، اگر `isTorobPayConfigured()` باشد `installment_providers: ["torobpay"]` و در غیر این صورت آرایهٔ خالی/فیلد فعلی حفظ می‌شود. تست‌های `panel/test/torob.test.cjs` به‌روزرسانی می‌شوند.

### استقرار

- `.github/workflows/deploy-panel.yml`: مسیر `panel/torobpay.cjs` به `paths` اضافه شود، `node --check` روی هر دو فایل اجرا شود و ماژول جدید با FTP به `/apps/atre-api/panel/torobpay.cjs` آپلود شود (کنار `server.cjs`)، سپس `restart.txt`.
- تغییرات فرانت با workflow فعلی build و FTP می‌شوند؛ چون همهٔ فراخوانی‌ها از API سرور است، متغیر build جدیدی لازم نیست.
- `.env.example` و `deploy/README.md` فقط نام متغیرهای جدید را بدون مقدار واقعی مستند می‌کنند.

## تست

- تست‌های واحد/یکپارچه با `node:test` در `panel/test/torobpay.test.cjs` و یک سرور HTTP ساختگی محلی به‌عنوان `TOROBPAY_BASE_URL` (بدون تماس واقعی با ترب‌پی):
  - OAuth: هدر Basic درست، بدنهٔ username/password، کش شدن توکن، refresh یک‌باره روی 401.
  - eligibility: تبدیل تومان به ریال، بازهٔ مجاز، پاسخ true/false، خطای upstream → eligible:false، پیکربندی نبودن.
  - ساخت پرداخت: مقادیر ریالی درست، `paymentMethodTypeDto`/`returnURL`/`transactionId`/`cartList`، ذخیرهٔ سفارش با `payment_gateway` و `authority`، خطای ترب‌پی → سفارش failed، درخواست با `gateway` نامعتبر → 400. بررسی شود درخواست بدون `gateway` همچنان مسیر زرین‌پال را می‌رود.
  - callback: `state=OK` → verify+settle، paid شدن، `ref_id`، ریدایرکت موفق بدون توکن در URL؛ callback تکراری → بدون verify/اطلاع‌رسانی دوباره؛ `state=FAILED` → failed و بدون verify؛ verify ناموفق قطعی (مثل 1005) → failed؛ verify با خطای `1053` ولی status=`VERIFY`/`SETTLE` → paid؛ verify با تایم‌اوت/5xx و status نامشخص → pending + ریدایرکت `payment=pending` و بعداً با status=`SETTLE` در `/api/orders/track` → paid؛ settle ناموفق → paid ماندن با `settlement_status=failed`؛ callback هم‌زمان دوم → انتظار/ریدایرکت درست بر اساس نتیجهٔ نهایی؛ `transactionId` ناشناس → ریدایرکت fail. `cartItems.category` برابر اسلاگ دستهٔ محصول و `transactionId` برابر `tracking_code` بررسی شود.
  - عدم نشت اعتبارنامه‌ها/توکن‌ها در پاسخ‌ها و لاگ‌ها و نبود `authority`/`paymentToken` در URL بازگشت.
- اجرای کامل تست‌های موجود `panel/test` (از جمله Torob API، auth، profile) و `npm run build` برای فرانت.
- بررسی زنده بعد از استقرار: `GET /api/payment/torobpay/eligible?amount=...` با اعتبارنامه‌های واقعی سرور و بررسی پاسخ؛ انجام تراکنش واقعی پرداخت فقط با هماهنگی و تأیید صاحب سایت (چون پول/قسط واقعی جابه‌جا می‌شود).

## تصمیم‌هایی که پیاده‌ساز باید بداند

- `transactionId` سمت ما همان `order.tracking_code` (۸ رقم عددی) است؛ `paymentToken` در `authority` ذخیره می‌شود.
- مبلغ `cartItems.amount` مجموع سطر (قیمت واحد × تعداد) به ریال است و `cartItems.category` اسلاگ `category` محصول (مثل `hashemi`) است؛ مستندات قالب/enum خاصی برای این دو تعریف نکرده، بنابراین اگر ترب‌پی در تست واقعی `1003 invalid input` داد، این نگاشت اصلاح می‌شود.
- پیش‌فرض انتخاب کاربر در فرانت زرین‌پال است تا رفتار فعلی تغییر نکند.
- پردازش callback پایدار و idempotent است؛ خطای مبهم verify هرگز سفارش را failed نمی‌کند، failed/paid شدن با `status` تشخیص داده می‌شود و بازیابی lazy برای callback گم‌شده وجود دارد. در صورت خطای settle، سفارش paid می‌ماند و اتکا به auto-settle مستندات است.
