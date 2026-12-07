import { Injectable } from '@nestjs/common';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { DrizzleService } from '../database/drizzle.service.js';
import { cartItems, coupons, customerCarts } from '../database/schema.js';
import type { CouponRecord } from './cart-pricing.js';
import type { Fulfillment } from './cart.config.js';

export interface CartItemRecord {
  productId: string;
  quantity: number;
  savedForLater: boolean;
  petId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CartSettingsRecord {
  couponCode: string | null;
  fulfillment: Fulfillment;
  notes: string;
}

const DEFAULT_SETTINGS: CartSettingsRecord = {
  couponCode: null,
  fulfillment: 'courier',
  notes: '',
};

/** Same launch coupons as supabase/migrations/006, for in-memory mode. */
const MEMORY_COUPONS: CouponRecord[] = [
  {
    code: 'PETLOVE10',
    description: '10% off pet care',
    discountType: 'PERCENT',
    percentOff: 10,
    amountOffCents: null,
    minSubtotalCents: 0,
    maxDiscountCents: null,
    startsAt: null,
    endsAt: null,
    isActive: true,
  },
  {
    code: 'WELCOME5',
    description: '$5 welcome credit',
    discountType: 'FIXED',
    percentOff: null,
    amountOffCents: 500,
    minSubtotalCents: 0,
    maxDiscountCents: null,
    startsAt: null,
    endsAt: null,
    isActive: true,
  },
];

/**
 * Persistence for carts. PostgreSQL through Drizzle when DATABASE_URL is set,
 * otherwise an in-memory store (dev / tests), like the other repositories.
 * Every query is scoped by the customer id from the verified access token.
 */
@Injectable()
export class CartRepository {
  private readonly memorySettings = new Map<string, CartSettingsRecord>();
  private readonly memoryItems = new Map<string, Map<string, CartItemRecord>>();
  private readonly memoryCoupons = new Map(MEMORY_COUPONS.map((c) => [c.code, { ...c }]));

  constructor(private readonly drizzle: DrizzleService) {}

  private get db() {
    return this.drizzle.isEnabled ? this.drizzle.db : null;
  }

  private memoryCart(customerId: string) {
    let items = this.memoryItems.get(customerId);
    if (!items) {
      items = new Map();
      this.memoryItems.set(customerId, items);
    }
    return items;
  }

  async getSettings(customerId: string): Promise<CartSettingsRecord> {
    const db = this.db;
    if (!db) return { ...(this.memorySettings.get(customerId) ?? DEFAULT_SETTINGS) };
    const [row] = await db
      .select({
        couponCode: customerCarts.couponCode,
        fulfillment: customerCarts.fulfillment,
        notes: customerCarts.notes,
      })
      .from(customerCarts)
      .where(eq(customerCarts.userId, customerId));
    return row ?? { ...DEFAULT_SETTINGS };
  }

  async updateSettings(
    customerId: string,
    patch: Partial<CartSettingsRecord>,
  ): Promise<void> {
    const db = this.db;
    if (!db) {
      this.memorySettings.set(customerId, {
        ...(this.memorySettings.get(customerId) ?? DEFAULT_SETTINGS),
        ...patch,
      });
      return;
    }
    const updatedAt = new Date();
    await db
      .insert(customerCarts)
      .values({ userId: customerId, ...patch, updatedAt })
      .onConflictDoUpdate({ target: customerCarts.userId, set: { ...patch, updatedAt } });
  }

  async listItems(customerId: string): Promise<CartItemRecord[]> {
    const db = this.db;
    if (!db) {
      return [...this.memoryCart(customerId).values()]
        .map((item) => ({ ...item }))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    }
    return db
      .select({
        productId: cartItems.productId,
        quantity: cartItems.quantity,
        savedForLater: cartItems.savedForLater,
        petId: cartItems.petId,
        createdAt: cartItems.createdAt,
        updatedAt: cartItems.updatedAt,
      })
      .from(cartItems)
      .where(eq(cartItems.customerId, customerId))
      .orderBy(asc(cartItems.createdAt), asc(cartItems.productId));
  }

  async findItem(customerId: string, productId: string): Promise<CartItemRecord | null> {
    const db = this.db;
    if (!db) {
      const item = this.memoryCart(customerId).get(productId);
      return item ? { ...item } : null;
    }
    const [row] = await db
      .select({
        productId: cartItems.productId,
        quantity: cartItems.quantity,
        savedForLater: cartItems.savedForLater,
        petId: cartItems.petId,
        createdAt: cartItems.createdAt,
        updatedAt: cartItems.updatedAt,
      })
      .from(cartItems)
      .where(this.owned(customerId, productId));
    return row ?? null;
  }

