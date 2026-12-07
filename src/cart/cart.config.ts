/**
 * Cart business rules. These are the single source of truth: the frontend
 * reads them from GET /api/v1/customer/cart (`pricing`) and never hard-codes them.
 *
 * Launch values mirror what the Cart UI already advertised; they are pending
 * team confirmation (see docs/CART_FAVORITES_BACKEND.md, "Business rules").
 */
export const CART_RULES = {
  currency: 'USD',
  /** Flat courier fee per order (not per vendor). */
  courierFeeCents: 499,
  /** Courier is free when the item subtotal (before discount) reaches this. */
  freeShippingThresholdCents: 4500,
  /** Pet-safe eco packaging, charged once per non-empty order. */
  packagingFeeCents: 150,
  /** Sales tax in basis points (800 = 8%), applied to subtotal minus discount. */
  taxRateBasisPoints: 800,
  /** Per-line quantity cap (also enforced by a DB check constraint). */
  maxQuantityPerItem: 10,
  /** Distinct products per customer, cart + saved for later together. */
  maxCartLines: 100,
  /** Stock at or below this shows as low stock (same threshold as vendor inventory). */
  lowStockThreshold: 5,
} as const;

export const FAVORITES_LIMIT = 500;

export type Fulfillment = 'courier' | 'pickup';
export const FULFILLMENTS: readonly Fulfillment[] = ['courier', 'pickup'];

/** Pet profiles do not exist yet; these match the Cart UI's placeholder pets. */
export const PET_IDS = ['unassigned', 'buster', 'milo', 'luna'] as const;
