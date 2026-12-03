import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { useSEO } from "@/lib/seo";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { priceFmt } from "@/lib/zarinpal";
import {
  LAST_ORDER_CODE_KEY,
  trackOrder,
  type TrackedOrder,
} from "@/lib/orders";
import {
  CheckCircle2,
  Clock3,
  Copy,
  CreditCard,
  Loader2,
  MapPin,
  Package,
  PackageCheck,
  Phone,
  ReceiptText,
  Search,
  Truck,
} from "lucide-react";

const ORDER_PHONE = "09354299785";

const STEPS = [
  { label: "ثبت سفارش", icon: Package },
  { label: "پرداخت", icon: CreditCard },
  { label: "آماده‌سازی", icon: PackageCheck },
  { label: "ارسال", icon: Truck },
  { label: "تحویل", icon: CheckCircle2 },
] as const;

const STATUS_STYLES: Record<string, string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  processing: "bg-green-50 text-green-700 border-green-200",
  shipped: "bg-blue-50 text-blue-700 border-blue-200",
  delivered: "bg-green-100 text-green-800 border-green-300",
  canceled: "bg-gray-100 text-gray-700 border-gray-200",
  failed: "bg-red-50 text-red-700 border-red-200",
};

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

function faDate(iso?: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("fa-IR", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Asia/Tehran",
    });
  } catch {
    return "—";
  }
}

function initialCode(): string {
  const fromUrl = new URLSearchParams(window.location.search).get("code") || "";
  if (fromUrl) return toEnglishDigits(fromUrl).replace(/\D/g, "").slice(0, 8);
  try {
    return (localStorage.getItem(LAST_ORDER_CODE_KEY) || "").slice(0, 8);
  } catch {
    return "";
  }
}

