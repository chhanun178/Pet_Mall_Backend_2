import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray } from 'drizzle-orm';
import { DrizzleService } from '../database/drizzle.service.js';
import { favorites } from '../database/schema.js';

export interface FavoriteRecord {
  productId: string;
  createdAt: Date;
}

/**
 * Persistence for favorite products. The (customer_id, product_id) primary
 * key makes duplicates impossible; adds are idempotent (ON CONFLICT DO NOTHING).
 * In-memory fallback when DATABASE_URL is not set, like the other repositories.
 */
@Injectable()
export class FavoritesRepository {
  private readonly memory = new Map<string, Map<string, FavoriteRecord>>();

  constructor(private readonly drizzle: DrizzleService) {}

  private get db() {
    return this.drizzle.isEnabled ? this.drizzle.db : null;
  }

  private memoryFor(customerId: string) {
    let saved = this.memory.get(customerId);
    if (!saved) {
      saved = new Map();
      this.memory.set(customerId, saved);
    }
    return saved;
  }

  async list(customerId: string): Promise<FavoriteRecord[]> {
    const db = this.db;
    if (!db) {
      return [...this.memoryFor(customerId).values()]
        .map((f) => ({ ...f }))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }
    return db
      .select({ productId: favorites.productId, createdAt: favorites.createdAt })
      .from(favorites)
      .where(eq(favorites.customerId, customerId))
      .orderBy(desc(favorites.createdAt), desc(favorites.productId));
  }

  /** Which of `productIds` this customer has saved. */
  async findSaved(customerId: string, productIds: string[]): Promise<Set<string>> {
    if (!productIds.length) return new Set();
    const db = this.db;
    if (!db) {
      const saved = this.memoryFor(customerId);
      return new Set(productIds.filter((id) => saved.has(id)));
    }
    const rows = await db
      .select({ productId: favorites.productId })
      .from(favorites)
      .where(and(eq(favorites.customerId, customerId), inArray(favorites.productId, productIds)));
    return new Set(rows.map((row) => row.productId));
  }

  async count(customerId: string): Promise<number> {
    const db = this.db;
    if (!db) return this.memoryFor(customerId).size;
    const [row] = await db
      .select({ total: count() })
      .from(favorites)
      .where(eq(favorites.customerId, customerId));
    return row?.total ?? 0;
  }

  /** Returns false when the product was already saved. */
  async add(customerId: string, productId: string): Promise<boolean> {
    const db = this.db;
    if (!db) {
      const saved = this.memoryFor(customerId);
      if (saved.has(productId)) return false;
      saved.set(productId, { productId, createdAt: new Date() });
      return true;
    }
    const rows = await db
      .insert(favorites)
      .values({ customerId, productId })
      .onConflictDoNothing()
      .returning({ productId: favorites.productId });
    return rows.length > 0;
  }

  /** Returns false when the product was not saved. */
  async remove(customerId: string, productId: string): Promise<boolean> {
    const db = this.db;
    if (!db) return this.memoryFor(customerId).delete(productId);
    const rows = await db
      .delete(favorites)
      .where(and(eq(favorites.customerId, customerId), eq(favorites.productId, productId)))
      .returning({ productId: favorites.productId });
    return rows.length > 0;
  }

  /** Drops saved ids whose product was deleted (memory mode only; the DB cascades). */
  async removeMany(customerId: string, productIds: string[]): Promise<void> {
    if (this.db || !productIds.length) return;
    const saved = this.memoryFor(customerId);
    for (const id of productIds) saved.delete(id);
  }
}
