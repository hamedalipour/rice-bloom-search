import { API_BASE } from "@/lib/zarinpal";

/** کد پیگیری آخرین سفارش برای پیش‌پر کردن فرم پیگیری */
export const LAST_ORDER_CODE_KEY = "rice-bloom-last-order-code";

export interface TrackedOrderItem {
  name: string;
  weight?: string | null;
  quantity: number;
  unit_price: number;
}

export interface TrackedOrder {
  tracking_code: string | null;
  status: string;
  status_key: "pending" | "processing" | "shipped" | "delivered" | "canceled" | "failed";
  status_label: string;
  step: number;
  amount: number;
  items_total: number;
  shipping: {
    method: string;
    label: string;
    cost: number;
    payer: "order" | "customer";
  } | null;
  items: TrackedOrderItem[];
  customer: {
    name: string;
    province: string;
    city: string;
    mobile: string;
  };
  created_at: string | null;
  paid_at: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
  ref_id: string | null;
}

export interface TrackOrderResult {
  ok: boolean;
  order?: TrackedOrder;
  message?: string;
}

/**
 * پیگیری سفارش با «کد ۸ رقمی + موبایل» یا با authority (بلافاصله بعد از پرداخت).
 * دادهٔ مشتری در سرور محدود و ماسک می‌شود؛ آدرس و ایمیل برنمی‌گردد.
 */
export async function trackOrder(params: {
  code?: string;
  mobile?: string;
  authority?: string;
}): Promise<TrackOrderResult> {
  const query = new URLSearchParams();
  if (params.authority) query.set("authority", params.authority);
  if (params.code) query.set("code", params.code);
  if (params.mobile) query.set("mobile", params.mobile);

  try {
    const res = await fetch(`${API_BASE}/api/orders/track?${query.toString()}`, {
      headers: { Accept: "application/json" },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.ok) {
      return {
        ok: false,
        message:
          json.error ||
          "سفارش پیدا نشد. کد پیگیری و شماره موبایل را بررسی کنید.",
      };
    }
    return { ok: true, order: json.order as TrackedOrder };
  } catch {
    return {
      ok: false,
      message: "اتصال به سرور برقرار نشد. لطفاً چند لحظه بعد دوباره تلاش کنید.",
    };
  }
}
