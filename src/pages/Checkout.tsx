import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { useCart } from "@/contexts/CartContext";
import { useSEO } from "@/lib/seo";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ShoppingCart, Trash2, Phone, ArrowRight, MapPin, ShieldCheck } from "lucide-react";
import { priceFmt } from "@/lib/zarinpal";

const ORDER_PHONE = "09354299785";

/**
 * صفحه «ثبت سفارش» — مرور سبد و رفتن به صفحهٔ جداگانهٔ اطلاعات ارسال و پرداخت.
 * خود فرم اطلاعات و پرداخت در /checkout/payment/ است.
 */
const Checkout = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { items, totalPrice, clearCart } = useCart();

  // سازگاری با لینک‌های قدیمی بازگشت از درگاه: /checkout/?payment=...&authority=...
  if (searchParams.has("authority") || searchParams.has("payment")) {
    const qs = searchParams.toString();
    return <Navigate to={`/checkout/payment/${qs ? `?${qs}` : ""}`} replace />;
  }

  useSEO({
    title: "ثبت سفارش | فروشگاه عطر شالیزار",
    description:
      "مرور سبد خرید و ادامهٔ ثبت سفارش برنج و چای ایرانی؛ در مرحله بعد اطلاعات ارسال و پرداخت امن تکمیل می‌شود.",
    path: "/checkout",
    // صفحه ثبت سفارش نباید در نتایج جستجو ظاهر شود (مثل سبد خرید)
    noindex: true,
  });

  // اگر سبد خالی است، به سبد خرید برگرد
  if (items.length === 0) {
    return <Navigate to="/cart/" replace />;
  }

  const lineTotal = (item: (typeof items)[number]) =>
    (item.weight?.price ?? item.price) * item.quantity;

  return (
    <>
      <Navbar />
      <div
        className="min-h-[calc(100vh-4rem)] bg-gradient-to-br from-green-50 to-green-100 py-12 px-4"
        dir="rtl"
      >
        <div className="container mx-auto max-w-5xl">
          <div className="text-center mb-8">
            <h1 className="text-3xl md:text-4xl font-bold mb-3">ثبت سفارش</h1>
            <p className="text-muted-foreground">
              سبد خرید خود را بررسی کنید؛ در مرحله بعد اطلاعات ارسال و پرداخت را تکمیل
              می‌کنید.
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
                        onError={(e) => {
                          e.currentTarget.src = "/placeholder.svg";
                        }}
                      />
                      <div className="flex-1 min-w-0">
                        <Link
                          to={`/product/${item.slug}/`}
                          className="font-bold hover:text-primary"
                        >
                          {item.name}
                        </Link>
                        {item.weight && (
                          <p className="text-sm text-muted-foreground">
                            وزن: {item.weight.value}
                          </p>
                        )}
                        <p className="text-sm">تعداد: {priceFmt(item.quantity)}</p>
                      </div>
                      <div className="text-left font-bold whitespace-nowrap">
                        {priceFmt(lineTotal(item))}
                        <span className="text-xs font-normal text-muted-foreground"> تومان</span>
                      </div>
                    </div>
                  ))}

                  <div className="border-t pt-4 flex justify-between items-center text-lg font-bold">
                    <span>مجموع کل:</span>
                    <span className="text-primary">{priceFmt(totalPrice)} تومان</span>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* ادامه فرایند */}
            <div className="lg:col-span-2 space-y-4">
              <Card className="h-fit">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-xl">
                    <MapPin className="w-5 h-5" />
                    اطلاعات ارسال و پرداخت
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <p className="text-sm text-muted-foreground leading-6">
                    در صفحه بعد نام، موبایل، استان، شهر، آدرس کامل و کد پستی را وارد
                    می‌کنید و سپس مبلغ را به‌صورت امن پرداخت می‌کنید.
                  </p>

                  <Button
                    asChild
                    className="w-full h-14 text-lg bg-green-600 hover:bg-green-700 text-white"
                  >
                    <Link to="/checkout/payment/">
                      ادامه به اطلاعات ارسال و پرداخت
                      <ArrowRight className="w-5 h-5 mr-2 rotate-180" />
                    </Link>
                  </Button>

                  <div className="rounded-lg bg-muted p-3 text-sm border border-border">
                    <p className="flex items-center gap-2 text-muted-foreground leading-6">
                      <ShieldCheck className="w-4 h-4 text-green-600 shrink-0" />
                      پرداخت امن از طریق درگاه زرین‌پال انجام می‌شود و سفارش فقط پس از تایید
                      پرداخت ثبت می‌گردد.
                    </p>
                  </div>

                  <Button variant="outline" asChild className="w-full">
                    <Link to="/cart/">ویرایش سبد خرید</Link>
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
            </div>
          </div>
        </div>
      </div>
      <Footer />
    </>
  );
};

export default Checkout;
