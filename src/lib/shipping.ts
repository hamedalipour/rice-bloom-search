import shippingConfig from "@/data/shipping.json";

export type ShippingMethodId = "post" | "tipax" | "peyk";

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

/** هزینهٔ پست پیشتاز بر اساس وزن (پله‌ای) */
export function postShippingCost(grams: number): number {
  const cfg = METHODS.post;
  const total = Math.max(0, Math.ceil(Number(grams) || 0));
  if (total <= cfg.baseGrams) return cfg.baseCost;
  const extraSteps = Math.ceil((total - cfg.baseGrams) / cfg.stepGrams);
  return cfg.baseCost + extraSteps * cfg.stepCost;
}

export function shippingCostFor(method: ShippingMethodId, grams: number): number {
  if (method !== "post") return 0;
  return postShippingCost(grams);
}

export function shippingLabel(method: ShippingMethodId): string {
  return METHODS[method]?.label || "پست پیشتاز";
}

/** حذف فاصله‌ها و نیم‌فاصله برای مقایسهٔ نام شهر */
function normalizeCityName(input: string): string {
  return String(input || "")
    .replace(/[\s\u200c\u200f\u200e]/g, "")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک");
}

/**
 * پیک موتوری فقط برای استان تهران و شهر لاهیجان فعال است
 * (قابل تنظیم در src/data/shipping.json).
 */
export function isShippingMethodAvailable(
  method: ShippingMethodId,
  province?: string,
  city?: string,
): boolean {
  if (method !== "peyk") return true;
  const cfg = METHODS.peyk as {
    availableProvinces?: string[];
    availableCities?: string[];
  };
  const provinceName = String(province || "").trim();
  const cityName = normalizeCityName(String(city || ""));
  const provinceOk = (cfg.availableProvinces || []).some(
    (p) => normalizeCityName(p) === normalizeCityName(provinceName),
  );
  const cityOk = (cfg.availableCities || []).some((c) => normalizeCityName(c) === cityName);
  return provinceOk || cityOk;
}

export function isPayOnDelivery(method: ShippingMethodId): boolean {
  return METHODS[method]?.payer === "customer";
}

/** گزینه‌های قابل نمایش در فرم؛ متن راهنما با وزن واقعی سبد ساخته می‌شود. */
export function shippingOptions(
  grams: number,
  priceFmt: (n: number) => string,
  location?: { province?: string; city?: string },
): ShippingOption[] {
  const postCost = postShippingCost(grams);
  const peykAvailable = isShippingMethodAvailable(
    "peyk",
    location?.province,
    location?.city,
  );
  const hasLocation = Boolean(
    String(location?.province || "").trim() || String(location?.city || "").trim(),
  );
  return [
    {
      id: "post",
      label: METHODS.post.label,
      hint: `هزینهٔ ارسال ${priceFmt(postCost)} تومان (بر اساس وزن) به مبلغ سفارش اضافه می‌شود.`,
      payOnDelivery: false,
      available: true,
    },
    {
      id: "tipax",
      label: METHODS.tipax.label,
      hint: "هزینهٔ ارسال هنگام تحویل، به عهدهٔ مشتری است.",
      payOnDelivery: true,
      available: true,
    },
    {
      id: "peyk",
      label: METHODS.peyk.label,
      hint: peykAvailable
        ? "فقط تهران و لاهیجان — هزینهٔ ارسال هنگام تحویل، به عهدهٔ مشتری است."
        : hasLocation
          ? "برای این استان/شهر فعال نیست (فقط تهران و لاهیجان)."
          : "فقط تهران و لاهیجان — ابتدا استان و شهر را انتخاب کنید.",
      payOnDelivery: true,
      available: peykAvailable,
    },
  ];
}

export const DEFAULT_SHIPPING_METHOD = (shippingConfig.defaultMethod ||
  "post") as ShippingMethodId;
