import type { ShoppableProduct } from '../products/products.service.js';
import { CART_RULES } from '../cart/cart.config.js';

export type Availability = 'in_stock' | 'low_stock' | 'out_of_stock' | 'unavailable';

/** Customer-facing product fields shared by Cart and Favorites responses. */
export interface ProductSummary {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  category: string;
  petType: ShoppableProduct['petType'];
  priceCents: number;
  imageUrl: string | null;
  seller: { name: string; slug: string };
  availability: Availability;
}

/** Only physical products from listed (active) catalog entries can be bought or saved. */
export function availabilityOf(product: ShoppableProduct): Availability {
  if (!product.isListed || product.type !== 'product') return 'unavailable';
  if (product.stock <= 0) return 'out_of_stock';
  if (product.stock <= CART_RULES.lowStockThreshold) return 'low_stock';
  return 'in_stock';
}

/** Highest quantity a customer may hold for one line; 0 when it cannot be bought. */
export function maxPurchasable(product: ShoppableProduct): number {
  const availability = availabilityOf(product);
  if (availability === 'unavailable' || availability === 'out_of_stock') return 0;
  return Math.min(CART_RULES.maxQuantityPerItem, product.stock);
}

/** Never exposes stock counts, cost, or vendor ids. */
export function toProductSummary(product: ShoppableProduct): ProductSummary {
  return {
    id: product.id,
    name: product.name,
    subtitle: product.subtitle,
    description: product.description,
    category: product.category,
    petType: product.petType,
    priceCents: product.priceCents,
    imageUrl: product.imageUrl,
    seller: { name: product.sellerName, slug: product.sellerSlug },
    availability: availabilityOf(product),
  };
}

/** Error body with a stable machine-readable `code` next to Nest's usual fields. */
export function errorBody(statusCode: number, error: string, code: string, message: string) {
  return { statusCode, error, code, message };
}
