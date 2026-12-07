import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ProductsService, type ShoppableProduct } from '../products/products.service.js';
import {
  availabilityOf,
  errorBody,
  maxPurchasable,
  toProductSummary,
  type ProductSummary,
} from '../shopping/shopping-product.js';
import { calculateTotals, evaluateCoupon, type CartTotals } from './cart-pricing.js';
import { CART_RULES, type Fulfillment } from './cart.config.js';
import type {
  AddCartItemDto,
  AddCartItemsDto,
  ApplyCouponDto,
  UpdateCartItemDto,
  UpdateCartSettingsDto,
} from './cart.dto.js';
import { CartRepository, type CartItemRecord } from './cart.repository.js';

export type LineIssueCode = 'UNAVAILABLE' | 'OUT_OF_STOCK' | 'QUANTITY_EXCEEDS_STOCK';

export interface PricingRules {
  currency: string;
  courierFeeCents: number;
  freeShippingThresholdCents: number;
  packagingFeeCents: number;
  taxRateBasisPoints: number;
  maxQuantityPerItem: number;
}

export function pricingRules(): PricingRules {
  return {
    currency: CART_RULES.currency,
    courierFeeCents: CART_RULES.courierFeeCents,
    freeShippingThresholdCents: CART_RULES.freeShippingThresholdCents,
    packagingFeeCents: CART_RULES.packagingFeeCents,
    taxRateBasisPoints: CART_RULES.taxRateBasisPoints,
    maxQuantityPerItem: CART_RULES.maxQuantityPerItem,
  };
}

export interface CartLineView {
  productId: string;
  quantity: number;
  petId: string;
  savedForLater: boolean;
  /** Highest quantity allowed right now (0 when it cannot be bought). */
  maxQuantity: number;
  lineTotalCents: number;
  product: ProductSummary;
  issue: { code: LineIssueCode; message: string } | null;
}

export interface CartView {
  items: CartLineView[];
  savedForLater: CartLineView[];
  fulfillment: Fulfillment;
  notes: string;
  coupon: { code: string; description: string; applied: boolean; message: string | null } | null;
  summary: CartTotals & { currency: string };
  pricing: PricingRules;
  /** True when there is at least one line and no line has an issue. */
  canCheckout: boolean;
}

export interface BatchAddResult {
  cart: CartView;
  added: string[];
  skipped: Array<{ productId: string; code: string; message: string }>;
}

@Injectable()
export class CartService {
  constructor(
    private readonly repo: CartRepository,
    private readonly products: ProductsService,
  ) {}

  async getCart(customerId: string): Promise<CartView> {
    const [settings, records] = await Promise.all([
      this.repo.getSettings(customerId),
      this.repo.listItems(customerId),
    ]);
    const products = await this.products.findShoppable(records.map((r) => r.productId));

    const gone = records.filter((r) => !products.has(r.productId)).map((r) => r.productId);
    await this.repo.removeMany(customerId, gone);

    const lines = records
      .filter((r) => products.has(r.productId))
      .map((r) => this.toLine(r, products.get(r.productId)!));
    const active = lines.filter((line) => !line.savedForLater);
    const purchasable = active.filter((line) => !line.issue);

    const subtotalCents = purchasable.reduce((sum, line) => sum + line.lineTotalCents, 0);
    let coupon: CartView['coupon'] = null;
    let discountCents = 0;
    if (settings.couponCode) {
      const record = await this.repo.findCoupon(settings.couponCode);
      const result = evaluateCoupon(record, subtotalCents);
      if (result.ok) discountCents = result.discountCents;
      coupon = {
        code: settings.couponCode,
        description: record?.description ?? '',
        applied: result.ok,
        message: result.ok ? null : result.message,
      };
    }

    const totals = calculateTotals({
      lines: purchasable.map((line) => ({
        priceCents: line.product.priceCents,
        quantity: line.quantity,
      })),
      discountCents,
      fulfillment: settings.fulfillment,
    });

    return {
      items: active,
      savedForLater: lines.filter((line) => line.savedForLater),
      fulfillment: settings.fulfillment,
      notes: settings.notes,
      coupon,
      summary: { ...totals, currency: CART_RULES.currency },
      pricing: pricingRules(),
      canCheckout: active.length > 0 && active.every((line) => !line.issue),
    };
  }

  async addItem(customerId: string, dto: AddCartItemDto): Promise<CartView> {
    const product = await this.requireProduct(dto.productId);
    await this.addOne(customerId, product, dto);
    return this.getCart(customerId);
  }

  /** Adds several products (e.g. "Add all in-stock favorites"); skips ones that cannot be bought. */
  async addItems(customerId: string, dto: AddCartItemsDto): Promise<BatchAddResult> {
    const products = await this.products.findShoppable(dto.items.map((i) => i.productId));
    const added: string[] = [];
    const skipped: BatchAddResult['skipped'] = [];
    const seen = new Set<string>();
    for (const item of dto.items) {
      if (seen.has(item.productId)) continue;
      seen.add(item.productId);
      const product = products.get(item.productId);
      try {
        if (!product) throw this.notFound();
        await this.addOne(customerId, product, item);
        added.push(item.productId);
      } catch (error) {
        const body = (error as { getResponse?: () => unknown }).getResponse?.() as
          | { code?: string; message?: string }
          | undefined;
        if (!body?.code) throw error;
        skipped.push({ productId: item.productId, code: body.code, message: body.message ?? '' });
      }
    }
    return { cart: await this.getCart(customerId), added, skipped };
  }

