import { calculateTotals, evaluateCoupon, type CouponRecord } from './cart-pricing.js';
import { CART_RULES } from './cart.config.js';

const coupon = (overrides: Partial<CouponRecord> = {}): CouponRecord => ({
  code: 'PETLOVE10',
  description: '10% off',
  discountType: 'PERCENT',
  percentOff: 10,
  amountOffCents: null,
  minSubtotalCents: 0,
  maxDiscountCents: null,
  startsAt: null,
  endsAt: null,
  isActive: true,
  ...overrides,
});

describe('calculateTotals', () => {
  it('charges nothing for an empty cart', () => {
    expect(calculateTotals({ lines: [], discountCents: 500, fulfillment: 'courier' })).toEqual({
      itemCount: 0,
      subtotalCents: 0,
      discountCents: 0,
      shippingCents: 0,
      packagingCents: 0,
      taxCents: 0,
      totalCents: 0,
      remainingForFreeShippingCents: CART_RULES.freeShippingThresholdCents,
    });
  });

  it('adds courier, packaging and tax below the free-shipping threshold', () => {
    const totals = calculateTotals({
      lines: [{ priceCents: 1850, quantity: 1 }, { priceCents: 1400, quantity: 1 }],
      discountCents: 0,
      fulfillment: 'courier',
    });
    // 3250 subtotal, 499 courier, 150 packaging, 8% tax = 260
    expect(totals).toMatchObject({
      itemCount: 2,
      subtotalCents: 3250,
      shippingCents: 499,
      packagingCents: 150,
      taxCents: 260,
      totalCents: 3250 + 499 + 150 + 260,
      remainingForFreeShippingCents: 1250,
    });
  });

  it('ships free at exactly the threshold and for pickup', () => {
    const atThreshold = calculateTotals({
      lines: [{ priceCents: 4500, quantity: 1 }],
      discountCents: 0,
      fulfillment: 'courier',
    });
    expect(atThreshold.shippingCents).toBe(0);
    const pickup = calculateTotals({
      lines: [{ priceCents: 100, quantity: 1 }],
      discountCents: 0,
      fulfillment: 'pickup',
    });
    expect(pickup.shippingCents).toBe(0);
    expect(pickup.packagingCents).toBe(CART_RULES.packagingFeeCents);
  });

  it('taxes the discounted subtotal and never discounts below zero', () => {
    const totals = calculateTotals({
      lines: [{ priceCents: 1000, quantity: 2 }],
      discountCents: 5000,
      fulfillment: 'pickup',
    });
    expect(totals.discountCents).toBe(2000);
    expect(totals.taxCents).toBe(0);
    expect(totals.totalCents).toBe(CART_RULES.packagingFeeCents);
  });

  it('rounds tax half up to the nearest cent', () => {
    // 1 x 1006 -> 80.48 -> 80 ; 1 x 1007 -> 80.56 -> 81
    expect(calculateTotals({ lines: [{ priceCents: 1006, quantity: 1 }], discountCents: 0, fulfillment: 'pickup' }).taxCents).toBe(80);
    expect(calculateTotals({ lines: [{ priceCents: 1007, quantity: 1 }], discountCents: 0, fulfillment: 'pickup' }).taxCents).toBe(81);
  });
});

describe('evaluateCoupon', () => {
  const now = new Date('2026-12-07T12:00:00Z');

  it('applies percent and fixed discounts, capped by subtotal and max discount', () => {
    expect(evaluateCoupon(coupon(), 3255, now)).toEqual({ ok: true, discountCents: 326 });
    expect(
      evaluateCoupon(coupon({ discountType: 'FIXED', percentOff: null, amountOffCents: 500 }), 300, now),
    ).toEqual({ ok: true, discountCents: 300 });
    expect(evaluateCoupon(coupon({ maxDiscountCents: 100 }), 5000, now)).toEqual({
      ok: true,
      discountCents: 100,
    });
  });

  it('rejects unknown, inactive, early, expired and under-minimum coupons', () => {
    expect(evaluateCoupon(null, 1000, now)).toMatchObject({ ok: false, reason: 'NOT_FOUND' });
    expect(evaluateCoupon(coupon({ isActive: false }), 1000, now)).toMatchObject({ reason: 'INACTIVE' });
    expect(evaluateCoupon(coupon({ startsAt: new Date('2026-12-08T00:00:00Z') }), 1000, now)).toMatchObject({ reason: 'NOT_STARTED' });
    expect(evaluateCoupon(coupon({ endsAt: now }), 1000, now)).toMatchObject({ reason: 'EXPIRED' });
    expect(evaluateCoupon(coupon({ minSubtotalCents: 2000 }), 1999, now)).toMatchObject({
      reason: 'MIN_SUBTOTAL_NOT_MET',
      message: 'Spend $20.00 or more to use this code.',
    });
  });
});
