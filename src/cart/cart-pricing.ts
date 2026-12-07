import { CART_RULES, type Fulfillment } from './cart.config.js';

export interface CouponRecord {
  code: string;
  description: string;
  discountType: 'PERCENT' | 'FIXED';
  percentOff: number | null;
  amountOffCents: number | null;
  minSubtotalCents: number;
  maxDiscountCents: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
  isActive: boolean;
}

export type CouponRejection =
  | 'NOT_FOUND'
  | 'INACTIVE'
  | 'NOT_STARTED'
  | 'EXPIRED'
  | 'MIN_SUBTOTAL_NOT_MET';

export type CouponResult =
  | { ok: true; discountCents: number }
  | { ok: false; reason: CouponRejection; message: string };

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** Checks a coupon against the current subtotal. Pure: no I/O. */
export function evaluateCoupon(
  coupon: CouponRecord | null,
  subtotalCents: number,
  now: Date = new Date(),
): CouponResult {
  if (!coupon) {
    return { ok: false, reason: 'NOT_FOUND', message: 'That code is not valid.' };
  }
  if (!coupon.isActive) {
    return { ok: false, reason: 'INACTIVE', message: 'That code is no longer active.' };
  }
  if (coupon.startsAt && now < coupon.startsAt) {
    return { ok: false, reason: 'NOT_STARTED', message: 'That code is not active yet.' };
  }
  if (coupon.endsAt && now >= coupon.endsAt) {
    return { ok: false, reason: 'EXPIRED', message: 'That code has expired.' };
  }
  if (subtotalCents < coupon.minSubtotalCents) {
    return {
      ok: false,
      reason: 'MIN_SUBTOTAL_NOT_MET',
      message: `Spend ${money(coupon.minSubtotalCents)} or more to use this code.`,
    };
  }

  const raw =
    coupon.discountType === 'PERCENT'
      ? Math.round((subtotalCents * (coupon.percentOff ?? 0)) / 100)
      : (coupon.amountOffCents ?? 0);
  const capped = coupon.maxDiscountCents == null ? raw : Math.min(raw, coupon.maxDiscountCents);
  return { ok: true, discountCents: Math.max(0, Math.min(capped, subtotalCents)) };
}

export interface CartTotals {
  itemCount: number;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  packagingCents: number;
  taxCents: number;
  totalCents: number;
  remainingForFreeShippingCents: number;
}

/**
 * Order of operations (all integer cents):
 *   subtotal = sum(live price x quantity) over purchasable lines
 *   discount = coupon result, never more than subtotal
 *   shipping = 0 when empty, pickup, or subtotal >= threshold; else courier fee
 *   packaging = fee when non-empty
 *   tax      = round((subtotal - discount) x rate)   (not charged on fees)
 *   total    = subtotal - discount + shipping + packaging + tax
 */
export function calculateTotals(input: {
  lines: Array<{ priceCents: number; quantity: number }>;
  discountCents: number;
  fulfillment: Fulfillment;
}): CartTotals {
  const itemCount = input.lines.reduce((sum, line) => sum + line.quantity, 0);
  const subtotalCents = input.lines.reduce(
    (sum, line) => sum + line.priceCents * line.quantity,
    0,
  );
  const discountCents = Math.max(0, Math.min(input.discountCents, subtotalCents));
  const empty = itemCount === 0;
  const remainingForFreeShippingCents = Math.max(
    0,
    CART_RULES.freeShippingThresholdCents - subtotalCents,
  );
  const shippingCents =
    empty || input.fulfillment === 'pickup' || remainingForFreeShippingCents === 0
      ? 0
      : CART_RULES.courierFeeCents;
  const packagingCents = empty ? 0 : CART_RULES.packagingFeeCents;
  const taxCents = Math.round(
    ((subtotalCents - discountCents) * CART_RULES.taxRateBasisPoints) / 10_000,
  );
  return {
    itemCount,
    subtotalCents,
    discountCents,
    shippingCents,
    packagingCents,
    taxCents,
    totalCents: subtotalCents - discountCents + shippingCents + packagingCents + taxCents,
    remainingForFreeShippingCents,
  };
}