  async updateItem(
    customerId: string,
    productId: string,
    dto: UpdateCartItemDto,
  ): Promise<CartView> {
    const current = await this.repo.findItem(customerId, productId);
    if (!current) {
      throw new NotFoundException(
        errorBody(404, 'Not Found', 'CART_ITEM_NOT_FOUND', 'That item is not in your cart.'),
      );
    }
    const patch: Partial<Pick<CartItemRecord, 'quantity' | 'petId' | 'savedForLater'>> = {};
    if (dto.petId !== undefined) patch.petId = dto.petId;
    if (dto.savedForLater !== undefined) patch.savedForLater = dto.savedForLater;

    const movingToCart = current.savedForLater && dto.savedForLater === false;
    const nextQuantity = dto.quantity ?? current.quantity;
    const increasing = nextQuantity > current.quantity;
    if (dto.quantity !== undefined) patch.quantity = dto.quantity;

    // Stock only matters for lines that are (or are becoming) part of the active cart.
    const willBeActive = dto.savedForLater ?? !current.savedForLater;
    if (willBeActive && (increasing || movingToCart)) {
      const product = await this.requireProduct(productId);
      const max = this.requireBuyable(product);
      if (nextQuantity > max) {
        if (movingToCart && dto.quantity === undefined) {
          patch.quantity = max;
        } else {
          throw this.stockConflict(max);
        }
      }
    }

    await this.repo.updateItem(customerId, productId, patch);
    return this.getCart(customerId);
  }

  async removeItem(customerId: string, productId: string): Promise<CartView> {
    await this.repo.removeItem(customerId, productId);
    return this.getCart(customerId);
  }

  async clear(customerId: string): Promise<CartView> {
    await this.repo.clearActive(customerId);
    return this.getCart(customerId);
  }

  async updateSettings(customerId: string, dto: UpdateCartSettingsDto): Promise<CartView> {
    const patch: { fulfillment?: Fulfillment; notes?: string } = {};
    if (dto.fulfillment !== undefined) patch.fulfillment = dto.fulfillment;
    if (dto.notes !== undefined) patch.notes = dto.notes;
    if (Object.keys(patch).length) await this.repo.updateSettings(customerId, patch);
    return this.getCart(customerId);
  }

  async applyCoupon(customerId: string, dto: ApplyCouponDto): Promise<CartView> {
    const cart = await this.getCart(customerId);
    const coupon = await this.repo.findCoupon(dto.code);
    const result = evaluateCoupon(coupon, cart.summary.subtotalCents);
    if (!result.ok) {
      throw new UnprocessableEntityException(
        errorBody(422, 'Unprocessable Entity', `COUPON_${result.reason}`, result.message),
      );
    }
    await this.repo.updateSettings(customerId, { couponCode: dto.code });
    return this.getCart(customerId);
  }

  async removeCoupon(customerId: string): Promise<CartView> {
    await this.repo.updateSettings(customerId, { couponCode: null });
    return this.getCart(customerId);
  }

  private async addOne(
    customerId: string,
    product: ShoppableProduct,
    dto: AddCartItemDto,
  ): Promise<void> {
    const max = this.requireBuyable(product);
    const existing = await this.repo.findItem(customerId, product.id);
    if (!existing && (await this.repo.countItems(customerId)) >= CART_RULES.maxCartLines) {
      throw new UnprocessableEntityException(
        errorBody(
          422,
          'Unprocessable Entity',
          'CART_FULL',
          `Your cart can hold up to ${CART_RULES.maxCartLines} different products.`,
        ),
      );
    }
    await this.repo.addQuantity(customerId, product.id, dto.quantity ?? 1, max, dto.petId);
  }

  private toLine(record: CartItemRecord, product: ShoppableProduct): CartLineView {
    const max = maxPurchasable(product);
    const availability = availabilityOf(product);
    let issue: CartLineView['issue'] = null;
    if (availability === 'unavailable') {
      issue = { code: 'UNAVAILABLE', message: 'This item is no longer available.' };
    } else if (availability === 'out_of_stock') {
      issue = { code: 'OUT_OF_STOCK', message: 'This item is out of stock.' };
    } else if (record.quantity > max) {
      issue = {
        code: 'QUANTITY_EXCEEDS_STOCK',
        message: `Only ${max} available. Lower the quantity to continue.`,
      };
    }
    return {
      productId: record.productId,
      quantity: record.quantity,
      petId: record.petId,
      savedForLater: record.savedForLater,
      maxQuantity: max,
      lineTotalCents: product.priceCents * record.quantity,
      product: toProductSummary(product),
      issue,
    };
  }

  private async requireProduct(productId: string): Promise<ShoppableProduct> {
    const product = (await this.products.findShoppable([productId])).get(productId);
    if (!product) throw this.notFound();
    return product;
  }

  /** Returns the max quantity, or throws when the product cannot be bought. */
  private requireBuyable(product: ShoppableProduct): number {
    if (!product.isListed) throw this.notFound();
    if (product.type !== 'product') {
      throw new UnprocessableEntityException(
        errorBody(
          422,
          'Unprocessable Entity',
          'NOT_A_PRODUCT',
          'Services are booked, not added to the cart.',
        ),
      );
    }
    const max = maxPurchasable(product);
    if (max === 0) {
      throw new ConflictException(
        errorBody(409, 'Conflict', 'OUT_OF_STOCK', 'This item is out of stock.'),
      );
    }
    return max;
  }

  private stockConflict(max: number) {
    return new ConflictException(
      errorBody(409, 'Conflict', 'QUANTITY_EXCEEDS_STOCK', `Only ${max} available.`),
    );
  }

  private notFound() {
    return new NotFoundException(
      errorBody(404, 'Not Found', 'PRODUCT_NOT_FOUND', 'This product is not available.'),
    );
  }
}
