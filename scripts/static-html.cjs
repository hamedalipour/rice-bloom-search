/**
 * تولید محتوای استاتیک داخل <div id="root"> برای هر مسیر.
 *
 * چرا؟ سایت یک SPA است و خزشگرها (گوگل، بینگ، GPTBot و…) پیش از اجرای
 * جاوااسکریپت فقط یک اسکلتون خالی می‌دیدند: بدون h1، بدون متن و بدون لینک.
 * React با createRoot محتوای #root را در اولین رندر پاک می‌کند، پس این
 * بلوک فقط «نسخهٔ قابل‌خزش و قابل‌نمایش پیش از hydration» است و هیچ
 * تداخلی با اپ اصلی ندارد.
 */

const SITE = 'عطر شالیزار';
const PHONE = '۰۹۹۳۴۵۱۱۳۲۱';
const PHONE_HREF = '+989934511321';
const ADDRESS = 'لاهیجان، میدان چهارپادشاه، خیابان کاشف غربی، نبش کاشف غربی پنج، فروشگاه مهدوی';

const esc = (value) =>
  String(value ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const faNum = (n) => {
  const num = Number(n);
  return Number.isFinite(num) ? num.toLocaleString('fa-IR') : '';
};

const toman = (n) => `${faNum(n)} تومان`;

/** کمترین قیمت بین وزن‌ها؛ همان «از … تومان» روی کارت محصول. */
const startingPrice = (product) => {
  const prices = (Array.isArray(product.weights) ? product.weights : [])
    .map((w) => Number(w && w.price))
    .filter((n) => n > 0);
  return prices.length ? Math.min(...prices) : Number(product.price) || 0;
};

/* ------------------------------- markdown ------------------------------- */

const inline = (text) =>
  esc(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, href) => {
      let safe = /^(https?:|\/)/i.test(href) ? href : '#';
      // لینک داخلی بدون اسلش، یک 301 اضافه می‌سازد؛ همان آدرس نهایی را می‌گذاریم.
      if (safe.startsWith('/') && !/\/($|[?#])/.test(safe) && !/\.[a-z0-9]{2,4}$/i.test(safe)) {
        safe = `${safe}/`;
      }
      return `<a href="${safe}">${label}</a>`;
    });

/**
 * مبدل سادهٔ مارک‌داون به HTML؛ همین زیرمجموعه در محتوا استفاده شده است
 * (تیتر، پاراگراف، لیست، بولد و لینک). تیتر اول که همان عنوان مقاله است
 * حذف می‌شود تا با h1 صفحه تکرار نشود.
 */
function markdownToHtml(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const out = [];
  let paragraph = [];
  let list = null;
  let sawTitle = false;

  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${inline(paragraph.join(' '))}</p>`);
      paragraph = [];
    }
  };
  const closeList = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };
  const openList = (type) => {
    closeList();
    out.push(`<${type} class="prs-list">`);
    list = type;
  };

  for (const raw of lines) {
    const line = raw.trim();

    if (!line) {
      flushParagraph();
      closeList();
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      closeList();
      if (!sawTitle && heading[1].length === 1) {
        sawTitle = true; // عنوان صفحه، تکراری با h1
        continue;
      }
      const level = Math.min(4, Math.max(2, heading[1].length));
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }

    if (/^[-*+]\s+/.test(line)) {
      if (list !== 'ul') openList('ul');
      out.push(`<li>${inline(line.replace(/^[-*+]\s+/, ''))}</li>`);
      continue;
    }

    if (/^\d+[.)]\s+/.test(line)) {
      if (list !== 'ol') openList('ol');
      out.push(`<li>${inline(line.replace(/^\d+[.)]\s+/, ''))}</li>`);
      continue;
    }

    closeList();
    paragraph.push(line);
  }

  flushParagraph();
  closeList();
  return out.join('\n');
}

/* --------------------------------- layout -------------------------------- */

const NAV = [
  { href: '/', label: 'خانه' },
  { href: '/shop/', label: 'فروشگاه' },
  { href: '/category/berenj/', label: 'برنج' },
  { href: '/category/chai/', label: 'چای' },
  { href: '/category/badam/', label: 'بادام' },
  { href: '/category/gerdoo/', label: 'گردو' },
  { href: '/blog/', label: 'وبلاگ' },
  { href: '/about/', label: 'درباره ما' },
  { href: '/contact/', label: 'تماس' },
];

function layout({ title, body }) {
  return `<div class="prs">
  <header class="prs-top">
    <a class="prs-brand" href="/">${SITE}</a>
    <nav class="prs-nav" aria-label="منوی اصلی">
      ${NAV.map((n) => `<a href="${n.href}">${n.label}</a>`).join('\n      ')}
    </nav>
    <a class="prs-phone" href="tel:${PHONE_HREF}">${PHONE}</a>
  </header>
  <main class="prs-wrap">
    <h1>${esc(title)}</h1>
    ${body}
  </main>
  <footer class="prs-foot">
    <p>${SITE} — فروشگاه برنج ایرانی و چای لاهیجان، ${esc(ADDRESS)}</p>
    <p>تلفن سفارش: <a href="tel:${PHONE_HREF}">${PHONE}</a> — ارسال به سراسر ایران</p>
    <p><a href="/shop/">فروشگاه</a> · <a href="/blog/">مقالات</a> · <a href="/about/">درباره ما</a> · <a href="/contact/">تماس با ما</a></p>
  </footer>
</div>`;
}

function crumbs(items) {
  return `<nav class="prs-crumbs" aria-label="مسیر صفحه">${items
    .map((item, index) =>
      index === items.length - 1
        ? `<span>${esc(item.name)}</span>`
        : `<a href="${item.href}">${esc(item.name)}</a>`,
    )
    .join(' › ')}</nav>`;
}

function productCard(product) {
  const href = `/product/${product.slug}/`;
  return `<article class="prs-card">
      <a href="${href}"><img src="${esc(product.image)}" alt="${esc(product.name)}" width="300" height="220" loading="lazy" /></a>
      <h3><a href="${href}">${esc(product.name)}</a></h3>
      <p class="prs-price">از ${toman(startingPrice(product))}</p>
      <p class="prs-muted">${esc(product.description || '')}</p>
    </article>`;
}

function postCard(post) {
  const href = `/blog/${post.slug}/`;
  return `<article class="prs-card">
      <a href="${href}"><img src="${esc(post.featured_image_url)}" alt="${esc(post.title)}" width="300" height="220" loading="lazy" /></a>
      <h3><a href="${href}">${esc(post.title)}</a></h3>
      <p class="prs-muted">${esc(post.excerpt || '')}</p>
    </article>`;
}

const unknownImage = ' onerror="this.style.display=\'none\'"';

/* ---------------------------------- pages -------------------------------- */

function home({ products, posts }) {
  const body = `
    <p>برنج هاشمی معطر گیلان، چای سیاه لاهیجان، چای بهاره، چای چوب شمال، بادام آستانه و گردوی تویسرکان را بدون واسطه از شالیزارها و باغ‌های شمال تهیه می‌کنیم؛ با قیمت روز و ارسال به سراسر ایران.</p>
    <h2>محصولات فروشگاه</h2>
    <div class="prs-grid">
      ${products.map(productCard).join('\n      ')}
    </div>
    <h2>دسته‌بندی‌ها</h2>
    <ul class="prs-list">
      <li><a href="/category/berenj/">برنج ایرانی</a> — طارم، هاشمی، فجر و شیرودی</li>
      <li><a href="/category/chai/">چای ایرانی</a> — چای سیاه لاهیجان، چای بهاره و چای چوب</li>
      <li><a href="/category/badam/">بادام آستانه</a> — اعلا و درجه یک</li>
      <li><a href="/category/gerdoo/">گردو</a> — گردوی تویسرکان با پوست و مغز گردو</li>
      <li><a href="/shop/">همهٔ محصولات فروشگاه</a></li>
    </ul>
    <h2>مقالات آموزشی</h2>
    <ul class="prs-list">
      ${posts.slice(0, 6).map((p) => `<li><a href="/blog/${p.slug}/">${esc(p.title)}</a></li>`).join('\n      ')}
    </ul>
    <h2>تماس و آدرس</h2>
    <p>${esc(ADDRESS)}<br />تلفن: <a href="tel:${PHONE_HREF}">${PHONE}</a> — پاسخگویی ۹ تا ۱۴ و ۱۷ تا ۲۲</p>`;
  return layout({ title: 'خرید برنج ایرانی و چای لاهیجان اصل، مستقیم از شالیزار', body });
}

function shop({ products }) {
  const body = `
    ${crumbs([{ name: 'خانه', href: '/' }, { name: 'فروشگاه' }])}
    <p>فهرست کامل محصولات ${SITE}: برنج ایرانی، چای سیاه و سبز لاهیجان، بادام آستانه و گردوی تویسرکان. برای دیدن توضیحات، وزن‌ها و قیمت هر کالا روی آن بزنید.</p>
    <div class="prs-grid">
      ${products.map(productCard).join('\n      ')}
    </div>
    <h2>دسته‌بندی‌ها</h2>
    <ul class="prs-list">
      <li><a href="/category/berenj/">برنج ایرانی</a></li>
      <li><a href="/category/chai/">چای ایرانی</a></li>
      <li><a href="/category/badam/">بادام آستانه</a></li>
      <li><a href="/category/gerdoo/">گردو</a></li>
    </ul>`;
  return layout({ title: 'فروشگاه برنج و چای ایرانی', body });
}

function category({ name, intro, products }) {
  const body = `
    ${crumbs([{ name: 'خانه', href: '/' }, { name: 'فروشگاه', href: '/shop/' }, { name }])}
    <p>${esc(intro)}</p>
    <div class="prs-grid">
      ${products.map(productCard).join('\n      ')}
    </div>
    <h2>راهنمای خرید</h2>
    <ul class="prs-list">
      <li><a href="/blog/">مقالات آموزشی دربارهٔ برنج و چای ایرانی</a></li>
      <li><a href="/shop/">همهٔ محصولات فروشگاه</a></li>
    </ul>`;
  return layout({ title: `خرید ${name} اصل با قیمت روز`, body });
}

function product({ item, category: cat, related, posts }) {
  const weights = Array.isArray(item.weights) ? item.weights : [];
  const priceRows = weights.length
    ? `<table class="prs-table"><thead><tr><th>وزن</th><th>قیمت</th></tr></thead><tbody>${weights
        .map((w) => `<tr><td>${esc(w.value)}</td><td>${toman(w.price)}</td></tr>`)
        .join('')}</tbody></table>`
    : `<p class="prs-price">${toman(item.price)}</p>`;

  const body = `
    ${crumbs([
      { name: 'خانه', href: '/' },
      { name: 'فروشگاه', href: '/shop/' },
      ...(cat ? [{ name: cat.name, href: `/category/${cat.slug}/` }] : []),
      { name: item.name },
    ])}
    <div class="prs-hero">
      <div>
        <img src="${esc(item.image)}" alt="${esc(item.name)}" width="480" height="480"${unknownImage} />
      </div>
      <div>
        <p>${esc(item.description || '')}</p>
        <p class="prs-muted">منطقهٔ تأمین: ${esc(item.origin || 'شمال ایران')} — وضعیت: ${item.inStock ? 'موجود' : 'ناموجود'}</p>
        ${priceRows}
        <p><a class="prs-cta" href="/shop/">مشاهده در فروشگاه</a></p>
      </div>
    </div>
    ${item.longDescription ? `<h2>دربارهٔ ${esc(item.name)}</h2><p>${esc(item.longDescription)}</p>` : ''}
    ${
      Array.isArray(item.features) && item.features.length
        ? `<h2>ویژگی‌ها</h2><ul class="prs-list">${item.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`
        : ''
    }
    ${
      posts.length
        ? `<h2>مقالات مرتبط</h2><ul class="prs-list">${posts
            .map((p) => `<li><a href="/blog/${p.slug}/">${esc(p.title)}</a></li>`)
            .join('')}</ul>`
        : ''
    }
    ${
      related.length
        ? `<h2>محصولات مشابه</h2><div class="prs-grid">${related.map(productCard).join('\n      ')}</div>`
        : ''
    }`;
  return layout({ title: item.name, body });
}

function blogIndex({ posts }) {
  const body = `
    ${crumbs([{ name: 'خانه', href: '/' }, { name: 'وبلاگ' }])}
    <p>آموزش پخت برنج ایرانی، روش دم کردن چای، شناخت چای چوب و چای بهاره و پاییزه، نگهداری برنج و مغز گردو، راهنمای خرید بادام آستانه و گردوی تویسرکان و نکات خرید خشکبار برای مهمانی و شب یلدا.</p>
    <div class="prs-grid">
      ${posts.map(postCard).join('\n      ')}
    </div>`;
  return layout({ title: 'وبلاگ برنج، چای، بادام و گردو', body });
}

function blogPost({ post, faqs = [], relatedPosts, relatedProducts }) {
  const body = `
    ${crumbs([
      { name: 'خانه', href: '/' },
      { name: 'وبلاگ', href: '/blog/' },
      { name: post.title },
    ])}
    <p class="prs-muted">
      ${post.published_at ? `انتشار: ${new Date(post.published_at).toLocaleDateString('fa-IR')}` : ''}
      ${post.updated_at ? ` — آخرین به‌روزرسانی: ${new Date(post.updated_at).toLocaleDateString('fa-IR')}` : ''}
    </p>
    ${
      post.featured_image_url
        ? `<img src="${esc(post.featured_image_url)}" alt="${esc(post.title)}" width="720" height="405" />`
        : ''
    }
    <div class="prs-article">
      ${markdownToHtml(post.content)}
    </div>
    ${
      Array.isArray(faqs) && faqs.length
        ? `<h2>سؤالات متداول</h2>${faqs
            .map((f) => `<h3>${esc(f.question)}</h3><p>${esc(f.answer)}</p>`)
            .join('\n')}`
        : ''
    }
    ${
      relatedProducts.length
        ? `<h2>خرید ${esc(relatedProducts[0].name)}</h2>
          <p>قیمت روز و بسته‌بندی‌های مختلف:</p>
          <div class="prs-grid">${relatedProducts.map(productCard).join('\n      ')}</div>`
        : `<p><a class="prs-cta" href="/shop/">مشاهدهٔ محصولات فروشگاه</a></p>`
    }
    ${
      relatedPosts.length
        ? `<h2>مقالات مرتبط</h2><ul class="prs-list">${relatedPosts
            .map((p) => `<li><a href="/blog/${p.slug}/">${esc(p.title)}</a></li>`)
            .join('')}</ul>`
        : ''
    }`;
  return layout({ title: post.title, body });
}

function about() {
  const body = `
    ${crumbs([{ name: 'خانه', href: '/' }, { name: 'درباره ما' }])}
    <p>${SITE} فروشگاه اینترنتی برنج ایرانی و چای لاهیجان است که در لاهیجان، گیلان فعالیت می‌کند. برنج طارم و هاشمی را از شالیزارهای گیلان و چای سیاه، چای بهاره و چای چوب را از باغ‌های چای لاهیجان و اطراف آن تهیه می‌کنیم.</p>
    <p>هدف ما حذف واسطه‌ها و رساندن محصول تازه با قیمت منصفانه به خانه‌های سراسر ایران است؛ سفارش‌ها با بسته‌بندی مطمئن و ارسال سریع انجام می‌شود.</p>
    <h2>راه‌های تماس</h2>
    <p>تلفن: <a href="tel:${PHONE_HREF}">${PHONE}</a><br />آدرس: ${esc(ADDRESS)}</p>`;
  return layout({ title: 'دربارهٔ عطر شالیزار', body });
}

function contact() {
  const body = `
    ${crumbs([{ name: 'خانه', href: '/' }, { name: 'تماس با ما' }])}
    <p>برای سفارش تلفنی، پیگیری سفارش یا پرسش دربارهٔ محصولات با ما تماس بگیرید. پاسخگویی: شنبه تا پنجشنبه، ۹ تا ۱۴ و ۱۷ تا ۲۲.</p>
    <p>تلفن: <a href="tel:${PHONE_HREF}">${PHONE}</a></p>
    <p>آدرس: ${esc(ADDRESS)}</p>
    <p>برای ثبت سفارش آنلاین به <a href="/shop/">فروشگاه</a> بروید.</p>`;
  return layout({ title: 'تماس با عطر شالیزار', body });
}

/* ------------------------------ پیش‌نیازها ------------------------------- */

/** CSS حداقلی تا نسخهٔ استاتیک پیش از hydration زشت نباشد. */
const CSS = `
#root .prs{--prs-green:#15803d;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;color:#1f2937;background:#fff;line-height:1.9;font-size:15px;direction:rtl;text-align:right}
#root .prs *{box-sizing:border-box}
#root .prs a{color:var(--prs-green);text-decoration:none}
#root .prs a:hover{text-decoration:underline}
#root .prs img{max-width:100%;height:auto;border-radius:12px;display:block}
#root .prs-top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px 18px;background:#f0fdf4;border-bottom:1px solid #dcfce7}
#root .prs-brand{font-weight:800;font-size:19px}
#root .prs-nav{display:flex;flex-wrap:wrap;gap:14px;font-size:14px}
#root .prs-phone{font-weight:700;font-size:14px;direction:ltr}
#root .prs-wrap{max-width:1120px;margin:0 auto;padding:18px 18px 40px}
#root .prs h1{font-size:clamp(20px,3vw,26px);line-height:1.6;margin:6px 0 14px}
#root .prs h2{font-size:19px;margin:28px 0 10px}
#root .prs h3{font-size:16px;margin:12px 0 6px}
#root .prs-crumbs{font-size:13px;color:#6b7280;margin-bottom:6px}
#root .prs-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:16px;margin:14px 0}
#root .prs-card{border:1px solid #e5e7eb;border-radius:14px;padding:10px;background:#fff}
#root .prs-card img{width:100%;height:150px;object-fit:cover;border-radius:10px}
#root .prs-card h3{margin:8px 0 4px}
#root .prs-price{color:#b45309;font-weight:700;margin:4px 0}
#root .prs-muted{color:#6b7280;font-size:13px}
#root .prs-list{padding-inline-start:20px;margin:10px 0}
#root .prs-list li{margin:4px 0}
#root .prs-hero{display:grid;gap:18px;margin-top:10px}
@media(min-width:760px){#root .prs-hero{grid-template-columns:320px 1fr;align-items:start}}
#root .prs-table{width:100%;border-collapse:collapse;margin:10px 0;font-size:14px}
#root .prs-table th,#root .prs-table td{border:1px solid #e5e7eb;padding:8px 10px;text-align:right}
#root .prs-table th{background:#f0fdf4}
#root .prs-cta{display:inline-block;background:#21c45d;color:#fff !important;padding:9px 18px;border-radius:10px;font-weight:700;margin-top:8px}
#root .prs-article{max-width:820px}
#root .prs-foot{border-top:1px solid #e5e7eb;background:#f9fafb;padding:16px 18px;font-size:13px;color:#4b5563}
#root .prs-foot p{margin:4px 0}
`;

module.exports = {
  home,
  shop,
  category,
  product,
  blogIndex,
  blogPost,
  about,
  contact,
  startingPrice,
  CSS,
};
