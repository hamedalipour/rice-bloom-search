import { Link } from "react-router-dom";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { useBlogPosts } from "@/hooks/useBlogPosts";
import { useSEO, buildItemListJsonLd } from "@/lib/seo";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Calendar, Clock, User } from "lucide-react";

const readingMinutes = (content: string) =>
  Math.max(
    3,
    Math.ceil(
      String(content || "")
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .filter(Boolean).length / 180,
    ),
  );

const Blog = () => {
  const { blogPosts, loading } = useBlogPosts();

  const publishedPosts = blogPosts.filter(post => post.published);

  // SEO: فهرست مقالات + داده ساختاریافته
  useSEO({
    title: "وبلاگ برنج، چای، بادام و گردو | آموزش پخت و راهنمای خرید – عطر شالیزار",
    description:
      "مقالات آموزشی برنج ایرانی، چای لاهیجان، بادام آستانه و گردوی تویسرکان؛ راهنمای خرید، پخت برنج دم‌کشیده، نگهداری خشکبار و نکات دم کردن چای در وبلاگ عطر شالیزار.",
    path: "/blog",
    jsonLd: buildItemListJsonLd(
      "مقالات وبلاگ عطر شالیزار",
      publishedPosts.map((p) => ({ name: p.title, path: `/blog/${p.slug}` })),
    ),
  });

  // Get unique categories from database posts
  const categories = [...new Set(blogPosts.map(post => 
    (post as any).tags ? (post as any).tags[0] : 'عمومی'
  ).filter(Boolean))];

  if (loading) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main className="flex-1 flex items-center justify-center">
          <div className="text-center py-8">در حال بارگذاری...</div>
        </main>
        <Footer />
      </div>
    );
  }
  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />

      <main className="flex-1">
        {/* Page Header */}
        <section className="bg-muted/50 py-12 border-b border-border">
          <div className="container mx-auto px-4">
            <h1 className="text-4xl md:text-5xl font-bold mb-4 text-foreground">وبلاگ برنج، چای، بادام و گردو</h1>
            <p className="text-lg text-muted-foreground mb-4">
              مقالات آموزشی خرید، پخت و نگهداری برنج ایرانی، چای لاهیجان و خشکبار طبیعی
            </p>
            <div className="flex flex-wrap gap-4 text-sm font-medium">
              <Link to="/category/berenj/" className="text-primary hover:underline">خرید برنج ایرانی</Link>
              <Link to="/category/chai/" className="text-primary hover:underline">خرید چای ایرانی</Link>
              <Link to="/shop/" className="text-primary hover:underline">همه محصولات فروشگاه</Link>
            </div>
          </div>
        </section>

        <section className="py-12">
          <div className="container mx-auto px-4">
            {/* Categories */}
            <div className="flex flex-wrap gap-2 mb-8">
              <Badge variant="default" className="cursor-pointer">
                همه مقالات
              </Badge>
              {categories.map((category) => (
                <Badge
                  key={category}
                  variant="outline"
                  className="cursor-pointer hover:bg-accent"
                >
                  {category}
                </Badge>
              ))}
            </div>

            {/* Blog Posts from Database */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
              {blogPosts.filter(post => post.published).map((post) => (
                <Link key={post.id} to={`/blog/${post.slug}/`}>
                  <Card className="overflow-hidden hover:shadow-lg transition-all duration-300 h-full group border-border">
                    <div className="relative h-56 overflow-hidden">
                      <img
                        src={post.featured_image_url || '/placeholder.svg'}
                        alt={post.title}
                        loading="lazy"
                        className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500"
                        onError={(e) => {
                          const target = e.currentTarget;
                          target.src = '/placeholder.svg';
                        }}
                      />
                      <Badge className="absolute top-4 right-4 bg-primary text-primary-foreground">
                        {(post as any).tags ? (post as any).tags[0] : 'عمومی'}
                      </Badge>
                    </div>
                    <CardContent className="p-6">
                      <div className="flex items-center gap-4 text-xs text-muted-foreground mb-3">
                        <div className="flex items-center gap-1">
                          <Calendar className="h-3 w-3" />
                          {new Date(post.created_at).toLocaleDateString('fa-IR')}
                        </div>
                        <div className="flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {readingMinutes(post.content).toLocaleString("fa-IR")} دقیقه
                        </div>
                      </div>

                      <h2 className="text-xl font-bold mb-3 text-foreground group-hover:text-primary transition-colors line-clamp-2">
                        {post.title}
                      </h2>

                      <p className="text-muted-foreground mb-4 line-clamp-3">
                        {post.excerpt}
                      </p>

                      <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <User className="h-4 w-4" />
                        {(post as any).author_id ? 'نویسنده' : 'سیستم'}
                      </div>
                    </CardContent>
                  </Card>
                </Link>
              ))}
            </div>
            
            {blogPosts.filter(post => post.published).length === 0 && (
              <div className="text-center py-12">
                <p className="text-muted-foreground text-lg">هنوز مقاله‌ای منتشر نشده است.</p>
              </div>
            )}
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
};

export default Blog;
