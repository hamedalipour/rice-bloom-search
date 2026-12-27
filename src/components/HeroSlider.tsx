import { useCallback, useEffect, useRef, useState } from "react";
import useEmblaCarousel from "embla-carousel-react";
import { Link } from "react-router-dom";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import { TorobPayMark, TorobPayWordmark } from "@/components/TorobPayBadge";
import { Button } from "@/components/ui/button";

interface HeroSlide {
  image: string;
  alt: string;
  title: string;
  text: React.ReactNode;
  ctaLabel: string;
  ctaTo: string;
  badge?: string;
}

const SLIDES: HeroSlide[] = [
  {
    image: "/hero-rice-field.jpg",
    alt: "شالیزار سرسبز برنج ایرانی در شمال کشور - عطر شالیزار",
    title: "خرید برنج ایرانی و چای لاهیجان اصل، مستقیم از شالیزار",
    text: (
      <>
        برنج هاشمی معطر، چای سیاه لاهیجان، چای بهاره و{" "}
        <Link
          to="/blog/chai-chob-chist-tafavot-ba-chai-siah/"
          className="font-semibold text-primary underline decoration-primary/30 underline-offset-4 hover:decoration-primary"
        >
          چای چوب (ساقه‌دار)
        </Link>{" "}
        را بدون واسطه از شالیزارها و باغ‌های گیلان تأمین می‌کنیم؛ قیمت روز،
        بسته‌بندی مطمئن و ارسال سریع به سراسر ایران.
      </>
    ),
    ctaLabel: "مشاهده محصولات",
    ctaTo: "/shop/",
  },
  {
    image: "/assets/chai-siah.jpg",
    alt: "چای اصل لاهیجان عطر شالیزار",
    title: "چای اصل لاهیجان؛ سیاه، بهاره و چوب",
    text: "چای برگ کامل شمال با عطر طبیعی و دم‌کرده‌ای شفاف و عسلی؛ مستقیم از باغ‌های لاهیجان، بدون رنگ و اسانس.",
    ctaLabel: "خرید چای",
    ctaTo: "/category/chai/",
  },
  {
    image: "/assets/products/gallery/berenj-hashemi-moattar.webp",
    alt: "خرید اقساطی برنج هاشمی با ترب‌پی در عطر شالیزار",
    badge: "خرید اقساطی با ترب‌پی",
    title: "الان بخر، در ۴ قسط پرداخت کن",
    text: "با ترب‌پی می‌توانید برنج، چای و خشکبار را اقساطی بخرید؛ بدون چک و ضامن، فقط با یک‌چهارم مبلغ در زمان خرید.",
    ctaLabel: "شروع خرید",
    ctaTo: "/shop/",
  },
  {
    image: "/assets/products/gallery/gerdoo-toyserkan.jpg",
    alt: "بادام آستانه و گردوی تویسرکان عطر شالیزار",
    title: "بادام آستانه و گردوی تویسرکان",
    text: "خشکبار تازه و یکدست، مستقیم از باغ؛ مغز پر، طعم واقعی و بسته‌بندی مطمئن برای خانه و مهمانی.",
    ctaLabel: "خرید خشکبار",
    ctaTo: "/category/gerdoo/",
  },
];

const AUTOPLAY_MS = 5000;