const TrackOrder = () => {
  const [searchParams] = useSearchParams();
  const [code, setCode] = useState(initialCode);
  const [mobile, setMobile] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [order, setOrder] = useState<TrackedOrder | null>(null);
  const [copied, setCopied] = useState(false);

  const hasCodeParam = Boolean(searchParams.get("code"));

  useSEO({
    title: "پیگیری سفارش | عطر شالیزار",
    description:
      "وضعیت سفارش برنج و چای عطر شالیزار را با کد پیگیری ۸ رقمی و شماره موبایل ببینید؛ مراحل پرداخت، آماده‌سازی، ارسال و تحویل.",
    path: "/track",
    noindex: true,
  });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanCode = toEnglishDigits(code).replace(/\D/g, "").slice(0, 8);
    const cleanMobile = normalizeMobile(mobile);

    if (!/^\d{8}$/.test(cleanCode)) {
      setError("کد پیگیری باید ۸ رقم باشد.");
      return;
    }
    if (!/^09\d{9}$/.test(cleanMobile)) {
      setError("شماره موبایل باید ۱۱ رقم و با ۰۹ شروع شود.");
      return;
    }

    setLoading(true);
    setError("");
    setOrder(null);
    const result = await trackOrder({ code: cleanCode, mobile: cleanMobile });
    if (result.ok && result.order) {
      setOrder(result.order);
      setCode(cleanCode);
      try {
        localStorage.setItem(LAST_ORDER_CODE_KEY, cleanCode);
      } catch {
        /* نادیده بگیر */
      }
    } else {
      setError(result.message || "سفارشی با این مشخصات پیدا نشد.");
    }
    setLoading(false);
  }

  async function copyCode() {
    if (!order?.tracking_code) return;
    try {
      await navigator.clipboard.writeText(order.tracking_code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* نادیده بگیر */
    }
  }

  const showTimeline =
    order && !["canceled", "failed"].includes(order.status_key);

  return (
    <>
      <Navbar />
      <div
        className="min-h-[calc(100vh-4rem)] bg-gradient-to-br from-green-50 to-green-100 py-12 px-4"
        dir="rtl"
      >
        <div className="container mx-auto max-w-3xl">
          <div className="text-center mb-8">
            <h1 className="text-3xl md:text-4xl font-bold mb-3">پیگیری سفارش</h1>
            <p className="text-muted-foreground">
              کد پیگیری ۸ رقمی و شماره موبایلی که هنگام خرید وارد کردید را
              بنویسید تا وضعیت سفارش را ببینید.
            </p>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-xl">
                <Search className="w-5 h-5" />
                جستجوی سفارش
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <Label htmlFor="track-code">کد پیگیری *</Label>
                    <Input
                      id="track-code"
                      dir="ltr"
                      inputMode="numeric"
                      maxLength={8}
                      placeholder="۱۲۳۴۵۶۷۸"
                      value={code}
                      onChange={(e) => {
                        setCode(toEnglishDigits(e.target.value).replace(/\D/g, "").slice(0, 8));
                        setError("");
                      }}
                    />
                  </div>
                  <div>
                    <Label htmlFor="track-mobile">شماره موبایل *</Label>
                    <Input
                      id="track-mobile"
                      dir="ltr"
                      inputMode="tel"
                      maxLength={11}
                      placeholder="۰۹۱۲۳۴۵۶۷۸۹"
                      value={mobile}
                      onChange={(e) => {
                        setMobile(toEnglishDigits(e.target.value).replace(/\D/g, "").slice(0, 11));
                        setError("");
                      }}
                    />
                  </div>
                </div>

                {hasCodeParam && !order && (
                  <p className="text-xs text-muted-foreground">
                    کد پیگیری از صفحهٔ پرداخت پر شده است؛ فقط شماره موبایل را
                    وارد کنید و «پیگیری» را بزنید.
                  </p>
                )}

                {error && (
                  <p className="text-sm text-red-600" role="alert">
                    {error}
                  </p>
                )}

                <Button type="submit" className="w-full h-12 text-base" disabled={loading}>
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin ml-2" />
                      در حال جستجو...
                    </>
                  ) : (
                    "پیگیری سفارش"
                  )}
                </Button>
              </form>
            </CardContent>
          </Card>

          {order && (
            <Card className="mt-6">
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <CardTitle className="flex items-center gap-2 text-xl">
                    <ReceiptText className="w-5 h-5" />
                    سفارش{" "}
                    <span dir="ltr" className="font-mono">
                      {order.tracking_code}
                    </span>
                  </CardTitle>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium ${
                      STATUS_STYLES[order.status_key] || STATUS_STYLES.pending
                    }`}
                  >
                    {order.status_key === "delivered" ? (
                      <CheckCircle2 className="w-4 h-4" />
                    ) : (
                      <Clock3 className="w-4 h-4" />
                    )}
                    {order.status_label}
                  </span>
                </div>
              </CardHeader>
              <CardContent className="space-y-6">
                {showTimeline && (
                  <div className="grid grid-cols-5 gap-1">
                    {STEPS.map((step, index) => {
                      const Icon = step.icon;
                      const done = index <= order.step;
                      return (
                        <div key={step.label} className="text-center">
                          <div className="relative flex items-center justify-center">
                            {index > 0 && (
                              <span
                                className={`absolute right-1/2 left-0 top-1/2 h-0.5 -translate-y-1/2 ${
                                  index <= order.step ? "bg-green-600" : "bg-border"
                                }`}
                              />
                            )}
                            <span
                              className={`relative z-10 flex h-9 w-9 items-center justify-center rounded-full border-2 ${
                                done
                                  ? "border-green-600 bg-green-600 text-white"
                                  : "border-border bg-white text-muted-foreground"
                              }`}
                            >
                              <Icon className="w-4 h-4" />
                            </span>
                          </div>
                          <p
                            className={`mt-2 text-[11px] sm:text-xs ${
                              done ? "font-medium text-green-700" : "text-muted-foreground"
                            }`}
                          >
                            {step.label}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="rounded-lg border bg-white p-4 space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">کد پیگیری سفارش:</span>
                    <span className="flex items-center gap-2">
                      <b dir="ltr" className="font-mono text-base">
                        {order.tracking_code}
                      </b>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2"
                        onClick={copyCode}
                        aria-label="کپی کد پیگیری"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {copied ? "کپی شد" : "کپی"}
                      </Button>
                    </span>
                  </div>
                  {order.ref_id && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">کد رهگیری پرداخت:</span>
                      <span dir="ltr" className="font-mono">
                        {order.ref_id}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">مبلغ پرداخت‌شده:</span>
                    <span>{priceFmt(order.amount)} تومان</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">تاریخ ثبت:</span>
                    <span>{faDate(order.created_at)}</span>
                  </div>
                  {order.shipping && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">روش ارسال:</span>
                      <span className="text-left">
                        {order.shipping.label}
                        {order.shipping.payer === "customer"
                          ? " — هزینه هنگام تحویل"
                          : order.shipping.cost > 0
                            ? ` — ${priceFmt(order.shipping.cost)} تومان`
                            : ""}
                      </span>
                    </div>
                  )}
                </div>

                <div>
                  <h2 className="font-bold mb-3">اقلام سفارش</h2>
                  <ul className="space-y-2 text-sm">
                    {order.items.map((item, index) => (
                      <li
                        key={`${item.name}-${index}`}
                        className="flex items-start justify-between gap-3 border-b last:border-0 pb-2 last:pb-0"
                      >
                        <span>
                          {item.name}
                          {item.weight ? (
                            <span className="text-muted-foreground"> — {item.weight}</span>
                          ) : null}
                          <span className="text-muted-foreground"> × {priceFmt(item.quantity)}</span>
                        </span>
                        <span className="whitespace-nowrap">
                          {priceFmt(item.unit_price * item.quantity)} تومان
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-lg bg-muted/40 p-4 text-sm space-y-1">
                  <div className="flex items-center gap-2">
                    <MapPin className="w-4 h-4 text-muted-foreground" />
                    <span className="font-medium">{order.customer.name}</span>
                  </div>
                  <p className="text-muted-foreground">
                    {[order.customer.province, order.customer.city]
                      .filter(Boolean)
                      .join(" — ")}
                  </p>
                  {order.customer.mobile && (
                    <p className="text-muted-foreground" dir="ltr">
                      {order.customer.mobile}
                    </p>
                  )}
                </div>

                <div className="rounded-lg border border-green-200 bg-green-50/60 p-4 text-sm leading-6">
                  <p className="font-medium mb-1">پیگیری تلفنی</p>
                  <p className="text-muted-foreground">
                    اگر سؤالی دربارهٔ وضعیت سفارش دارید، با شمارهٔ زیر تماس
                    بگیرید یا در بله/واتساپ پیام دهید.
                  </p>
                  <a
                    href={`tel:${ORDER_PHONE}`}
                    dir="ltr"
                    className="inline-flex items-center gap-2 mt-2 font-bold text-green-700"
                  >
                    <Phone className="w-4 h-4" />
                    {ORDER_PHONE}
                  </a>
                </div>
              </CardContent>
            </Card>
          )}

          <p className="text-center text-sm text-muted-foreground mt-6">
            کد پیگیری را ندارید؟{" "}
            <Link to="/contact/" className="text-primary font-medium hover:underline">
              با ما تماس بگیرید
            </Link>
          </p>
        </div>
      </div>
      <Footer />
    </>
  );
};

export default TrackOrder;
