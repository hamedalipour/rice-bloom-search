import shippingConfig from "@/data/shipping.json";

export type ShippingMethodId = "post" | "tipax";

export interface ShippingOption {
  id: ShippingMethodId;
  label: string;
  hint: string;
  /** پرداخت هزینه هنگام تحویل با مشتری */
  payOnDelivery: boolean;
  /** برای استان/شهر انتخاب‌شده قابل استفاده است */
  available: boolean;
}

const METHODS = shippingConfig.methods;

/** تبدیل ارقام فارسی/عربی به انگلیسی (برای وزن‌هایی مثل «۱ کیلو») */
function toEnglishDigits(input: string): string {
  return String(input || "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

/**
 * وزن یک قلم (رشتهٔ فارسی مثل «نیم کیلوگرم»، «1 کیلو گرم»، «۵ کیلوگرم»)
 * را به گرم تبدیل می‌کند. اگر نامشخص بود، ۱ کیلوگرم فرض می‌شود.
 * همین منطق در panel/server.cjs هم پیاده شده است؛ تغییر هرکدام را هم‌زمان اعمال کنید.
 */
export function weightToGrams(weight?: string | null): number {
  const raw = toEnglishDigits(String(weight || "").trim())
    .replace(/\u200c/g, " ")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک");
  if (!raw) return 1000;

  if (raw.includes("نیم")) return 500;

  const gramMatch = raw.match(/([\d.]+)\s*گرم/);
  if (gramMatch) {
    const grams = parseFloat(gramMatch[1]);
    if (grams > 0) return Math.round(grams);
  }

  const kgMatch = raw.match(/([\d.]+)\s*کیلو/);
  if (kgMatch) {
    const kg = parseFloat(kgMatch[1]);
    if (kg > 0) return Math.round(kg * 1000);
  }

  const bare = raw.match(/^([\d.]+)$/);
  if (bare) {
    const kg = parseFloat(bare[1]);
    if (kg > 0) return Math.round(kg * 1000);
  }

  return 1000;
}

/** وزن کل سفارش به گرم */
export function totalWeightGrams(
  items: Array<{ weight?: { value?: string } | null; quantity: number }>,
): number {
  return items.reduce(
    (sum, item) => sum + weightToGrams(item.weight?.value) * Math.max(1, item.quantity || 1),
    0,
  );
}

/** هزینهٔ ارسال هر دو روش پس‌کرایه است و به مبلغ سفارش اضافه نمی‌شود. */
export function shippingCostFor(_method: ShippingMethodId, _grams: number): number {
  return 0;
}

export function shippingLabel(method: ShippingMethodId): string {
  return METHODS[method]?.label || "پست پیشتاز";
}

export function isShippingMethodAvailable(
  _method: ShippingMethodId,
  _province?: string,
  _city?: string,
): boolean {
  return true;
}

export function isPayOnDelivery(method: ShippingMethodId): boolean {
  return METHODS[method]?.payer === "customer";
}

/** گزینه‌های قابل نمایش در فرم ارسال؛ هر دو روش پس‌کرایه‌اند. */
export function shippingOptions(
  _grams: number,
  _priceFmt: (n: number) => string,
  _location?: { province?: string; city?: string },
): ShippingOption[] {
  return (["post", "tipax"] as ShippingMethodId[]).map((id) => ({
    id,
    label: METHODS[id].label,
    hint: `پس‌کرایه — هزینهٔ ارسال هنگام تحویل به عهدهٔ مشتری است. زمان تحویل: ${METHODS[id].eta}.`,
    payOnDelivery: true,
    available: true,
  }));
}

export const DEFAULT_SHIPPING_METHOD = (shippingConfig.defaultMethod ||
  "post") as ShippingMethodId;
