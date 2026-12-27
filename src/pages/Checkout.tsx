import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { useCart } from "@/contexts/CartContext";
import { useAuth } from "@/contexts/AuthContext";
import { useSEO } from "@/lib/seo";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Phone, ShoppingCart, Trash2, MapPin, CreditCard, Loader2, ShieldCheck, Minus, Plus, Copy, Clock } from "lucide-react";
import { requestPayment, zarinpalStartUrl, priceFmt } from "@/lib/zarinpal";
import { checkTorobPayEligibility } from "@/lib/torobpay";
import { TorobPayMark, TorobPayWordmark } from "@/components/TorobPayBadge";
import { trackOrder, LAST_ORDER_CODE_KEY } from "@/lib/orders";
import { addressToCheckoutInfo, createAddress } from "@/lib/auth";
import { PROVINCES } from "@/lib/provinces";
import {
  DEFAULT_SHIPPING_METHOD,
  type ShippingMethodId,
  totalWeightGrams,
  shippingCostFor,
  shippingLabel,
  isPayOnDelivery,
  isShippingMethodAvailable,
  shippingOptions,
} from "@/lib/shipping";

const ORDER_PHONE = "09934511321";

const EMPTY_INFO = {
  name: "",
  phone: "",
  province: "",
  city: "",
  address: "",
  postalCode: "",
  email: "",
  notes: "",
};

type CheckoutInfo = typeof EMPTY_INFO;

const CHECKOUT_DRAFT_KEY = "rice-bloom-checkout-info";

type PaymentGateway = "zarinpal" | "torobpay";

