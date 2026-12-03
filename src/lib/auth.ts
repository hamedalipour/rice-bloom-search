import { API_BASE } from "@/lib/zarinpal";
import type { TrackedOrder } from "@/lib/orders";

export interface Address {
  id: string;
  label: string;
  name: string;
  mobile: string;
  province: string;
  city: string;
  address: string;
  postal_code: string;
  created_at: string | null;
}

export interface ClaimedOrder {
  tracking_code: string;
  order_id: string;
  claimed_at: string;
}

export interface AuthUser {
  id: string;
  email: string;
  email_masked: string;
  name: string;
  default_address_id: string | null;
  addresses: Address[];
  claimed_orders: ClaimedOrder[];
  orders_count?: number;
}

export type AddressInput = Omit<Address, "id" | "created_at">;
export type ProfileOrder = TrackedOrder & { id: string };

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; message: string; fields?: Record<string, string> };

// وقتی نشست منقضی می‌شود، AuthContext با این قلاب کاربر را null می‌کند تا
// صفحات محافظت‌شده به /login هدایت شوند (به‌جای نمایش خطای خشک).
let unauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) {
  unauthorizedHandler = fn;
}

async function api<T>(path: string, options: RequestInit = {}): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      ...options,
      credentials: "include",
      headers: {
        Accept: "application/json",
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {}),
      },
    });
    const json = await res.json().catch(() => ({}));
    if (res.status === 401 && path.startsWith("/api/me/") && unauthorizedHandler) {
      unauthorizedHandler();
    }
    if (!res.ok || json.ok === false) {
      return {
        ok: false,
        status: res.status,
        message: json.error || "خطای ارتباط با سرور",
        fields: json.fields,
      };
    }
    return { ok: true, data: json as T };
  } catch {
    return { ok: false, status: 0, message: "اتصال به سرور برقرار نشد." };
  }
}

const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const getAuthStatus = () =>
  api<{ enabled: boolean; provider: string | null; mailConfigured: boolean }>("/api/auth/status");

export const requestOtp = (email: string) =>
  api<{ expires_in: number; resend_in: number }>("/api/auth/request-otp", json({ email }));

export const verifyOtp = (email: string, code: string) =>
  api<{ user: AuthUser }>("/api/auth/verify-otp", json({ email, code }));

export const logout = () => api<{ ok: true }>("/api/auth/logout", json({}));

export const getMe = () => api<{ user: AuthUser; orders_count: number }>("/api/auth/me");

export const getMyOrders = () => api<{ orders: ProfileOrder[] }>("/api/me/orders");

export const claimOrder = (trackingCode: string, mobile: string) =>
  api<{ already: boolean; order: ProfileOrder }>(
    "/api/me/orders/claim",
    json({ tracking_code: trackingCode, mobile }),
  );

export const listAddresses = () =>
  api<{ addresses: Address[]; default_address_id: string | null }>("/api/me/addresses");

export const createAddress = (input: AddressInput) =>
  api<{ addresses: Address[]; default_address_id: string | null }>("/api/me/addresses", json(input));

export const updateAddress = (id: string, input: AddressInput) =>
  api<{ addresses: Address[]; default_address_id: string | null }>(
    `/api/me/addresses/${encodeURIComponent(id)}`,
    { method: "PUT", body: JSON.stringify(input) },
  );

export const deleteAddress = (id: string) =>
  api<{ addresses: Address[]; default_address_id: string | null }>(
    `/api/me/addresses/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );

export const setDefaultAddress = (id: string) =>
  api<{ addresses: Address[]; default_address_id: string }>(
    `/api/me/addresses/${encodeURIComponent(id)}/default`,
    json({}),
  );

export function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/profile/";
  if (raw.includes("://") || raw.includes("\\")) return "/profile/";
  if (raw === "/login" || raw.startsWith("/login/") || raw.startsWith("/login?")) {
    return "/profile/";
  }
  return raw;
}

/** تبدیل آدرس ذخیره‌شده به شکل فرم چک‌اوت. */
export function addressToCheckoutInfo(address: Address, email = "") {
  return {
    name: address.name,
    phone: address.mobile,
    province: address.province,
    city: address.city,
    address: address.address,
    postalCode: address.postal_code,
    email,
    notes: "",
  };
}
