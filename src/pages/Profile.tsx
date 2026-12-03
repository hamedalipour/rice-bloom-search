import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSEO } from "@/lib/seo";
import { priceFmt } from "@/lib/zarinpal";
import { PROVINCES } from "@/lib/provinces";
import { useAuth } from "@/contexts/AuthContext";
import {
  claimOrder,
  createAddress,
  deleteAddress,
  getMyOrders,
  setDefaultAddress,
  updateAddress,
  type Address,
  type AddressInput,
  type ProfileOrder,
} from "@/lib/auth";
import {
  CheckCircle2,
  Clock3,
  Copy,
  Loader2,
  LogOut,
  Mail,
  MapPin,
  Package,
  Pencil,
  Plus,
  ReceiptText,
  Star,
  Trash2,
  UserRound,
} from "lucide-react";

const STATUS_STYLES: Record<string, string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  processing: "bg-green-50 text-green-700 border-green-200",
  shipped: "bg-blue-50 text-blue-700 border-blue-200",
  delivered: "bg-green-100 text-green-800 border-green-300",
  canceled: "bg-gray-100 text-gray-700 border-gray-200",
  failed: "bg-red-50 text-red-700 border-red-200",
};

const EMPTY_ADDRESS: AddressInput = {
  label: "",
  name: "",
  mobile: "",
  province: "",
  city: "",
  address: "",
  postal_code: "",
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

function normalizePostalCode(input: string): string {
  return toEnglishDigits(input).replace(/\D/g, "").slice(0, 10);
}

function faDate(iso?: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString("fa-IR", {
      dateStyle: "medium",
      timeZone: "Asia/Tehran",
    });
  } catch {
    return "—";
  }
}

function itemSummary(order: ProfileOrder): string {
  return (order.items || [])
    .map((item) => `${item.name}${item.weight ? ` (${item.weight})` : ""} × ${item.quantity}`)
    .join("، ");
}