/** ارقام فارسی/عربی را به انگلیسی تبدیل می‌کند (کاربر ممکن است با کیبورد فارسی تایپ کند). */
function toEnglishDigits(input: string): string {
  return String(input || "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

function normalizeMobile(input: string): string {
  let value = toEnglishDigits(input).replace(/[\s()\-.]/g, "");
  if (value.startsWith("+98")) value = "0" + value.slice(3);
  else if (value.startsWith("0098")) value = "0" + value.slice(4);
  else if (value.startsWith("98") && value.length === 12) value = "0" + value.slice(2);
  else if (value.length === 10 && value.startsWith("9")) value = "0" + value;
  return value;
}

function normalizePostalCode(input: string): string {
  return toEnglishDigits(input).replace(/\D/g, "").slice(0, 10);
}

/**
 * صفحه ثبت سفارش — دو گزینه:
 *  1. پرداخت آنلاین با درگاه زرین‌پال
 *  2. سفارش تلفنی (venie با تماس)
 */
const Checkout = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { items, totalPrice, clearCart, updateQuantity, removeItem } = useCart();
  const { user, refresh } = useAuth();

  const authority = searchParams.get("authority");
  const payment = searchParams.get("payment");
  const codeParam = searchParams.get("code") || "";
  const refParam = searchParams.get("ref") || "";
  const returning = Boolean(authority) || Boolean(payment);
  const clearedRef = useRef(false);

  // اطلاعات ارسال — کنترل‌شده تا اعتبارسنجی و دو مرحله‌ای‌شدن ممکن باشد.
  const [info, setInfo] = useState<CheckoutInfo>(() => {
    try {
      const raw = localStorage.getItem(CHECKOUT_DRAFT_KEY);
      if (raw) return { ...EMPTY_INFO, ...(JSON.parse(raw) as Partial<CheckoutInfo>) };
    } catch {
      /* نادیده بگیر */
    }
    return EMPTY_INFO;
  });
  const [step, setStep] = useState<1 | 2>(1);
  // آیا هنگام ورود به صفحه پیش‌نویس وجود داشت؟ اگر بله، آدرس پیش‌فرض نباید آن را بازنویسی کند.
  const [hadDraft] = useState(() => {
    try {
      return Boolean(localStorage.getItem(CHECKOUT_DRAFT_KEY));
    } catch {
      return false;
    }
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [paying, setPaying] = useState(false);
  const [saveAddress, setSaveAddress] = useState(true);
  const [addressNotice, setAddressNotice] = useState("");
  const prefilledRef = useRef(false);
  const [tracked, setTracked] = useState<{ code: string; ref: string }>(() => ({
    code: codeParam,
    ref: refParam,
  }));
  const [copiedCode, setCopiedCode] = useState(false);
  const [shippingMethod, setShippingMethod] =
    useState<ShippingMethodId>(DEFAULT_SHIPPING_METHOD);
  const [paymentGateway, setPaymentGateway] = useState<PaymentGateway>("zarinpal");
  const [torobEligibility, setTorobEligibility] = useState({
    loading: false,
    eligible: false,
    title: "",
    description: "",
  });

  // وزن و هزینهٔ ارسال از روی اقلام سبد محاسبه می‌شود.
  const orderGrams = totalWeightGrams(items);
  const shippingCost = shippingCostFor(shippingMethod, orderGrams);
  const grandTotal = totalPrice + shippingCost;
  const payOnDelivery = isPayOnDelivery(shippingMethod);

  // بررسی واجد شرایط بودن خرید قسطی ترب‌پی برای مبلغ نهایی (فقط در مرحلهٔ پرداخت).
  useEffect(() => {
    if (step !== 2) return;
    let alive = true;
    setTorobEligibility({ loading: true, eligible: false, title: "", description: "" });
    const timer = window.setTimeout(() => {
      checkTorobPayEligibility(grandTotal)
        .then((result) => {
          if (!alive) return;
          setTorobEligibility({
            loading: false,
            eligible: result.eligible,
            title: result.title,
            description: result.description,
          });
        })
        .catch(() => {
          if (!alive) return;
          setTorobEligibility({ loading: false, eligible: false, title: "", description: "" });
        });
    }, 400);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [step, grandTotal]);

  // در صورت غیرمجاز شدن ترب‌پی، درگاه پیش‌فرض زرین‌پال بازگردد.
  useEffect(() => {
    if (!torobEligibility.eligible) setPaymentGateway("zarinpal");
  }, [torobEligibility.eligible]);

  // پیک موتوری فقط تهران/لاهیجان است؛ با تغییر استان یا شهر، اگر دیگر
  // قابل استفاده نبود، به پست پیشتاز برگرد و خطای مربوطه را پاک کن.
  useEffect(() => {
    if (!isShippingMethodAvailable(shippingMethod, info.province, info.city)) {
      setShippingMethod(DEFAULT_SHIPPING_METHOD);
      setErrors((prev) => (prev.shippingMethod ? { ...prev, shippingMethod: "" } : prev));
    }
  }, [info.province, info.city, shippingMethod]);

  // پیش‌نویس اطلاعات تا با رفرش/بازگشت از درگاه پاک نشود.
  // فقط وقتی حداقل یک فیلد پر شده نوشته می‌شود تا پیش‌نویس خالی جلوی پر شدن
  // خودکار فرم از آدرس ذخیره‌شده را در مراجعهٔ بعدی نگیرد.
  useEffect(() => {
    try {
      const meaningful = Object.values(info).some((v) => String(v || "").trim() !== "");
      if (meaningful) localStorage.setItem(CHECKOUT_DRAFT_KEY, JSON.stringify(info));
      else localStorage.removeItem(CHECKOUT_DRAFT_KEY);
    } catch {
      /* نادیده بگیر */
    }
  }, [info]);

  // اگر کاربر وارد شده و پیش‌نویسی ندارد، فرم با آدرس پیش‌فرض او پر شود.
  // اگر کاربر پیش از رسیدن پاسخ احراز هویت شروع به تایپ کرده باشد، بازنویسی نمی‌شود.
  useEffect(() => {
    if (prefilledRef.current || !user) return;
    prefilledRef.current = true;
    if (hadDraft) return;
    const def = user.addresses.find((a) => a.id === user.default_address_id) || null;
    if (!def) return;
    setInfo((prev) => {
      const touched = Object.values(prev).some((v) => String(v || "").trim() !== "");
      return touched ? prev : { ...EMPTY_INFO, ...addressToCheckoutInfo(def, user.email) };
    });
  }, [user, hadDraft]);

  // ایمیل سفارش برای کاربر واردشده همیشه ایمیل حساب است.
  useEffect(() => {
    if (!user) return;
    setInfo((prev) => (prev.email === user.email ? prev : { ...prev, email: user.email }));
  }, [user]);

  const setField = (key: keyof CheckoutInfo, value: string) => {
    setInfo((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: "" } : prev));
  };

  // بعد از پرداخت موفق، سبد خرید و سفارش موقت پاک شود.
  useEffect(() => {
    if (payment === "success" && !clearedRef.current) {
      clearedRef.current = true;
      clearCart();
      localStorage.removeItem("rice-bloom-pending-order");
      localStorage.removeItem(CHECKOUT_DRAFT_KEY);
    }
  }, [payment, clearCart]);

  // کد پیگیری را از آدرس بگیرد یا از سرور (با authority) واکشی کند؛
  // همین کد بعد از پرداخت به مشتری نشان داده و در مرورگر ذخیره می‌شود.
  useEffect(() => {
    if (payment !== "success") return;
    if (codeParam) {
      setTracked((prev) => ({ ...prev, code: codeParam }));
      try {
        localStorage.setItem(LAST_ORDER_CODE_KEY, codeParam);
      } catch {
        /* نادیده بگیر */
      }
    }
    if (refParam) {
      setTracked((prev) => ({ ...prev, ref: refParam }));
    }
    if ((codeParam && refParam) || !authority) return;

    let alive = true;
    trackOrder({ authority }).then((result) => {
      if (!alive || !result.ok || !result.order) return;
      const code = result.order.tracking_code || "";
      const ref = result.order.ref_id || "";
      setTracked((prev) => ({ code: prev.code || code, ref: prev.ref || ref }));
      if (code) {
        try {
          localStorage.setItem(LAST_ORDER_CODE_KEY, code);
        } catch {
          /* نادیده بگیر */
        }
      }
    });
    return () => {
      alive = false;
    };
  }, [payment, authority, codeParam, refParam]);

  async function copyTrackingCode() {
    if (!tracked.code) return;
    try {
      await navigator.clipboard.writeText(tracked.code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      /* نادیده بگیر */
    }
  }

  useSEO({
    title: "ثبت سفارش | فروشگاه عطر شالیزار",
    description:
      "برای نهایی کردن سفارش برنج ایرانی، اطلاعات ارسال (نام، موبایل، استان، شهر، آدرس و کد پستی) را کامل کنید و پرداخت امن را انجام دهید.",
    path: "/checkout",
    // صفحه پرداخت نباید در نتایج جستجو ظاهر شود (مثل سبد خرید)
    noindex: true,
  });

  // اگر سبد خالی است و در حال بازگشت از درگاه نیستیم، به سبد خرید برگرد
  if (items.length === 0 && !returning) {
    navigate("/cart/");
    return null;
  }

  const lineTotal = (item: (typeof items)[number]) =>
    (item.weight?.price ?? item.price) * item.quantity;

  // ---------- حالت بازگشت از درگاه (تایید پرداخت) ----------
  if (returning) {
    // فقط وقتی هنوز نتیجه‌ای از سرور نرسیده، حالت «در حال تایید» نشان بده.
    const verifying = !payment;

    return (
      <>
        <Navbar />
        <div className="min-h-[calc(100vh-4rem)] bg-gradient-to-br from-green-50 to-green-100 py-12 px-4" dir="rtl">
          <div className="container mx-auto max-w-2xl">
            <Card className="text-center">
              <CardHeader>
                {verifying ? (
                  <>
                    <Loader2 className="w-10 h-10 animate-spin mx-auto mb-4 text-primary" />
                    <h1 className="text-2xl font-bold mb-3">در حال تایید پرداخت...</h1>
                    <p className="text-muted-foreground">
                      لطفاً منتظر بمانید، پرداخت شما بررسی می‌شود.
                    </p>
                  </>
                ) : payment === "success" ? (
                  <>
                    <CreditCard className="w-12 h-12 mx-auto mb-4 text-green-600" />
                    <h1 className="text-2xl font-bold mb-3">پرداخت با موفقیت انجام شد ✅</h1>
                    <p className="text-muted-foreground mb-4">
                      سفارش شما ثبت و تایید شد. کد پیگیری را برای مشاهدهٔ وضعیت
                      سفارش نگه دارید.
                    </p>

                    <div className="my-6 rounded-xl border border-green-200 bg-green-50 p-5">
                      <p className="text-sm text-muted-foreground mb-2">
                        کد پیگیری سفارش
                      </p>
                      <div className="flex items-center justify-center gap-3 flex-wrap">
                        <span
                          dir="ltr"
                          className="font-mono text-3xl md:text-4xl font-bold tracking-[0.2em] text-green-800"
                        >
                          {tracked.code || "—"}
                        </span>
                        {tracked.code && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={copyTrackingCode}
                            className="gap-1.5"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            {copiedCode ? "کپی شد" : "کپی"}
                          </Button>
                        )}
                      </div>
                      {tracked.ref && (
                        <p className="text-sm mt-3 text-muted-foreground">
                          کد رهگیری پرداخت:{" "}
                          <span dir="ltr" className="font-mono text-foreground">
                            {tracked.ref}
                          </span>
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground mt-3 leading-6">
                        برای پیگیری، کد بالا و شماره موبایل خودتان را در صفحهٔ
                        پیگیری سفارش وارد کنید.
                      </p>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-3">
                      <Button asChild className="flex-1 h-12">
                        <Link
                          to={
                            tracked.code
                              ? `/track/?code=${encodeURIComponent(tracked.code)}`
                              : "/track/"
                          }
                        >
                          پیگیری سفارش
                        </Link>
                      </Button>
                      <Button variant="outline" asChild className="flex-1 h-12">
                        <Link to="/shop/">بازگشت به فروشگاه</Link>
                      </Button>
                    </div>

                    {!user ? (
                      <p className="text-sm text-muted-foreground mt-4">
                        حساب کاربری دارید؟{" "}
                        <Link
                          to="/login/?next=/profile/"
                          className="text-primary font-medium hover:underline"
                        >
                          با ایمیل وارد شوید و همهٔ سفارش‌هایتان را یک‌جا ببینید
                        </Link>
                      </p>
                    ) : null}
                  </>
                ) : payment === "pending" ? (
                  <>
                    <Clock className="w-12 h-12 mx-auto mb-4 text-amber-600" />
                    <h1 className="text-2xl font-bold mb-3">پرداخت در حال بررسی است</h1>
                    <p className="text-muted-foreground mb-4 leading-7">
                      اگر مبلغ از حساب شما کسر شده باشد، وضعیت سفارش به‌طور خودکار
                      به‌روزرسانی می‌شود. می‌توانید با کد پیگیری و شماره موبایل خود،
                      سفارش را پیگیری کنید.
                    </p>

                    {(tracked.code || codeParam) && (
                      <div className="my-6 rounded-xl border border-amber-200 bg-amber-50 p-5">
                        <p className="text-sm text-muted-foreground mb-2">
                          کد پیگیری سفارش
                        </p>
                        <span
                          dir="ltr"
                          className="font-mono text-3xl md:text-4xl font-bold tracking-[0.2em] text-amber-800"
                        >
                          {tracked.code || codeParam}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row gap-3">
                      <Button asChild className="flex-1 h-12">
                        <Link
                          to={
                            tracked.code || codeParam
                              ? `/track/?code=${encodeURIComponent(tracked.code || codeParam)}`
                              : "/track/"
                          }
                        >
                          پیگیری سفارش
                        </Link>
                      </Button>
                      <Button variant="outline" asChild className="flex-1 h-12">
                        <Link to="/cart/">بازگشت به سبد خرید</Link>
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <Phone className="w-10 h-10 mx-auto mb-4 text-red-600" />
                    <h1 className="text-2xl font-bold mb-3">پرداخت انجام نشد ❌</h1>
                    <p className="text-muted-foreground mb-6">
                      پرداخت شما توسط درگاه تایید نشد یا لغو شد. می‌توانید دوباره تلاش کنید
                      یا با تماس تلفنی سفارش را ثبت کنید.
                    </p>
                    <div className="flex flex-col sm:flex-row gap-3">
                      <Button asChild className="flex-1">
                        <Link to="/cart/">دوباره تلاش کنید</Link>
                      </Button>
                      <Button variant="outline" asChild className="flex-1">
                        <a href={`tel:${ORDER_PHONE}`} dir="ltr">
                          تماس تلفنی
                        </a>
                      </Button>
                    </div>
                  </>
                )}
              </CardHeader>
            </Card>
          </div>
        </div>
        <Footer />
      </>
    );
  }

  return (
    <>
      <Navbar />
      <div className="min-h-[calc(100vh-4rem)] bg-gradient-to-br from-green-50 to-green-100 py-12 px-4" dir="rtl">
        <div className="container mx-auto max-w-5xl">
          <div className="text-center mb-8">
            <h1 className="text-3xl md:text-4xl font-bold mb-3">ثبت سفارش</h1>
            <p className="text-muted-foreground">
              اطلاعات ارسال را کامل وارد کنید، سپس پرداخت را انجام دهید.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-5 gap-8">
            {/* خلاصه سفارش */}
            <Card className="lg:col-span-3">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-xl">
                  <ShoppingCart className="w-5 h-5" />
                  خلاصه سفارش شما
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {items.map((item) => (
                    <div
                      key={`${item.id}-${item.weight?.value || "default"}`}
                      className="flex items-center gap-4 p-3 border rounded-lg bg-white"
                    >
                      <img
                        src={item.image_url}
                        alt={item.name}
                        className="w-16 h-16 object-cover rounded-lg"
                        onError={(e) => { e.currentTarget.src = "/placeholder.svg"; }}
                      />
                      <div className="flex-1 min-w-0">
                        <Link to={`/product/${item.slug}/`} className="font-bold hover:text-primary">
                          {item.name}
                        </Link>
                        {item.weight && (
                          <p className="text-sm text-muted-foreground">وزن: {item.weight.value}</p>
                        )}
                        {/* ویرایش تعداد و حذف، همین‌جا در صفحهٔ ثبت سفارش */}
                        <div className="mt-2 flex items-center gap-2">
                          <div className="flex items-center gap-1 border border-border rounded-lg p-0.5 bg-muted/30">
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7"
                              aria-label="کاهش تعداد"
                              onClick={() =>
                                updateQuantity(item.id, item.quantity - 1, item.weight?.value)
                              }
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </Button>
                            <span className="mx-1 text-sm font-medium min-w-[24px] text-center">
                              {priceFmt(item.quantity)}
                            </span>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7"
                              aria-label="افزایش تعداد"
                              onClick={() =>
                                updateQuantity(item.id, item.quantity + 1, item.weight?.value)
                              }
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                          <Button
                            size="icon"
                            variant="outline"
                            className="h-8 w-8 text-red-600 hover:text-red-700 hover:bg-red-50"
                            aria-label="حذف از سبد"
                            onClick={() => removeItem(item.id, item.weight?.value)}
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </div>
                      <div className="text-left font-bold whitespace-nowrap">
                        {priceFmt(lineTotal(item))}
                        <span className="text-xs font-normal text-muted-foreground"> تومان</span>
                      </div>
                    </div>
                  ))}

                  <div className="border-t pt-4 space-y-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">جمع کالاها:</span>
                      <span>{priceFmt(totalPrice)} تومان</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">
                        هزینهٔ {shippingLabel(shippingMethod)}:
                      </span>
                      <span>
                        {payOnDelivery ? "پس‌کرایه (هنگام تحویل)" : `${priceFmt(shippingCost)} تومان`}
                      </span>
                    </div>
                    <div className="flex justify-between items-center text-lg font-bold pt-2 border-t">
                      <span>{payOnDelivery ? "مبلغ قابل پرداخت:" : "مبلغ قابل پرداخت (با ارسال):"}</span>
                      <span className="text-primary">{priceFmt(grandTotal)} تومان</span>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* ستون راست: مرحله ۱ اطلاعات ارسال، مرحله ۲ پرداخت */}
            <div className="lg:col-span-2 space-y-4">
              <div className="flex items-center gap-2 text-sm">
                <span
                  className={`rounded-full px-3 py-1 ${
                    step === 1
                      ? "bg-green-600 text-white"
                      : "bg-white text-green-700 border border-green-200"
                  }`}
                >
                  ۱. اطلاعات ارسال
                </span>
                <span className="text-muted-foreground">←</span>
                <span
                  className={`rounded-full px-3 py-1 ${
                    step === 2
                      ? "bg-green-600 text-white"
                      : "bg-white text-muted-foreground border border-border"
                  }`}
                >
                  ۲. پرداخت
                </span>
              </div>

              {step === 1 ? (
                <Card className="h-fit">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-xl">
                      <MapPin className="w-5 h-5" />
                      اطلاعات ارسال
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <p className="text-sm text-muted-foreground leading-6">
                      این اطلاعات برای ارسال سفارش استفاده می‌شود؛ لطفاً کامل و دقیق وارد
                      کنید. موارد ستاره‌دار (*) اجباری هستند.
                    </p>

                    {user && user.addresses.length > 0 ? (
                      <div>
                        <Label htmlFor="saved-address">آدرس‌های من</Label>
                        <select
                          id="saved-address"
                          value=""
                          onChange={(e) => {
                            const found = user.addresses.find((a) => a.id === e.target.value);
                            if (found) {
                              setInfo({ ...EMPTY_INFO, ...addressToCheckoutInfo(found, user.email) });
                              setErrors({});
                            }
                          }}
                          className="flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base md:text-sm"
                        >
                          <option value="">انتخاب از آدرس‌های ذخیره‌شده</option>
                          {user.addresses.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.label} — {a.city} — {a.address.slice(0, 30)}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : null}

                    <div className="space-y-3">
                      <div>
                        <Label htmlFor="customer-name">نام و نام خانوادگی *</Label>
                        <Input
                          id="customer-name"
                          placeholder="مثلاً علی احمدی"
                          value={info.name}
                          onChange={(e) => setField("name", e.target.value)}
                          aria-invalid={Boolean(errors.name)}
                          className={errors.name ? "border-red-500" : ""}
                        />
                        {errors.name && (
                          <p className="text-xs text-red-600 mt-1">{errors.name}</p>
                        )}
                      </div>

                      <div>
                        <Label htmlFor="customer-phone">شماره موبایل *</Label>
                        <Input
                          id="customer-phone"
                          type="tel"
                          inputMode="tel"
                          dir="ltr"
                          placeholder="09123456789"
                          value={info.phone}
                          onChange={(e) => setField("phone", e.target.value)}
                          aria-invalid={Boolean(errors.phone)}
                          className={errors.phone ? "border-red-500" : ""}
                        />
                        {errors.phone && (
                          <p className="text-xs text-red-600 mt-1">{errors.phone}</p>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label htmlFor="customer-province">استان *</Label>
                          <select
                            id="customer-province"
                            value={info.province}
                            onChange={(e) => setField("province", e.target.value)}
                            className={`flex h-10 w-full rounded-md border bg-background px-3 py-2 text-sm ${
                              errors.province ? "border-red-500" : "border-input"
                            }`}
                          >
                            <option value="">انتخاب کنید</option>
                            {PROVINCES.map((province) => (
                              <option key={province} value={province}>
                                {province}
                              </option>
                            ))}
                          </select>
                          {errors.province && (
                            <p className="text-xs text-red-600 mt-1">{errors.province}</p>
                          )}
                        </div>
                        <div>
                          <Label htmlFor="customer-city">شهر *</Label>
                          <Input
                            id="customer-city"
                            placeholder="مثلاً لاهیجان"
                            value={info.city}
                            onChange={(e) => setField("city", e.target.value)}
                            aria-invalid={Boolean(errors.city)}
                            className={errors.city ? "border-red-500" : ""}
                          />
                          {errors.city && (
                            <p className="text-xs text-red-600 mt-1">{errors.city}</p>
                          )}
                        </div>
                      </div>

                      <div>
                        <Label htmlFor="customer-address">آدرس کامل *</Label>
                        <textarea
                          id="customer-address"
                          rows={3}
                          placeholder="خیابان، کوچه، پلاک، واحد"
                          value={info.address}
                          onChange={(e) => setField("address", e.target.value)}
                          aria-invalid={Boolean(errors.address)}
                          className={`flex w-full rounded-md border bg-background px-3 py-2 text-sm ${
                            errors.address ? "border-red-500" : "border-input"
                          }`}
                        />
                        {errors.address && (
                          <p className="text-xs text-red-600 mt-1">{errors.address}</p>
                        )}
                      </div>

                      <div>
                        <Label htmlFor="customer-postal">کد پستی *</Label>
                        <Input
                          id="customer-postal"
                          inputMode="numeric"
                          dir="ltr"
                          maxLength={10}
                          placeholder="۱۰ رقم"
                          value={info.postalCode}
                          onChange={(e) =>
                            setField("postalCode", normalizePostalCode(e.target.value))
                          }
                          aria-invalid={Boolean(errors.postalCode)}
                          className={errors.postalCode ? "border-red-500" : ""}
                        />
                        {errors.postalCode && (
                          <p className="text-xs text-red-600 mt-1">{errors.postalCode}</p>
                        )}
                      </div>

                      {user ? (
                        <div className="space-y-2">
                          <label className="flex items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              className="accent-green-600"
                              checked={saveAddress}
                              onChange={(e) => setSaveAddress(e.target.checked)}
                            />
                            این آدرس را در حسابم ذخیره کن
                          </label>
                          {addressNotice ? (
                            <p className="text-xs text-muted-foreground">{addressNotice}</p>
                          ) : null}
                        </div>
                      ) : null}

                      <div>
                        <Label>روش ارسال *</Label>
                        <div className="space-y-2 mt-1">
                          {shippingOptions(orderGrams, priceFmt, {
                            province: info.province,
                            city: info.city,
                          }).map((option) => (
                            <label
                              key={option.id}
                              className={`flex items-start gap-3 rounded-lg border p-3 text-sm transition-colors ${
                                !option.available
                                  ? "border-input bg-muted/40 opacity-60 cursor-not-allowed"
                                  : shippingMethod === option.id
                                    ? "border-green-600 bg-green-50 cursor-pointer"
                                    : "border-input bg-white hover:border-green-300 cursor-pointer"
                              }`}
                            >
                              <input
                                type="radio"
                                name="shipping-method"
                                className="mt-1 accent-green-600"
                                value={option.id}
                                checked={shippingMethod === option.id}
                                disabled={!option.available}
                                onChange={() => setShippingMethod(option.id)}
                              />
                              <span>
                                <span className="font-medium block">{option.label}</span>
                                <span className="text-muted-foreground leading-6">{option.hint}</span>
                              </span>
                            </label>
                          ))}
                        </div>
                        {errors.shippingMethod && (
                          <p className="text-xs text-red-600 mt-1">{errors.shippingMethod}</p>
                        )}
                        <p className="text-xs text-muted-foreground mt-2">
                          وزن تقریبی سفارش: {priceFmt(orderGrams / 1000)} کیلوگرم
                        </p>
                      </div>

                      <div>
                        <Label htmlFor="customer-email">
                          {user ? "ایمیل حساب شما" : "ایمیل (اختیاری)"}
                        </Label>
                        <Input
                          id="customer-email"
                          type="email"
                          dir="ltr"
                          placeholder="name@example.com"
                          value={user ? user.email : info.email}
                          onChange={(e) => setField("email", e.target.value)}
                          readOnly={Boolean(user)}
                          className={user ? "bg-muted/40 text-muted-foreground" : ""}
                        />
                        {user ? (
                          <p className="text-xs text-muted-foreground mt-1">
                            سفارش‌های این حساب همیشه با همین ایمیل ثبت می‌شوند.
                          </p>
                        ) : null}
                      </div>

                      <div>
                        <Label htmlFor="customer-notes">توضیحات سفارش (اختیاری)</Label>
                        <textarea
                          id="customer-notes"
                          rows={2}
                          placeholder="مثلاً قبل از ارسال تماس بگیرید"
                          value={info.notes}
                          onChange={(e) => setField("notes", e.target.value)}
                          className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-base md:text-sm"
                        />
                      </div>
                    </div>

                    <Button
                      onClick={goToPayment}
                      className="w-full h-12 text-base bg-green-600 hover:bg-green-700 text-white"
                    >
                      ادامه به پرداخت
                    </Button>

                    <Button asChild variant="outline" className="w-full">
                      <a href={`tel:${ORDER_PHONE}`} dir="ltr">
                        <Phone className="w-4 h-4 mr-2" />
                        سفارش تلفنی (تماس با {ORDER_PHONE})
                      </a>
                    </Button>

                    <Button
                      variant="ghost"
                      className="w-full text-red-600 hover:text-red-700 hover:bg-red-50"
                      onClick={() => {
                        if (confirm("سبد خرید خالی شود؟ (پس از ثبت سفارش)")) {
                          clearCart();
                          navigate("/");
                        }
                      }}
                    >
                      <Trash2 className="w-4 h-4 mr-2" />
                      سبد را خالی کن
                    </Button>
                  </CardContent>
                </Card>
              ) : (
                <Card className="h-fit">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-xl">
                      <CreditCard className="w-5 h-5" />
                      پرداخت
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {addressNotice ? (
                      <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs leading-6 text-amber-800">
                        {addressNotice}
                      </p>
                    ) : null}
                    <div className="rounded-lg border bg-white p-3 text-sm space-y-1.5">
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">گیرنده:</span>
                        <span className="font-medium">{info.name}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">موبایل:</span>
                        <span dir="ltr">{normalizeMobile(info.phone)}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">استان / شهر:</span>
                        <span>
                          {info.province} — {info.city}
                        </span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">کد پستی:</span>
                        <span dir="ltr">{normalizePostalCode(info.postalCode)}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">آدرس: </span>
                        <span>{info.address}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">روش ارسال:</span>
                        <span className="font-medium">{shippingLabel(shippingMethod)}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">هزینهٔ ارسال:</span>
                        <span>
                          {payOnDelivery
                            ? "پس‌کرایه (هنگام تحویل)"
                            : `${priceFmt(shippingCost)} تومان`}
                        </span>
                      </div>
                      <div className="flex justify-between gap-3 border-t pt-2">
                        <span className="text-muted-foreground">مبلغ قابل پرداخت:</span>
                        <span className="font-bold text-green-700">
                          {priceFmt(grandTotal)} تومان
                        </span>
                      </div>
                      {info.notes && (
                        <div>
                          <span className="text-muted-foreground">توضیحات: </span>
                          <span>{info.notes}</span>
                        </div>
                      )}
                      <Button
                        variant="link"
                        className="h-auto p-0 text-green-700"
                        onClick={() => setStep(1)}
                      >
                        ویرایش اطلاعات
                      </Button>
                    </div>

                    <div className="space-y-2">
                      <Label>روش پرداخت</Label>
                      <button
                        type="button"
                        aria-pressed={paymentGateway === "zarinpal"}
                        onClick={() => setPaymentGateway("zarinpal")}
                        className={`w-full text-right rounded-lg border p-3 text-sm transition-colors ${
                          paymentGateway === "zarinpal"
                            ? "border-green-600 bg-green-50"
                            : "border-input bg-white hover:border-green-300"
                        }`}
                      >
                        <span className="font-medium block">پرداخت آنلاین با زرین‌پال</span>
                        <span className="text-muted-foreground">پرداخت امن با کارت‌های بانکی</span>
                      </button>
                      {torobEligibility.eligible && (
                        <button
                          type="button"
                          aria-pressed={paymentGateway === "torobpay"}
                          onClick={() => setPaymentGateway("torobpay")}
                          className={`w-full text-right rounded-xl border-2 p-3 text-sm transition-colors ${
                            paymentGateway === "torobpay"
                              ? "border-green-600 bg-green-100 shadow-sm"
                              : "border-green-500/50 bg-green-50 hover:border-green-600"
                          }`}
                        >
                          <span className="flex items-center gap-3">
                            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white shadow-sm">
                              <TorobPayMark className="h-8 w-8" />
                            </span>
                            <span className="min-w-0">
                              <span className="flex flex-wrap items-center gap-2">
                                <TorobPayWordmark className="text-base" />
                                <span className="font-bold text-green-900">
                                  {torobEligibility.title || "خرید قسطی با ترب‌پی"}
                                </span>
                              </span>
                              {torobEligibility.description ? (
                                <span className="block text-green-800">
                                  {torobEligibility.description}
                                </span>
                              ) : null}
                            </span>
                          </span>
                        </button>
                      )}
                      {torobEligibility.loading && (
                        <p className="text-xs text-muted-foreground">
                          در حال بررسی روش‌های پرداخت...
                        </p>
                      )}
                    </div>

                    <Button
                      onClick={handlePayOnline}
                      disabled={paying}
                      className="w-full h-14 text-lg bg-green-600 hover:bg-green-700 text-white flex items-center justify-center gap-2"
                    >
                      {paying ? (
                        <Loader2 className="w-5 h-5 animate-spin" />
                      ) : (
                        <CreditCard className="w-5 h-5" />
                      )}
                      {paying
                        ? "در حال انتقال به درگاه..."
                        : `پرداخت ${priceFmt(grandTotal)} تومان`}
                    </Button>

                    {payOnDelivery && (
                      <p className="text-xs text-muted-foreground leading-6">
                        هزینهٔ ارسال {shippingLabel(shippingMethod)} هنگام تحویل مرسوله توسط
                        مشتری پرداخت می‌شود و در مبلغ آنلاین لحاظ نشده است.
                      </p>
                    )}

                    <div className="rounded-lg bg-muted p-3 text-sm border border-border">
                      <p className="flex items-center gap-2 text-muted-foreground leading-6">
                        <ShieldCheck className="w-4 h-4 text-green-600 shrink-0" />
                        پرداخت امن از طریق درگاه زرین‌پال انجام می‌شود؛ مبلغ از کارت شما کسر و
                        پس از بازگشت به سایت، سفارش ثبت می‌شود.
                      </p>
                    </div>

                    <Button asChild variant="outline" className="w-full">
                      <a href={`tel:${ORDER_PHONE}`} dir="ltr">
                        <Phone className="w-4 h-4 mr-2" />
                        سفارش تلفنی (تماس با {ORDER_PHONE})
                      </a>
                    </Button>
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        </div>
      </div>
      <Footer />
    </>
  );

  function validateInfo() {
    const next: Record<string, string> = {};
    if (info.name.trim().length < 3) {
      next.name = "نام و نام خانوادگی را کامل وارد کنید.";
    }
    if (!/^09\d{9}$/.test(normalizeMobile(info.phone))) {
      next.phone = "شماره موبایل باید ۱۱ رقم و با ۰۹ شروع شود.";
    }
    if (!info.province) {
      next.province = "استان را انتخاب کنید.";
    }
    if (info.city.trim().length < 2) {
      next.city = "نام شهر را وارد کنید.";
    }
    if (info.address.trim().length < 10) {
      next.address = "آدرس کامل (خیابان، کوچه، پلاک، واحد) را وارد کنید.";
    }
    if (!/^\d{10}$/.test(normalizePostalCode(info.postalCode))) {
      next.postalCode = "کد پستی باید ۱۰ رقم باشد.";
    }
    if (!isShippingMethodAvailable(shippingMethod, info.province, info.city)) {
      next.shippingMethod =
        "روش ارسال را انتخاب کنید.";
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  async function saveAddressToAccount() {
    if (!user || !saveAddress) return;
    const result = await createAddress({
      label: "آدرس خرید",
      name: info.name.trim(),
      mobile: normalizeMobile(info.phone),
      province: info.province,
      city: info.city.trim(),
      address: info.address.trim(),
      postal_code: normalizePostalCode(info.postalCode),
    });
    if (result.ok) {
      setAddressNotice("");
      void refresh();
    } else {
      setAddressNotice(result.message);
    }
  }

  function goToPayment() {
    if (!validateInfo()) return;
    void saveAddressToAccount();
    setStep(2);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function handlePayOnline() {
    if (!validateInfo()) {
      setStep(1);
      return;
    }

    const mobile = normalizeMobile(info.phone);
    const postalCode = normalizePostalCode(info.postalCode);
    const description = `سفارش — ${items.length} محصول — ${shippingLabel(shippingMethod)} — مجموع ${priceFmt(grandTotal)} تومان`;
    // قیمت نهایی در سرور از روی همین اقلام دوباره محاسبه می‌شود.
    const paymentItems = items.map((i) => ({
      id: i.id,
      slug: i.slug,
      weight: i.weight?.value ?? null,
      quantity: i.quantity,
    }));

    try {
      setPaying(true);
      const result = await requestPayment({
        amount: grandTotal,
        items: paymentItems,
        description,
        customer_name: info.name.trim(),
        customer_email: info.email.trim(),
        customer_mobile: mobile,
        customer_address: info.address.trim(),
        customer_province: info.province,
        customer_city: info.city.trim(),
        customer_postal_code: postalCode,
        customer_notes: info.notes.trim(),
        shipping_method: shippingMethod,
        gateway: paymentGateway,
      });

      if (!result.ok || !result.authority) {
        if (result.fields && Object.keys(result.fields).length > 0) {
          const map: Record<string, keyof CheckoutInfo> = {
            customer_name: "name",
            customer_mobile: "phone",
            customer_province: "province",
            customer_city: "city",
            customer_address: "address",
            customer_postal_code: "postalCode",
            customer_email: "email",
          };
          const nextErrors: Record<string, string> = {};
          for (const [key, message] of Object.entries(result.fields)) {
            const field = map[key];
            if (field) nextErrors[field] = message;
          }
          setErrors(nextErrors);
          setStep(1);
        }
        alert(result.message || "خطا در ایجاد پرداخت. لطفاً دوباره تلاش کنید.");
        return;
      }

      if (paymentGateway === "torobpay" && !result.url) {
        alert("خطا در اتصال به درگاه ترب‌پی. لطفاً دوباره تلاش کنید.");
        return;
      }

      // سفارش موقت مرورگر برای پیگیری/پشتیبانی بعد از بازگشت
      const order = {
        id: result.orderId || crypto.randomUUID(),
        created_at: new Date().toISOString(),
        amount: grandTotal,
        authority: result.authority,
        gateway: paymentGateway,
        status: "pending",
        shipping: {
          method: shippingMethod,
          label: shippingLabel(shippingMethod),
          cost: shippingCost,
          payer: payOnDelivery ? "customer" : "order",
        },
        customer: {
          name: info.name.trim(),
          phone: mobile,
          email: info.email.trim(),
          province: info.province,
          city: info.city.trim(),
          address: info.address.trim(),
          postal_code: postalCode,
          notes: info.notes.trim(),
        },
        items: items.map((i) => ({
          id: i.id,
          name: i.name,
          slug: i.slug,
          weight: i.weight?.value || null,
          quantity: i.quantity,
          price: i.weight?.price ?? i.price,
        })),
      };
      localStorage.setItem("rice-bloom-pending-order", JSON.stringify(order));

      window.location.href =
        paymentGateway === "torobpay"
          ? (result.url as string)
          : result.url || zarinpalStartUrl(result.authority);
    } catch (err) {
      alert("خطا در اتصال به سرور پرداخت. لطفاً چند لحظه بعد دوباره تلاش کنید.");
      console.error(err);
    } finally {
      setPaying(false);
    }
  }
};

export default Checkout;
