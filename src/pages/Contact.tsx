import { useState } from "react";
import { Link } from "react-router-dom";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { useSEO, buildStoreJsonLd, buildBreadcrumbJsonLd } from "@/lib/seo";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Phone, Mail, MapPin, Send } from "lucide-react";
import { API_BASE } from "@/lib/zarinpal";
import { toast } from "sonner";

const Contact = () => {
  useSEO({
    title: "تماس با عطر شالیزار | تلفن و آدرس فروشگاه در لاهیجان",
    description:
      "برای سفارش تلفنی برنج ایرانی و چای لاهیجان یا پرسش‌های خود با عطر شالیزار در لاهیجان گیلان تماس بگیرید؛ تلفن ۰۹۹۳۴۵۱۱۳۲۱ – پاسخگویی ۹ تا ۱۴ و ۱۷ تا ۲۲.",
    path: "/contact",
    jsonLd: [
      buildStoreJsonLd(),
      buildBreadcrumbJsonLd([
        { name: "خانه", path: "/" },
        { name: "تماس با ما", path: "/contact" },
      ]),
    ],
  });

  const [formData, setFormData] = useState({

    name: "",
    email: "",
    phone: "",
    message: "",
  });
  const [sending, setSending] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;

    const payload = {
      name: formData.name.trim(),
      email: formData.email.trim(),
      phone: formData.phone.trim(),
      message: formData.message.trim(),
    };

    if (!payload.name || !payload.email || !payload.message) {
      toast.error("لطفاً تمام فیلدهای الزامی را پر کنید");
      return;
    }

    setSending(true);
    try {
      const res = await fetch(`${API_BASE}/api/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || data?.ok === false) {
        toast.error("پیام ارسال نشد", {
          description:
            data?.error ||
            "ارتباط با سرور برقرار نشد؛ لطفاً دوباره تلاش کنید یا تلفنی تماس بگیرید.",
        });
        return;
      }

      toast.success("پیام شما با موفقیت ارسال شد", {
        description: "به زودی با شما تماس خواهیم گرفت",
      });

      setFormData({ name: "", email: "", phone: "", message: "" });
    } catch {
      toast.error("پیام ارسال نشد", {
        description:
          "اتصال اینترنت را بررسی کنید یا تلفنی با فروشگاه تماس بگیرید.",
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />

      <main className="flex-1">
        {/* Page Header */}
        <section className="bg-muted/50 py-12 border-b border-border">
          <div className="container mx-auto px-4">
            <h1 className="text-4xl md:text-5xl font-bold mb-4 text-foreground">
              تماس با عطر شالیزار
            </h1>
            <p className="text-lg text-muted-foreground">
              برای سفارش تلفنی برنج و چای، پیگیری سفارش یا هر پرسشی با ما تماس
              بگیرید. محصولات را هم می‌توانید در{" "}
              <Link to="/shop/" className="text-primary hover:underline">
                فروشگاه آنلاین
              </Link>{" "}
              ببینید.
            </p>
          </div>
        </section>

        <section className="py-16">
          <div className="container mx-auto px-4">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
              {/* Contact Info */}
              <div className="space-y-6">
                <Card className="border-border">
                  <CardContent className="p-6">
                    <div className="flex items-start gap-4">
                      <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-primary/10 flex-shrink-0">
                        <Phone className="h-6 w-6 text-primary" />
                      </div>
                      <div>
                        <h3 className="font-bold mb-2 text-foreground">تلفن تماس</h3>
                        <p className="text-muted-foreground">
                          <a href="tel:+989934511321" dir="ltr" className="hover:text-primary transition-colors">09934511321</a>
                        </p>
                        <p className="text-muted-foreground">
                          <a href="tel:+989221580764" dir="ltr" className="hover:text-primary transition-colors">09221580764</a>
                        </p>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                <Card className="border-border">
                  <CardContent className="p-6">
                    <div className="flex items-start gap-4">
                      <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-primary/10 flex-shrink-0">
                        <Mail className="h-6 w-6 text-primary" />
                      </div>
                      <div>
                        <h3 className="font-bold mb-2 text-foreground">ایمیل</h3>
                        <a
                          href="mailto:atreshlizar.rice@gmail.com"
                          className="text-muted-foreground hover:text-primary transition-colors"
                        >
                          atreshlizar.rice@gmail.com
                        </a>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                <Card className="border-border">
                  <CardContent className="p-6">
                    <div className="flex items-start gap-4">
                      <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-primary/10 flex-shrink-0">
                        <MapPin className="h-6 w-6 text-primary" />
                      </div>
                      <div>
                        <h3 className="font-bold mb-2 text-foreground">آدرس</h3>
                        <p className="text-muted-foreground">
                          لاهیجان میدان چهارپادشاه خیابان کاشف غربی نبش کاشف غربی پنج فروشگاه مهدوی
                        </p>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* Working Hours */}
                <Card className="border-border">
                  <CardHeader>
                    <CardTitle>ساعات کاری</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-2 text-muted-foreground">
                      <div className="flex justify-between">
                        <span>همه روز:</span>
                        <span>۹:۰۰ - ۱۴:۰۰ و ۱۷:۰۰ - ۲۲:۰۰</span>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* Contact Form */}
              <div className="lg:col-span-2">
                <Card className="border-border">
                  <CardHeader>
                    <CardTitle className="text-2xl">فرم تماس</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <form onSubmit={handleSubmit} className="space-y-6">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <div className="space-y-2">
                          <Label htmlFor="name">نام و نام خانوادگی *</Label>
                          <Input
                            id="name"
                            value={formData.name}
                            onChange={(e) =>
                              setFormData({ ...formData, name: e.target.value })
                            }
                            placeholder="نام خود را وارد کنید"
                            required
                          />
                        </div>

                        <div className="space-y-2">
                          <Label htmlFor="email">ایمیل *</Label>
                          <Input
                            id="email"
                            type="email"
                            value={formData.email}
                            onChange={(e) =>
                              setFormData({ ...formData, email: e.target.value })
                            }
                            placeholder="example@email.com"
                            required
                          />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <Label htmlFor="phone">شماره تماس</Label>
                        <Input
                          id="phone"
                          type="tel"
                          value={formData.phone}
                          onChange={(e) =>
                            setFormData({ ...formData, phone: e.target.value })
                          }
                          placeholder="09123456789"
                          dir="ltr"
                        />
                      </div>

                      <div className="space-y-2">
                        <Label htmlFor="message">پیام شما *</Label>
                        <Textarea
                          id="message"
                          value={formData.message}
                          onChange={(e) =>
                            setFormData({ ...formData, message: e.target.value })
                          }
                          placeholder="پیام خود را اینجا بنویسید..."
                          rows={6}
                          required
                        />
                      </div>

                      <Button
                        type="submit"
                        size="lg"
                        className="w-full gap-2"
                        disabled={sending}
                      >
                        <Send className={`h-5 w-5 ${sending ? "animate-pulse" : ""}`} />
                        {sending ? "در حال ارسال..." : "ارسال پیام"}
                      </Button>
                    </form>
                  </CardContent>
                </Card>
              </div>
            </div>
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
};

export default Contact;
