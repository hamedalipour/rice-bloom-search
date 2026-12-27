/**
 * نشان ترب‌پی با رنگ‌های برند آن: شبدر سبز، «ترب» قرمز و «پی» سبز تیره.
 * برای اینکه مشتری در صفحه محصول، هیرو و مرحله پرداخت سریع متوجه
 * امکان خرید اقساطی شود.
 */
export function TorobPayMark({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true" role="img">
      <g fill="#22c55e">
        <circle cx="17" cy="17" r="11" />
        <circle cx="31" cy="17" r="11" />
        <circle cx="17" cy="31" r="11" />
        <circle cx="31" cy="31" r="11" />
      </g>
      <circle cx="24" cy="24" r="6.5" fill="#15803d" />
    </svg>
  );
}

export function TorobPayWordmark({ className = "text-lg" }: { className?: string }) {
  return (
    <span className={`font-extrabold leading-none ${className}`} aria-label="ترب‌پی">
      <span className="text-[#e11d2e]">ترب</span>
      <span className="text-[#15803d]">‌پی</span>
    </span>
  );
}

export default function TorobPayBadge({
  text = "خرید اقساطی در ۴ قسط، بدون چک و ضامن",
  className = "",
}: {
  text?: string;
  className?: string;
}) {
  return (
    <div
      className={`flex items-center gap-3 rounded-xl border-2 border-green-500/60 bg-green-50 px-4 py-3 ${className}`}
    >
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white shadow-sm">
        <TorobPayMark className="h-8 w-8" />
      </span>
      <span className="min-w-0">
        <TorobPayWordmark className="block text-lg" />
        <span className="block text-sm font-medium text-green-900">{text}</span>
      </span>
    </div>
  );
}