export default function HeroSlider() {
  const [emblaRef, emblaApi] = useEmblaCarousel({
    loop: true,
    direction: "rtl",
  });
  const [selected, setSelected] = useState(0);
  const pausedRef = useRef(false);

  const onSelect = useCallback(() => {
    if (emblaApi) setSelected(emblaApi.selectedScrollSnap());
  }, [emblaApi]);

  useEffect(() => {
    if (!emblaApi) return;
    onSelect();
    emblaApi.on("select", onSelect);
    emblaApi.on("reInit", onSelect);
    return () => {
      emblaApi.off("select", onSelect);
      emblaApi.off("reInit", onSelect);
    };
  }, [emblaApi, onSelect]);

  useEffect(() => {
    if (!emblaApi) return;
    const timer = window.setInterval(() => {
      if (!pausedRef.current && !document.hidden) emblaApi.scrollNext();
    }, AUTOPLAY_MS);
    return () => window.clearInterval(timer);
  }, [emblaApi]);

  const pause = () => {
    pausedRef.current = true;
  };
  const resume = () => {
    pausedRef.current = false;
  };

  return (
    <section
      className="relative overflow-hidden"
      aria-roledescription="اسلایدر"
      aria-label="معرفی عطر شالیزار"
      onMouseEnter={pause}
      onMouseLeave={resume}
      onTouchStart={pause}
      onTouchEnd={resume}
      onFocus={pause}
      onBlur={resume}
    >
      <div className="overflow-hidden" ref={emblaRef}>
        <div className="flex">
          {SLIDES.map((slide, i) => (
            <div
              key={slide.title}
              className="relative flex h-[560px] min-w-0 flex-[0_0_100%] items-end sm:h-[600px] sm:items-center"
              aria-roledescription="اسلاید"
              aria-label={`${i + 1} از ${SLIDES.length}`}
            >
              <div className="absolute inset-0">
                <img
                  src={slide.image}
                  alt={slide.alt}
                  loading={i === 0 ? "eager" : "lazy"}
                  fetchPriority={i === 0 ? "high" : undefined}
                  className="h-full w-full object-cover object-center"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-background via-background/85 to-background/10 sm:bg-gradient-to-l sm:from-background/90 sm:via-background/55 sm:to-background/50" />
              </div>

              <div className="container relative z-10 mx-auto px-4 pb-16 sm:pb-0">
                <div className="max-w-2xl">
                  {slide.badge && (
                    <span className="mb-4 inline-flex items-center gap-2.5 rounded-full border-2 border-green-500/60 bg-white/95 py-1.5 pl-4 pr-2 text-sm font-bold text-green-900 shadow">
                      <TorobPayMark className="h-7 w-7" />
                      <TorobPayWordmark className="text-base" />
                      {slide.badge}
                    </span>
                  )}
                  {i === 0 ? (
                    <h1 className="mb-4 text-3xl font-bold leading-snug text-foreground drop-shadow-sm md:text-4xl">
                      {slide.title}
                    </h1>
                  ) : (
                    <h2 className="mb-4 text-3xl font-bold leading-snug text-foreground drop-shadow-sm md:text-4xl">
                      {slide.title}
                    </h2>
                  )}
                  <p className="mb-6 max-w-xl text-base leading-8 text-foreground/80 md:text-lg">
                    {slide.text}
                  </p>
                  <div className="flex flex-wrap gap-3 sm:gap-4">
                    <Button asChild variant="hero" size="lg">
                      <Link to={slide.ctaTo}>
                        {slide.ctaLabel}
                        <ArrowRight className="mr-2 h-5 w-5" />
                      </Link>
                    </Button>
                    {i === 0 && (
                      <Button asChild variant="outline" size="lg">
                        <Link to="/about/">درباره ما</Link>
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* دکمه‌های قبلی/بعدی */}
      <button
        type="button"
        aria-label="اسلاید قبلی"
        onClick={() => emblaApi?.scrollPrev()}
        className="absolute right-3 top-1/2 z-20 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-background/80 text-foreground shadow backdrop-blur transition hover:bg-background sm:flex"
      >
        <ChevronRight className="h-6 w-6" />
      </button>
      <button
        type="button"
        aria-label="اسلاید بعدی"
        onClick={() => emblaApi?.scrollNext()}
        className="absolute left-3 top-1/2 z-20 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-background/80 text-foreground shadow backdrop-blur transition hover:bg-background sm:flex"
      >
        <ChevronLeft className="h-6 w-6" />
      </button>

      {/* نقطه‌ها */}
      <div className="absolute bottom-5 left-1/2 z-20 flex -translate-x-1/2 gap-2">
        {SLIDES.map((slide, i) => (
          <button
            key={slide.title}
            type="button"
            aria-label={`رفتن به اسلاید ${i + 1}`}
            aria-current={selected === i}
            onClick={() => emblaApi?.scrollTo(i)}
            className={`h-2.5 rounded-full transition-all ${
              selected === i
                ? "w-8 bg-primary"
                : "w-2.5 bg-foreground/30 hover:bg-foreground/50"
            }`}
          />
        ))}
      </div>
    </section>
  );
}
