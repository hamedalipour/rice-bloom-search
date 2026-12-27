import React from "react";
import { Link } from "react-router-dom";
import { ShoppingCart, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useCart } from "@/contexts/CartContext";
import type { Tables } from "@/integrations/supabase/types";

type Product = Tables<'products'>;
type CardWeight = { value: string; price: number };

interface ProductCardProps {
  product: Product;
}

const ProductCard = ({ product }: ProductCardProps) => {
  const { addItem, isInCart, getCartItemQuantity } = useCart();
  
  // Add error handling for product data
  if (!product) {
    return (
      <Card className="group overflow-hidden hover:shadow-lg transition-all duration-300 border-border">
        <div className="p-4 text-center text-muted-foreground">
          محصول نامعتبر
        </div>
      </Card>
    );
  }
  
  const discount = product.original_price
    ? Math.round(((product.original_price - product.price) / product.original_price) * 100)
    : 0;

  // قیمت کارت باید با بسته‌ی پیش‌فرض صفحه محصول یکی باشد؛
  // price پایه در برخی محصولات «قیمت هر کیلو» است و با بسته ۵ کیلویی فرق دارد.
  const cardWeights: CardWeight[] = Array.isArray(product.weights)
    ? (product.weights as unknown as CardWeight[])
    : [];
  const defaultWeight = cardWeights[0];
  const displayPrice = defaultWeight?.price || product.price;

  const handleAddToCart = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    
    // Add error handling for cart operations
    try {
      addItem({
        id: product.id,
        name: product.name,
        slug: product.slug,
        image_url: product.image_url || '',
        price: displayPrice,
        weight: defaultWeight,
        inStock: product.in_stock || false,
      });
    } catch (error) {
      console.error('Error adding to cart:', error);
    }
  };

  const itemInCart = isInCart(product.id);
  const cartQuantity = getCartItemQuantity(product.id);
  // نام دسته‌بندی برای متن جایگزین تصویر (در تایپ جدول products موجود نیست)
  const categoryName =
    (product as { category_name?: string | null }).category_name ||
    product.category_id ||
    "محصول اصل";

  return (
    <Card className="group overflow-hidden hover:shadow-lg transition-all duration-300 border-border">
      {/* لینک واقعی به صفحه محصول — برای کرال‌پذیری موتورهای جستجو الزامی است */}
      <Link
        to={`/product/${product.slug}/`}
        className="block cursor-pointer"
        // نام دسترس‌پذیر باید همه‌ی متن دیده‌شده داخل لینک (تخفیف/ناموجود) را شامل شود
        aria-label={[
          discount > 0 ? `${discount}٪ تخفیف` : null,
          !product.in_stock ? "ناموجود" : null,
          `مشاهده و خرید ${product.name}`,
        ]
          .filter(Boolean)
          .join(" – ")}
      >
        <div className="relative overflow-hidden bg-muted aspect-square">
          <img
            src={product.image_url || '/placeholder.svg'}
            alt={`${product.name} – ${categoryName} – عطر شالیزار`}
            className="object-cover w-full h-full group-hover:scale-110 transition-transform duration-500"
            loading="lazy"
            onError={(e) => {
              // Handle image loading errors
              const target = e.target as HTMLImageElement;
              target.src = '/placeholder.svg';
            }}
          />
          {discount > 0 && (
            <Badge className="absolute top-3 right-3 bg-destructive text-destructive-foreground">
              {discount}٪ تخفیف
            </Badge>
          )}
          {!product.in_stock && (
            <Badge className="absolute top-3 right-3 bg-muted text-muted-foreground">
              ناموجود
            </Badge>
          )}
        </div>
      </Link>

      <CardContent className="p-3 sm:p-4">
        <h3 className="font-bold text-sm sm:text-lg mb-2 line-clamp-2 sm:line-clamp-1">
          <Link
            to={`/product/${product.slug}/`}
            className="text-foreground hover:text-primary transition-colors"
          >
            {product.name}
          </Link>
        </h3>
        <p className="hidden sm:block text-muted-foreground text-sm mb-3 line-clamp-2">{product.description}</p>
        
        <div className="flex items-center gap-1 mb-3">
          <Star className="h-4 w-4 fill-primary text-primary" />
          <span className="text-sm font-medium text-foreground">{product.rating || 0}</span>
          <span className="text-xs text-muted-foreground">({product.review_count || 0} نظر)</span>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {product.original_price && (
            <span className="text-sm text-muted-foreground line-through">
              {product.original_price.toLocaleString('fa-IR')} تومان
            </span>
          )}
          <span className="text-base sm:text-lg font-bold text-primary whitespace-nowrap">
            {displayPrice.toLocaleString('fa-IR')} تومان
          </span>
          {defaultWeight?.value && (
            <span className="text-xs text-muted-foreground">({defaultWeight.value})</span>
          )}
        </div>
      </CardContent>

      <CardFooter className="p-3 sm:p-4 pt-0">
        <Button 
          variant="default" 
          className="w-full gap-2 h-11" 
          disabled={!product.in_stock}
          onClick={handleAddToCart}
        >
          <ShoppingCart className="h-4 w-4" />
          {itemInCart ? `در سبد (${cartQuantity})` : "افزودن به سبد خرید"}
        </Button>
      </CardFooter>
    </Card>
  );
};

export default ProductCard;