const Profile = () => {
  const navigate = useNavigate();
  const { user, loading, refresh, signOut } = useAuth();

  const [orders, setOrders] = useState<ProfileOrder[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [ordersError, setOrdersError] = useState("");
  const [copiedCode, setCopiedCode] = useState("");

  const [addresses, setAddresses] = useState<Address[]>([]);
  const [defaultAddressId, setDefaultAddressId] = useState<string | null>(null);
  const [addressNotice, setAddressNotice] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<AddressInput>(EMPTY_ADDRESS);
  const [formError, setFormError] = useState("");
  const [formFields, setFormFields] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Address | null>(null);

  const [claimCode, setClaimCode] = useState("");
  const [claimMobile, setClaimMobile] = useState("");
  const [claimError, setClaimError] = useState("");
  const [claimSuccess, setClaimSuccess] = useState("");
  const [claiming, setClaiming] = useState(false);

  useSEO({
    title: "حساب من | عطر شالیزار",
    description: "سفارش‌ها و آدرس‌های ذخیره‌شدهٔ شما در عطر شالیزار.",
    path: "/profile",
    noindex: true,
  });

  useEffect(() => {
    if (!user) return;
    setAddresses(user.addresses || []);
    setDefaultAddressId(user.default_address_id);
  }, [user]);

  const loadOrders = useCallback(async () => {
    setOrdersLoading(true);
    setOrdersError("");
    const result = await getMyOrders();
    if (result.ok) {
      setOrders(result.data.orders);
    } else {
      setOrdersError(result.message);
    }
    setOrdersLoading(false);
  }, []);

  useEffect(() => {
    if (!user) return;
    void loadOrders();
  }, [user, loadOrders]);

  if (loading) {
    return (
      <>
        <Navbar />
        <div
          className="min-h-[calc(100vh-4rem)] bg-gradient-to-br from-green-50 to-green-100 flex items-center justify-center px-4"
          dir="rtl"
        >
          <div className="text-center">
            <Loader2 className="w-8 h-8 animate-spin mx-auto text-primary" />
            <p className="mt-4 text-muted-foreground">در حال بارگذاری حساب...</p>
          </div>
        </div>
        <Footer />
      </>
    );
  }

  if (!user) return <Navigate to="/login/?next=/profile/" replace />;

  function applyAddressResult(result: {
    addresses: Address[];
    default_address_id: string | null;
  }) {
    setAddresses(result.addresses);
    setDefaultAddressId(result.default_address_id);
    void refresh();
  }

  function openCreate() {
    if (addresses.length >= 5) {
      setAddressNotice("برای ذخیرهٔ آدرس جدید یکی را در حسابم حذف کن.");
      return;
    }
    setEditingId(null);
    setForm(EMPTY_ADDRESS);
    setFormError("");
    setFormFields({});
    setAddressNotice("");
    setFormOpen(true);
  }

  function openEdit(address: Address) {
    setEditingId(address.id);
    setForm({
      label: address.label,
      name: address.name,
      mobile: address.mobile,
      province: address.province,
      city: address.city,
      address: address.address,
      postal_code: address.postal_code,
    });
    setFormError("");
    setFormFields({});
    setFormOpen(true);
  }

  function setField(key: keyof AddressInput, value: string) {
    setForm((previous) => ({ ...previous, [key]: value }));
    setFormFields((previous) => (previous[key] ? { ...previous, [key]: "" } : previous));
  }

  function validateForm() {
    const fields: Record<string, string> = {};
    if (form.name.trim().length < 3) {
      fields.name = "نام گیرنده را کامل وارد کنید.";
    }
    if (!/^09\d{9}$/.test(normalizeMobile(form.mobile))) {
      fields.mobile = "شماره موبایل باید ۱۱ رقم و با ۰۹ شروع شود.";
    }
    if (!form.province) {
      fields.province = "استان را انتخاب کنید.";
    }
    if (form.city.trim().length < 2) {
      fields.city = "نام شهر را وارد کنید.";
    }
    if (form.address.trim().length < 10) {
      fields.address = "آدرس کامل (خیابان، کوچه، پلاک، واحد) را وارد کنید.";
    }
    if (!/^\d{10}$/.test(normalizePostalCode(form.postal_code))) {
      fields.postal_code = "کد پستی باید ۱۰ رقم باشد.";
    }
    setFormFields(fields);
    return Object.keys(fields).length === 0;
  }

  async function handleSaveAddress(event: React.FormEvent) {
    event.preventDefault();
    setFormError("");
    if (!validateForm()) return;

    const payload: AddressInput = {
      label: form.label.trim() || "خانه",
      name: form.name.trim(),
      mobile: normalizeMobile(form.mobile),
      province: form.province,
      city: form.city.trim(),
      address: form.address.trim(),
      postal_code: normalizePostalCode(form.postal_code),
    };

    setSaving(true);
    const result = editingId
      ? await updateAddress(editingId, payload)
      : await createAddress(payload);
    setSaving(false);

    if (!result.ok) {
      setFormError(result.message);
      if (result.fields) setFormFields(result.fields);
      return;
    }

    applyAddressResult(result.data);
    setFormOpen(false);
    setEditingId(null);
    setForm(EMPTY_ADDRESS);
    setAddressNotice("");
  }

  async function handleDeleteAddress() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setAddressNotice("");
    const result = await deleteAddress(target.id);
    if (!result.ok) {
      setAddressNotice(result.message);
      return;
    }
    applyAddressResult(result.data);
  }

  async function handleSetDefault(address: Address) {
    setAddressNotice("");
    const result = await setDefaultAddress(address.id);
    if (!result.ok) {
      setAddressNotice(result.message);
      return;
    }
    applyAddressResult(result.data);
  }

  async function handleClaim(event: React.FormEvent) {
    event.preventDefault();
    setClaimError("");
    setClaimSuccess("");

    const code = toEnglishDigits(claimCode).replace(/\D/g, "").slice(0, 8);
    const mobile = normalizeMobile(claimMobile);
    if (!/^\d{8}$/.test(code)) {
      setClaimError("کد پیگیری باید ۸ رقم باشد.");
      return;
    }
    if (!/^09\d{9}$/.test(mobile)) {
      setClaimError("شماره موبایل باید ۱۱ رقم و با ۰۹ شروع شود.");
      return;
    }

    setClaiming(true);
    const result = await claimOrder(code, mobile);
    setClaiming(false);

    if (!result.ok) {
      setClaimError(result.message);
      return;
    }

    setClaimSuccess(
      result.data.already
        ? "این سفارش از قبل به حساب شما وصل بود."
        : "سفارش به حساب شما وصل شد.",
    );
    setClaimCode("");
    setClaimMobile("");
    await loadOrders();
    void refresh();
  }

  async function handleSignOut() {
    await signOut();
    navigate("/", { replace: true });
  }

  async function copyTracking(code: string | null) {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(""), 2000);
    } catch {
      /* کپی اختیاری است */
    }
  }

  return (
    <>
      <Navbar />
      <div
        className="min-h-[calc(100vh-4rem)] bg-gradient-to-br from-green-50 to-green-100 py-10 px-4"
        dir="rtl"
      >
        <div className="container mx-auto max-w-4xl">
          <div className="text-center mb-8">
            <h1 className="text-3xl md:text-4xl font-bold mb-3">حساب من</h1>
            <p className="text-muted-foreground">
              سفارش‌ها، آدرس‌های ذخیره‌شده و اتصال سفارش‌های قبلی در یک‌جا.
            </p>
          </div>

          <Card className="mb-6">
            <CardContent className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
                  <UserRound className="w-6 h-6" />
                </span>
                <div>
                  <p className="font-bold text-lg">{user.name}</p>
                  <p className="text-sm text-muted-foreground flex items-center gap-1.5" dir="ltr">
                    <Mail className="w-3.5 h-3.5" />
                    {user.email}
                  </p>
                </div>
              </div>
              <Button variant="outline" onClick={handleSignOut} className="sm:w-auto w-full">
                <LogOut className="w-4 h-4 ml-2" />
                خروج
              </Button>
            </CardContent>
          </Card>

          <Tabs defaultValue="orders" dir="rtl" className="space-y-4">
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="orders">سفارش‌های من</TabsTrigger>
              <TabsTrigger value="addresses">آدرس‌های من</TabsTrigger>
              <TabsTrigger value="claim">اتصال سفارش</TabsTrigger>
            </TabsList>

            <TabsContent value="orders" className="space-y-4">
              {ordersLoading ? (
                <Card>
                  <CardContent className="py-10 text-center">
                    <Loader2 className="w-7 h-7 animate-spin mx-auto text-primary" />
                    <p className="mt-3 text-muted-foreground">در حال دریافت سفارش‌ها...</p>
                  </CardContent>
                </Card>
              ) : ordersError ? (
                <Card>
                  <CardContent className="py-8 text-center space-y-3">
                    <p className="text-red-600" role="alert">
                      {ordersError}
                    </p>
                    <Button variant="outline" onClick={() => void loadOrders()}>
                      تلاش دوباره
                    </Button>
                  </CardContent>
                </Card>
              ) : orders.length === 0 ? (
                <Card>
                  <CardContent className="py-10 text-center space-y-3">
                    <Package className="w-10 h-10 mx-auto text-muted-foreground" />
                    <p className="text-muted-foreground">هنوز سفارشی ثبت نکرده‌اید.</p>
                    <Button asChild>
                      <Link to="/shop/">مشاهده محصولات</Link>
                    </Button>
                  </CardContent>
                </Card>
              ) : (
                orders.map((order) => (
                  <Card key={order.id}>
                    <CardContent className="p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <ReceiptText className="w-5 h-5 text-primary" />
                          <span className="font-bold">سفارش</span>
                          <span dir="ltr" className="font-mono font-bold">
                            {order.tracking_code || "—"}
                          </span>
                          {order.tracking_code ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2"
                              onClick={() => void copyTracking(order.tracking_code)}
                              aria-label="کپی کد پیگیری"
                            >
                              <Copy className="w-3.5 h-3.5" />
                              {copiedCode === order.tracking_code ? "کپی شد" : "کپی"}
                            </Button>
                          ) : null}
                        </div>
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

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                        <div className="rounded-lg border bg-white p-3">
                          <p className="text-muted-foreground">مبلغ سفارش</p>
                          <p className="font-bold mt-1">{priceFmt(order.amount)} تومان</p>
                        </div>
                        <div className="rounded-lg border bg-white p-3">
                          <p className="text-muted-foreground">تاریخ ثبت</p>
                          <p className="font-medium mt-1">{faDate(order.created_at)}</p>
                        </div>
                      </div>

                      {order.items.length > 0 ? (
                        <p className="text-sm text-muted-foreground">
                          {itemSummary(order)}
                        </p>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-between gap-3">
                        {order.shipping ? (
                          <span className="text-sm text-muted-foreground">
                            ارسال: {order.shipping.label}
                          </span>
                        ) : (
                          <span />
                        )}
                        {order.tracking_code ? (
                          <Button asChild variant="outline" size="sm">
                            <Link to={`/track/?code=${encodeURIComponent(order.tracking_code)}`}>
                              مشاهده و پیگیری
                            </Link>
                          </Button>
                        ) : null}
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </TabsContent>

            <TabsContent value="addresses" className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">
                  حداکثر ۵ آدرس؛ یکی از آن‌ها پیش‌فرض است و در چک‌اوت پیشنهاد می‌شود.
                </p>
                <Button onClick={openCreate} disabled={addresses.length >= 5}>
                  <Plus className="w-4 h-4 ml-2" />
                  افزودن آدرس
                </Button>
              </div>

              {addresses.length >= 5 ? (
                <p className="text-xs text-muted-foreground">
                  برای آدرس جدید یکی را حذف کنید.
                </p>
              ) : null}

              {addressNotice ? (
                <p className="text-sm text-amber-700" role="status">
                  {addressNotice}
                </p>
              ) : null}

              {addresses.length === 0 ? (
                <Card>
                  <CardContent className="py-10 text-center space-y-3">
                    <MapPin className="w-10 h-10 mx-auto text-muted-foreground" />
                    <p className="text-muted-foreground">هنوز آدرسی ذخیره نکرده‌اید.</p>
                    <Button onClick={openCreate}>
                      <Plus className="w-4 h-4 ml-2" />
                      افزودن اولین آدرس
                    </Button>
                  </CardContent>
                </Card>
              ) : (
                addresses.map((address) => (
                  <Card key={address.id}>
                    <CardContent className="p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <span className="font-bold">{address.label || "آدرس"}</span>
                          {address.id === defaultAddressId ? (
                            <Badge className="bg-primary/10 text-primary border-primary/20">
                              پیش‌فرض
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {address.id !== defaultAddressId ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => void handleSetDefault(address)}
                            >
                              <Star className="w-3.5 h-3.5 ml-1.5" />
                              پیش‌فرض
                            </Button>
                          ) : null}
                          <Button variant="outline" size="sm" onClick={() => openEdit(address)}>
                            <Pencil className="w-3.5 h-3.5 ml-1.5" />
                            ویرایش
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="text-red-600 hover:text-red-700"
                            onClick={() => setDeleteTarget(address)}
                          >
                            <Trash2 className="w-3.5 h-3.5 ml-1.5" />
                            حذف
                          </Button>
                        </div>
                      </div>

                      <div className="text-sm space-y-1">
                        <p>
                          {address.name} —{" "}
                          <span dir="ltr" className="font-mono">
                            {address.mobile}
                          </span>
                        </p>
                        <p className="text-muted-foreground">
                          {address.province}، {address.city}
                        </p>
                        <p>{address.address}</p>
                        <p className="text-muted-foreground">
                          کد پستی:{" "}
                          <span dir="ltr" className="font-mono">
                            {address.postal_code}
                          </span>
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </TabsContent>

            <TabsContent value="claim">
              <Card>
                <CardHeader>
                  <CardTitle className="text-xl">اتصال سفارش قبلی</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <p className="text-sm text-muted-foreground">
                    اگر قبل از ساخته‌شدن حساب خرید کرده‌اید، با کد پیگیری ۸ رقمی
                    و شماره موبایل همان سفارش، آن را به این حساب وصل کنید.
                  </p>

                  <form onSubmit={handleClaim} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <Label htmlFor="claim-code">کد پیگیری ۸ رقمی *</Label>
                        <Input
                          id="claim-code"
                          dir="ltr"
                          inputMode="numeric"
                          maxLength={8}
                          placeholder="۱۲۳۴۵۶۷۸"
                          value={claimCode}
                          onChange={(event) => {
                            setClaimCode(
                              toEnglishDigits(event.target.value).replace(/\D/g, "").slice(0, 8),
                            );
                            setClaimError("");
                            setClaimSuccess("");
                          }}
                        />
                      </div>
                      <div>
                        <Label htmlFor="claim-mobile">موبایل سفارش *</Label>
                        <Input
                          id="claim-mobile"
                          dir="ltr"
                          inputMode="tel"
                          maxLength={11}
                          placeholder="۰۹۱۲۳۴۵۶۷۸۹"
                          value={claimMobile}
                          onChange={(event) => {
                            setClaimMobile(
                              toEnglishDigits(event.target.value).replace(/\D/g, "").slice(0, 11),
                            );
                            setClaimError("");
                            setClaimSuccess("");
                          }}
                        />
                      </div>
                    </div>

                    {claimError ? (
                      <p className="text-sm text-red-600" role="alert">
                        {claimError}
                      </p>
                    ) : null}
                    {claimSuccess ? (
                      <p className="text-sm text-green-700" role="status">
                        {claimSuccess}
                      </p>
                    ) : null}

                    <Button type="submit" disabled={claiming}>
                      {claiming ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin ml-2" />
                          در حال اتصال...
                        </>
                      ) : (
                        "اتصال سفارش"
                      )}
                    </Button>
                  </form>

                  {user.claimed_orders.length > 0 ? (
                    <div className="space-y-2">
                      <p className="text-sm font-medium">سفارش‌های متصل‌شده:</p>
                      <div className="flex flex-wrap gap-2">
                        {user.claimed_orders.map((claimed) => (
                          <Badge
                            key={claimed.order_id}
                            variant="outline"
                            dir="ltr"
                            className="font-mono"
                          >
                            {claimed.tracking_code}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </div>
      </div>
      <Footer />

      <Dialog
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) {
            setEditingId(null);
            setFormError("");
            setFormFields({});
          }
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle>{editingId ? "ویرایش آدرس" : "افزودن آدرس"}</DialogTitle>
            <DialogDescription>
              این اطلاعات هنگام خرید به‌صورت خودکار پیشنهاد می‌شود.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveAddress} className="space-y-4">
            <div>
              <Label htmlFor="address-label">برچسب (اختیاری)</Label>
              <Input
                id="address-label"
                placeholder="خانه، محل کار، ..."
                maxLength={30}
                value={form.label}
                onChange={(event) => setField("label", event.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="address-name">نام گیرنده *</Label>
                <Input
                  id="address-name"
                  value={form.name}
                  onChange={(event) => setField("name", event.target.value)}
                  aria-invalid={Boolean(formFields.name)}
                />
                {formFields.name ? (
                  <p className="text-xs text-red-600 mt-1">{formFields.name}</p>
                ) : null}
              </div>

              <div>
                <Label htmlFor="address-mobile">شماره موبایل *</Label>
                <Input
                  id="address-mobile"
                  dir="ltr"
                  inputMode="tel"
                  maxLength={11}
                  placeholder="۰۹۱۲۳۴۵۶۷۸۹"
                  value={form.mobile}
                  onChange={(event) => setField("mobile", event.target.value)}
                  aria-invalid={Boolean(formFields.mobile)}
                />
                {formFields.mobile ? (
                  <p className="text-xs text-red-600 mt-1">{formFields.mobile}</p>
                ) : null}
              </div>

              <div>
                <Label htmlFor="address-province">استان *</Label>
                <Select
                  dir="rtl"
                  value={form.province || undefined}
                  onValueChange={(value) => setField("province", value)}
                >
                  <SelectTrigger id="address-province" aria-invalid={Boolean(formFields.province)}>
                    <SelectValue placeholder="انتخاب استان" />
                  </SelectTrigger>
                  <SelectContent>
                    {PROVINCES.map((province) => (
                      <SelectItem key={province} value={province}>
                        {province}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {formFields.province ? (
                  <p className="text-xs text-red-600 mt-1">{formFields.province}</p>
                ) : null}
              </div>

              <div>
                <Label htmlFor="address-city">شهر *</Label>
                <Input
                  id="address-city"
                  value={form.city}
                  onChange={(event) => setField("city", event.target.value)}
                  aria-invalid={Boolean(formFields.city)}
                />
                {formFields.city ? (
                  <p className="text-xs text-red-600 mt-1">{formFields.city}</p>
                ) : null}
              </div>
            </div>

            <div>
              <Label htmlFor="address-full">آدرس کامل *</Label>
              <Textarea
                id="address-full"
                rows={3}
                placeholder="خیابان، کوچه، پلاک، واحد"
                value={form.address}
                onChange={(event) => setField("address", event.target.value)}
                aria-invalid={Boolean(formFields.address)}
              />
              {formFields.address ? (
                <p className="text-xs text-red-600 mt-1">{formFields.address}</p>
              ) : null}
            </div>

            <div>
              <Label htmlFor="address-postal">کد پستی *</Label>
              <Input
                id="address-postal"
                dir="ltr"
                inputMode="numeric"
                maxLength={10}
                placeholder="۱۲۳۴۵۶۷۸۹۰"
                value={form.postal_code}
                onChange={(event) => setField("postal_code", event.target.value)}
                aria-invalid={Boolean(formFields.postal_code)}
              />
              {formFields.postal_code ? (
                <p className="text-xs text-red-600 mt-1">{formFields.postal_code}</p>
              ) : null}
            </div>

            {formError ? (
              <p className="text-sm text-red-600" role="alert">
                {formError}
              </p>
            ) : null}

            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setFormOpen(false)}
                disabled={saving}
              >
                انصراف
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin ml-2" />
                    در حال ذخیره...
                  </>
                ) : (
                  "ذخیرهٔ آدرس"
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent dir="rtl">
          <AlertDialogHeader>
            <AlertDialogTitle>حذف آدرس</AlertDialogTitle>
            <AlertDialogDescription>
              آدرس «{deleteTarget?.label || "بدون برچسب"}» حذف شود؟ این کار قابل بازگشت نیست.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel>انصراف</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleDeleteAddress()}
              className="bg-red-600 hover:bg-red-700"
            >
              حذف
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

export default Profile;
