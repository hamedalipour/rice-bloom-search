import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { useSEO } from "@/lib/seo";
import { getAuthStatus, requestOtp, safeNext, verifyOtp } from "@/lib/auth";
import { useAuth } from "@/contexts/AuthContext";
import { ArrowRight, Loader2, Mail, ShieldCheck } from "lucide-react";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function toEnglishDigits(input: string): string {
  return String(input || "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

function clock(total: number): string {
  const safe = Math.max(0, total);
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

function maskEmail(value: string): string {
  const email = value.trim().toLowerCase();
  const at = email.indexOf("@");
  if (at < 1) return email;
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

const Login = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, refresh } = useAuth();
  const next = safeNext(searchParams.get("next"));

  const [statusLoading, setStatusLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [emailError, setEmailError] = useState("");
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [expiresIn, setExpiresIn] = useState(0);
  const [resendIn, setResendIn] = useState(0);
  const emailRef = useRef<HTMLInputElement>(null);

  useSEO({
    title: "ورود به حساب | عطر شالیزار",
    description: "ورود با ایمیل و کد یکبارمصرف به حساب عطر شالیزار.",
    path: "/login",
    noindex: true,
  });

  useEffect(() => {
    let alive = true;
    getAuthStatus().then((result) => {
      if (!alive) return;
      if (result.ok) {
        setEnabled(result.data.enabled);
        setStatusMessage(result.data.enabled ? "" : "disabled");
      } else {
        setEnabled(false);
        setStatusMessage(result.message);
      }
      setStatusLoading(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (step !== "code") return;
    const id = window.setInterval(() => {
      setExpiresIn((value) => (value > 0 ? value - 1 : 0));
      setResendIn((value) => (value > 0 ? value - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [step]);

  useEffect(() => {
    if (statusLoading || !enabled || step !== "email") return;
    emailRef.current?.focus();
  }, [statusLoading, enabled, step]);

  if (user) return <Navigate to={next} replace />;

  async function handleRequestOtp(event?: React.FormEvent) {
    event?.preventDefault();
    const clean = email.trim().toLowerCase();
    setError("");
    setEmailError("");

    if (!EMAIL_RE.test(clean)) {
      setEmailError("ایمیل معتبر نیست.");
      return;
    }

    setSending(true);
    const result = await requestOtp(clean);
    setSending(false);

    if (!result.ok) {
      if (result.fields?.email) setEmailError(result.fields.email);
      setError(result.message);
      return;
    }

    setEmail(clean);
    setCode("");
    setExpiresIn(Number(result.data.expires_in) || 600);
    setResendIn(Number(result.data.resend_in) || 60);
    setStep("code");
  }

  async function handleVerify(event?: React.FormEvent) {
    event?.preventDefault();
    if (verifying || code.length !== 6) return;
    setError("");
    setVerifying(true);
    const result = await verifyOtp(email, code);
    setVerifying(false);

    if (!result.ok) {
      setError(result.message);
      setCode("");
      return;
    }

    await refresh();
    navigate(next, { replace: true });
  }

  async function handleResend() {
    if (resendIn > 0 || sending) return;
    setError("");
    setSending(true);
    const result = await requestOtp(email);
    setSending(false);

    if (!result.ok) {
      setError(result.message);
      return;
    }

    setCode("");
    setExpiresIn(Number(result.data.expires_in) || 600);
    setResendIn(Number(result.data.resend_in) || 60);
  }

  function backToEmail() {
    setStep("email");
    setCode("");
    setError("");
    setEmailError("");
  }

  return (
    <>
      <Navbar />
      <div
        className="min-h-[calc(100vh-4rem)] bg-gradient-to-br from-green-50 to-green-100 py-12 px-4"
        dir="rtl"
      >
        <div className="container mx-auto max-w-md">
          <div className="text-center mb-8">
            <h1 className="text-3xl md:text-4xl font-bold mb-3">ورود به حساب</h1>
            <p className="text-muted-foreground">
              با ایمیل وارد شوید تا سفارش‌ها و آدرس‌هایتان را یک‌جا ببینید.
              خرید مهمان هم بدون ورود ممکن است.
            </p>
          </div>

          {statusLoading ? (
            <Card>
              <CardContent className="py-12 text-center">
                <Loader2 className="w-8 h-8 animate-spin mx-auto text-primary" />
                <p className="mt-4 text-muted-foreground">در حال بررسی وضعیت ورود...</p>
              </CardContent>
            </Card>
          ) : !enabled ? (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-xl">
                  <Mail className="w-5 h-5" />
                  ورود ایمیلی هنوز فعال نشده است
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-sm text-muted-foreground">
                <p>
                  فعلاً می‌توانید مهمان خرید کنید یا سفارش را با کد پیگیری
                  ببینید. به‌زودی ورود با ایمیل هم فعال می‌شود.
                </p>
                {statusMessage && statusMessage !== "disabled" ? (
                  <p className="text-red-600" role="alert">
                    {statusMessage}
                  </p>
                ) : null}
                <div className="flex flex-col sm:flex-row gap-3">
                  <Button asChild className="flex-1">
                    <Link to="/shop/">رفتن به فروشگاه</Link>
                  </Button>
                  <Button asChild variant="outline" className="flex-1">
                    <Link to="/track/">پیگیری سفارش</Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : step === "email" ? (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-xl">
                  <Mail className="w-5 h-5" />
                  ورود با ایمیل
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleRequestOtp} className="space-y-4">
                  <div>
                    <Label htmlFor="login-email">ایمیل *</Label>
                    <Input
                      id="login-email"
                      ref={emailRef}
                      type="email"
                      dir="ltr"
                      autoComplete="email"
                      placeholder="you@example.com"
                      value={email}
                      onChange={(event) => {
                        setEmail(event.target.value);
                        setEmailError("");
                        setError("");
                      }}
                      aria-invalid={Boolean(emailError)}
                    />
                    {emailError ? (
                      <p className="text-sm text-red-600 mt-1" role="alert">
                        {emailError}
                      </p>
                    ) : null}
                    <p className="text-xs text-muted-foreground mt-2">
                      یک کد ۶ رقمی به همین ایمیل فرستاده می‌شود.
                    </p>
                  </div>

                  {error ? (
                    <p className="text-sm text-red-600" role="alert">
                      {error}
                    </p>
                  ) : null}

                  <Button type="submit" className="w-full h-12 text-base" disabled={sending}>
                    {sending ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin ml-2" />
                        در حال ارسال کد...
                      </>
                    ) : (
                      "دریافت کد"
                    )}
                  </Button>

                  <p className="text-center text-xs text-muted-foreground">
                    بدون حساب هم می‌توانید{" "}
                    <Link to="/checkout/" className="text-primary hover:underline">
                      مهمان خرید کنید
                    </Link>{" "}
                    یا سفارش را{" "}
                    <Link to="/track/" className="text-primary hover:underline">
                      با کد پیگیری
                    </Link>{" "}
                    ببینید.
                  </p>
                </form>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-xl">
                  <ShieldCheck className="w-5 h-5" />
                  کد ارسال‌شده را وارد کنید
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleVerify} className="space-y-4">
                  <p className="text-sm text-muted-foreground">
                    کد ۶ رقمی به{" "}
                    <span dir="ltr" className="font-medium text-foreground">
                      {maskEmail(email)}
                    </span>{" "}
                    فرستاده شد.
                  </p>

                  <div className="flex justify-center" dir="ltr">
                    <InputOTP
                      maxLength={6}
                      value={code}
                      onChange={(value) =>
                        setCode(toEnglishDigits(value).replace(/\D/g, "").slice(0, 6))
                      }
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoFocus
                    >
                      <InputOTPGroup>
                        {[0, 1, 2, 3, 4, 5].map((index) => (
                          <InputOTPSlot key={index} index={index} />
                        ))}
                      </InputOTPGroup>
                    </InputOTP>
                  </div>

                  <p className="text-center text-xs text-muted-foreground">
                    {expiresIn > 0
                      ? `اعتبار کد: ${clock(expiresIn)}`
                      : "کد منقضی شده است؛ کد تازه بگیرید."}
                  </p>

                  {error ? (
                    <p className="text-sm text-red-600" role="alert">
                      {error}
                    </p>
                  ) : null}

                  <Button
                    type="submit"
                    className="w-full h-12 text-base"
                    disabled={verifying || code.length !== 6}
                  >
                    {verifying ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin ml-2" />
                        در حال ورود...
                      </>
                    ) : (
                      "ورود"
                    )}
                  </Button>

                  <div className="flex items-center justify-between gap-3 text-sm">
                    <button
                      type="button"
                      onClick={handleResend}
                      disabled={resendIn > 0 || sending}
                      className="text-primary hover:underline disabled:text-muted-foreground disabled:no-underline"
                    >
                      {sending
                        ? "در حال ارسال..."
                        : resendIn > 0
                          ? `ارسال دوباره (${clock(resendIn)})`
                          : "ارسال دوبارهٔ کد"}
                    </button>
                    <button
                      type="button"
                      onClick={backToEmail}
                      className="inline-flex items-center gap-1 text-muted-foreground hover:text-primary"
                    >
                      <ArrowRight className="w-4 h-4" />
                      تغییر ایمیل
                    </button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      <Footer />
    </>
  );
};

export default Login;