  async countItems(customerId: string): Promise<number> {
    const db = this.db;
    if (!db) return this.memoryCart(customerId).size;
    const [row] = await db
      .select({ total: count() })
      .from(cartItems)
      .where(eq(cartItems.customerId, customerId));
    return row?.total ?? 0;
  }

  /**
   * Adds to the active cart, merging with an existing line (also one saved for
   * later) and capping the result at `maxQuantity`, atomically in the database.
   */
  async addQuantity(
    customerId: string,
    productId: string,
    quantity: number,
    maxQuantity: number,
    petId?: string,
  ): Promise<void> {
    const db = this.db;
    const now = new Date();
    if (!db) {
      const cart = this.memoryCart(customerId);
      const current = cart.get(productId);
      cart.set(productId, {
        productId,
        quantity: Math.min((current?.quantity ?? 0) + quantity, maxQuantity),
        savedForLater: false,
        petId: petId ?? current?.petId ?? 'unassigned',
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
      });
      return;
    }
    await db
      .insert(cartItems)
      .values({
        customerId,
        productId,
        quantity: Math.min(quantity, maxQuantity),
        petId: petId ?? 'unassigned',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [cartItems.customerId, cartItems.productId],
        set: {
          quantity: sql`least(${cartItems.quantity} + ${quantity}, ${maxQuantity})`,
          savedForLater: false,
          ...(petId ? { petId } : {}),
          updatedAt: now,
        },
      });
  }

  async updateItem(
    customerId: string,
    productId: string,
    patch: Partial<Pick<CartItemRecord, 'quantity' | 'petId' | 'savedForLater'>>,
  ): Promise<boolean> {
    const db = this.db;
    const updatedAt = new Date();
    if (!db) {
      const cart = this.memoryCart(customerId);
      const current = cart.get(productId);
      if (!current) return false;
      cart.set(productId, { ...current, ...patch, updatedAt });
      return true;
    }
    const rows = await db
      .update(cartItems)
      .set({ ...patch, updatedAt })
      .where(this.owned(customerId, productId))
      .returning({ productId: cartItems.productId });
    return rows.length > 0;
  }

  async removeItem(customerId: string, productId: string): Promise<boolean> {
    const db = this.db;
    if (!db) return this.memoryCart(customerId).delete(productId);
    const rows = await db
      .delete(cartItems)
      .where(this.owned(customerId, productId))
      .returning({ productId: cartItems.productId });
    return rows.length > 0;
  }

  /** Empties the active cart. Saved-for-later lines are kept. */
  async clearActive(customerId: string): Promise<void> {
    const db = this.db;
    if (!db) {
      const cart = this.memoryCart(customerId);
      for (const [id, item] of cart) if (!item.savedForLater) cart.delete(id);
      return;
    }
    await db
      .delete(cartItems)
      .where(and(eq(cartItems.customerId, customerId), eq(cartItems.savedForLater, false)));
  }

  /** Lines whose product was deleted (only possible in memory mode; the DB cascades). */
  async removeMany(customerId: string, productIds: string[]): Promise<void> {
    if (!productIds.length) return;
    if (!this.db) {
      const cart = this.memoryCart(customerId);
      for (const id of productIds) cart.delete(id);
    }
  }

  async findCoupon(code: string): Promise<CouponRecord | null> {
    const db = this.db;
    if (!db) {
      const coupon = this.memoryCoupons.get(code);
      return coupon ? { ...coupon } : null;
    }
    const [row] = await db
      .select({
        code: coupons.code,
        description: coupons.description,
        discountType: coupons.discountType,
        percentOff: coupons.percentOff,
        amountOffCents: coupons.amountOffCents,
        minSubtotalCents: coupons.minSubtotalCents,
        maxDiscountCents: coupons.maxDiscountCents,
        startsAt: coupons.startsAt,
        endsAt: coupons.endsAt,
        isActive: coupons.isActive,
      })
      .from(coupons)
      .where(eq(coupons.code, code));
    return row ?? null;
  }

  private owned(customerId: string, productId: string) {
    return and(eq(cartItems.customerId, customerId), eq(cartItems.productId, productId));
  }
}
