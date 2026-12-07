import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ProductsService } from '../products/products.service.js';
import { FAVORITES_LIMIT } from '../cart/cart.config.js';
import { errorBody, toProductSummary, type ProductSummary } from '../shopping/shopping-product.js';
import { FavoritesRepository } from './favorites.repository.js';

export interface FavoriteView {
  productId: string;
  savedAt: string;
  product: ProductSummary;
}

export interface FavoriteStatus {
  productId: string;
  favorited: boolean;
}

/** Favorites hold catalog PRODUCTS only (no services or boutiques yet). */
@Injectable()
export class FavoritesService {
  constructor(
    private readonly repo: FavoritesRepository,
    private readonly products: ProductsService,
  ) {}

  /**
   * Newest first. Saved products that were hidden or sold out stay in the list
   * with `product.availability` explaining it; deleted products disappear.
   */
  async list(customerId: string): Promise<{ items: FavoriteView[]; total: number }> {
    const records = await this.repo.list(customerId);
    const products = await this.products.findShoppable(records.map((r) => r.productId));
    await this.repo.removeMany(
      customerId,
      records.filter((r) => !products.has(r.productId)).map((r) => r.productId),
    );
    const items = records
      .filter((r) => products.has(r.productId))
      .map((r) => ({
        productId: r.productId,
        savedAt: r.createdAt.toISOString(),
        product: toProductSummary(products.get(r.productId)!),
      }));
    return { items, total: items.length };
  }

  async ids(customerId: string): Promise<{ productIds: string[] }> {
    return { productIds: (await this.repo.list(customerId)).map((r) => r.productId) };
  }

  async status(customerId: string, productIds: string[]): Promise<{ items: FavoriteStatus[] }> {
    const unique = [...new Set(productIds)];
    const saved = await this.repo.findSaved(customerId, unique);
    return { items: unique.map((productId) => ({ productId, favorited: saved.has(productId) })) };
  }

  async isFavorite(customerId: string, productId: string): Promise<FavoriteStatus> {
    const saved = await this.repo.findSaved(customerId, [productId]);
    return { productId, favorited: saved.has(productId) };
  }

  async add(customerId: string, productId: string): Promise<FavoriteStatus> {
    await this.requireSaveable(productId);
    const already = (await this.repo.findSaved(customerId, [productId])).has(productId);
    if (!already && (await this.repo.count(customerId)) >= FAVORITES_LIMIT) {
      throw new UnprocessableEntityException(
        errorBody(
          422,
          'Unprocessable Entity',
          'FAVORITES_FULL',
          `You can save up to ${FAVORITES_LIMIT} favorites.`,
        ),
      );
    }
    await this.repo.add(customerId, productId);
    return { productId, favorited: true };
  }

  /** Idempotent: removing something that is not saved still succeeds. */
  async remove(customerId: string, productId: string): Promise<FavoriteStatus> {
    await this.repo.remove(customerId, productId);
    return { productId, favorited: false };
  }

  async toggle(customerId: string, productId: string): Promise<FavoriteStatus> {
    if (await this.repo.remove(customerId, productId)) {
      return { productId, favorited: false };
    }
    return this.add(customerId, productId);
  }

  private async requireSaveable(productId: string) {
    const product = (await this.products.findShoppable([productId])).get(productId);
    if (!product?.isListed) {
      throw new NotFoundException(
        errorBody(404, 'Not Found', 'PRODUCT_NOT_FOUND', 'This product is not available.'),
      );
    }
    if (product.type !== 'product') {
      throw new UnprocessableEntityException(
        errorBody(
          422,
          'Unprocessable Entity',
          'NOT_A_PRODUCT',
          'Only products can be saved to favorites for now.',
        ),
      );
    }
  }
}
