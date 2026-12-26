import { API_BASE } from "@/lib/zarinpal";

export interface TorobPayEligibility {
  eligible: boolean;
  title: string;
  description: string;
}

/**
 * بررسی امکان استفاده از خرید قسطی ترب‌پی برای مبلغ مشخص (به تومان).
 * در هر خطا یا پاسخ نامعتبر، نتیجه به‌صورت fail-closed «غیرمجاز» برمی‌گردد.
 */
export async function checkTorobPayEligibility(
  amountToman: number,
): Promise<TorobPayEligibility> {
  try {
    const res = await fetch(
      `${API_BASE}/api/payment/torobpay/eligible?amount=${encodeURIComponent(Math.round(amountToman))}`,
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.ok) {
      return { eligible: false, title: "", description: "" };
    }
    return {
      eligible: json.eligible === true,
      title: json.title || "خرید قسطی با ترب‌پی",
      description: json.description || "",
    };
  } catch {
    return { eligible: false, title: "", description: "" };
  }
}
