import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { OtpMailerService } from '../src/auth/otp-mailer.service.js';

const cartPath = '/api/v1/customer/cart';
const favPath = '/api/v1/customer/favorites';
const missingId = '00000000-0000-4000-8000-000000000000';

interface CatalogItem {
  id: string;
  name: string;
  type: 'product' | 'service';
  priceCents: number;
}

describe('Customer Cart & Favorites (e2e, in-memory)', () => {
  let app: INestApplication;
  const otps = new Map<string, string>();
  let customer: string;
  let otherCustomer: string;
  let vendor: string;
  let balm: CatalogItem; // stock 35, $22.00
  let dropper: CatalogItem; // stock 18, $24.00
  let earRinse: CatalogItem; // stock 4 (low stock), $18.00
  let service: CatalogItem;

  const http = () => request(app.getHttpServer());
  const login = async (email: string, password: string) =>
    'Bearer ' +
    ((await http().post('/api/v1/auth/login').send({ email, password }).expect(200)).body
      .accessToken as string);

  const register = async (label: string) => {
    const email = `${label}-${crypto.randomUUID()}@example.com`;
    await http()
      .post('/api/v1/auth/register')
      .send({ fullName: `Shopper ${label}`, email, password: 'Password123' })
      .expect(201);
    const verified = await http()
      .post('/api/v1/auth/verify-otp')
      .send({ email, otp: otps.get(email) })
      .expect(200);
    return 'Bearer ' + (verified.body.accessToken as string);
  };
  const listing = async (
    name: string,
    priceCents: number,
    stock: number,
    type: 'product' | 'service' = 'product',
  ): Promise<CatalogItem> => {
    const res = await http()
      .post('/api/v1/vendor/products')
      .set('Authorization', vendor)
      .send({ name, type, category: 'Cart Tests', petType: 'dogs', priceCents, costCents: 100, stock })
      .expect(201);
    return { id: res.body.id, name, type, priceCents };
  };

  beforeAll(async () => {
    // In-memory by default; set CART_TEST_DATABASE_URL to run against PostgreSQL
    // with migrations 001-006 applied (never point it at the shared database).
    vi.stubEnv('DATABASE_URL', process.env.CART_TEST_DATABASE_URL ?? '');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OtpMailerService)
      .useValue({
        sendVerificationOtp: async (email: string, otp: string) => {
          otps.set(email, otp);
        },
        sendPasswordResetOtp: async () => undefined,
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();

    vendor = await login('partner@happypaws.shop', 'VendorPass2026!');
    customer = await register('cart-a');
    otherCustomer = await register('cart-b');

    balm = await listing('Cart Test Paw Balm', 2200, 35);
    dropper = await listing('Cart Test Calming Dropper', 2400, 18);
    earRinse = await listing('Cart Test Ear Rinse', 1800, 4);
    service = await listing('Cart Test Acupressure Session', 6500, 8, 'service');
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
  });

  describe('access control', () => {
    it('publishes pricing rules to guests', async () => {
      await http().get('/api/v1/shopping/pricing').expect(200, {
        currency: 'USD',
        courierFeeCents: 499,
        freeShippingThresholdCents: 4500,
        packagingFeeCents: 150,
        taxRateBasisPoints: 800,
        maxQuantityPerItem: 10,
      });
    });

    it('requires a signed-in customer', async () => {
      await http().get(cartPath).expect(401);
      await http().get(favPath).expect(401);
      await http().get(cartPath).set('Authorization', vendor).expect(403);
      await http().put(`${favPath}/${balm.id}`).set('Authorization', vendor).expect(403);
    });

    it('rejects malformed ids and unknown fields (mass assignment)', async () => {
      await http().patch(`${cartPath}/items/not-a-uuid`).set('Authorization', customer).send({ quantity: 2 }).expect(400);
      await http().put(`${favPath}/not-a-uuid`).set('Authorization', customer).expect(400);
      await http()
        .post(`${cartPath}/items`)
        .set('Authorization', customer)
        .send({ productId: balm.id, priceCents: 1 })
        .expect(400);
      await http()
        .post(`${cartPath}/items`)
        .set('Authorization', customer)
        .send({ productId: balm.id, quantity: 11 })
        .expect(400);
    });
  });

  describe('cart', () => {
    it('starts empty with server pricing rules', async () => {
      const res = await http().get(cartPath).set('Authorization', customer).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toMatchObject({
        items: [],
        savedForLater: [],
        fulfillment: 'courier',
        notes: '',
        coupon: null,
        canCheckout: false,
        summary: { itemCount: 0, subtotalCents: 0, totalCents: 0, currency: 'USD' },
        pricing: {
          courierFeeCents: 499,
          freeShippingThresholdCents: 4500,
          packagingFeeCents: 150,
          taxRateBasisPoints: 800,
          maxQuantityPerItem: 10,
        },
      });
    });

    it('adds products, merges repeats, and calculates totals from live prices', async () => {
      await http().post(`${cartPath}/items`).set('Authorization', customer).send({ productId: balm.id }).expect(200);
      const res = await http()
        .post(`${cartPath}/items`)
        .set('Authorization', customer)
        .send({ productId: balm.id, quantity: 1, petId: 'buster' })
        .expect(200);

      expect(res.body.items).toHaveLength(1);
      const line = res.body.items[0];
      expect(line).toMatchObject({
        productId: balm.id,
        quantity: 2,
        petId: 'buster',
        maxQuantity: 10,
        lineTotalCents: 4400,
        issue: null,
        product: { name: balm.name, priceCents: 2200, availability: 'in_stock', seller: { name: 'Happy Paws Boutique' } },
      });
      expect(JSON.stringify(res.body)).not.toMatch(/costCents|vendorId|"stock"/);
      // 4400 subtotal < 4500 threshold: courier 499 + packaging 150 + tax 352
      expect(res.body.summary).toMatchObject({
        itemCount: 2,
        subtotalCents: 4400,
        shippingCents: 499,
        packagingCents: 150,
        taxCents: 352,
        totalCents: 4400 + 499 + 150 + 352,
        remainingForFreeShippingCents: 100,
      });
      expect(res.body.canCheckout).toBe(true);
    });

    it('rejects services, unknown products, and quantities above stock', async () => {
      const svc = await http().post(`${cartPath}/items`).set('Authorization', customer).send({ productId: service.id }).expect(422);
      expect(svc.body.code).toBe('NOT_A_PRODUCT');
      const missing = await http().post(`${cartPath}/items`).set('Authorization', customer).send({ productId: missingId }).expect(404);
      expect(missing.body.code).toBe('PRODUCT_NOT_FOUND');

      // Only 4 ear rinses exist: adding 10 caps at 4, raising above is a conflict.
      const capped = await http()
        .post(`${cartPath}/items`)
        .set('Authorization', customer)
        .send({ productId: earRinse.id, quantity: 10 })
        .expect(200);
      const rinse = capped.body.items.find((l: { productId: string }) => l.productId === earRinse.id);
      expect(rinse).toMatchObject({ quantity: 4, maxQuantity: 4, product: { availability: 'low_stock' } });

      const over = await http()
        .patch(`${cartPath}/items/${earRinse.id}`)
        .set('Authorization', customer)
        .send({ quantity: 5 })
        .expect(409);
      expect(over.body).toMatchObject({ code: 'QUANTITY_EXCEEDS_STOCK', message: 'Only 4 available.' });
      await http().patch(`${cartPath}/items/${earRinse.id}`).set('Authorization', customer).send({ quantity: 3 }).expect(200);
      await http().patch(`${cartPath}/items/${missingId}`).set('Authorization', customer).send({ quantity: 1 }).expect(404);
    });

    it('updates fulfillment and notes, and moves lines to and from saved for later', async () => {
      const settings = await http()
        .patch(cartPath)
        .set('Authorization', customer)
        .send({ fulfillment: 'pickup', notes: '  Ring the bell  ' })
        .expect(200);
      expect(settings.body).toMatchObject({ fulfillment: 'pickup', notes: 'Ring the bell' });
      expect(settings.body.summary.shippingCents).toBe(0);
      await http().patch(cartPath).set('Authorization', customer).send({ fulfillment: 'drone' }).expect(400);

      const later = await http()
        .patch(`${cartPath}/items/${earRinse.id}`)
        .set('Authorization', customer)
        .send({ savedForLater: true })
        .expect(200);
      expect(later.body.items.map((l: { productId: string }) => l.productId)).toEqual([balm.id]);
      expect(later.body.savedForLater[0]).toMatchObject({ productId: earRinse.id, quantity: 3 });
      expect(later.body.summary.subtotalCents).toBe(4400);

      const back = await http()
        .patch(`${cartPath}/items/${earRinse.id}`)
        .set('Authorization', customer)
        .send({ savedForLater: false })
        .expect(200);
      expect(back.body.savedForLater).toEqual([]);
      expect(back.body.items).toHaveLength(2);
    });

    it('validates coupons on the server and re-checks them on every read', async () => {
      const bad = await http().post(`${cartPath}/coupon`).set('Authorization', customer).send({ code: 'FREEMONEY' }).expect(422);
      expect(bad.body).toMatchObject({ code: 'COUPON_NOT_FOUND', message: 'That code is not valid.' });
      await http().post(`${cartPath}/coupon`).set('Authorization', customer).send({ code: 'x' }).expect(400);

      const applied = await http()
        .post(`${cartPath}/coupon`)
        .set('Authorization', customer)
        .send({ code: ' petlove10 ' })
        .expect(200);
      // subtotal 4400 + 3 x 1800 = 9800, 10% = 980, tax 8% of 8820 = 706, pickup = free
      expect(applied.body.coupon).toMatchObject({ code: 'PETLOVE10', applied: true, message: null });
      expect(applied.body.summary).toMatchObject({
        subtotalCents: 9800,
        discountCents: 980,
        shippingCents: 0,
        packagingCents: 150,
        taxCents: 706,
        totalCents: 9800 - 980 + 150 + 706,
      });

      const removed = await http().delete(`${cartPath}/coupon`).set('Authorization', customer).expect(200);
      expect(removed.body.coupon).toBeNull();
      expect(removed.body.summary.discountCents).toBe(0);
    });

    it('flags items that become unavailable and excludes them from totals', async () => {
      await http()
        .patch(`/api/v1/vendor/products/${dropper.id}/status`)
        .set('Authorization', vendor)
        .send({ isActive: true })
        .expect(200);
      await http().post(`${cartPath}/items`).set('Authorization', customer).send({ productId: dropper.id }).expect(200);
      await http()
        .patch(`/api/v1/vendor/products/${dropper.id}/status`)
        .set('Authorization', vendor)
        .send({ isActive: false })
        .expect(200);

      const res = await http().get(cartPath).set('Authorization', customer).expect(200);
      const line = res.body.items.find((l: { productId: string }) => l.productId === dropper.id);
      expect(line).toMatchObject({ maxQuantity: 0, issue: { code: 'UNAVAILABLE' }, product: { availability: 'unavailable' } });
      expect(res.body.summary.subtotalCents).toBe(9800);
      expect(res.body.canCheckout).toBe(false);
      await http().post(`${cartPath}/items`).set('Authorization', customer).send({ productId: dropper.id }).expect(404);

      const removed = await http().delete(`${cartPath}/items/${dropper.id}`).set('Authorization', customer).expect(200);
      expect(removed.body.canCheckout).toBe(true);
      await http()
        .patch(`/api/v1/vendor/products/${dropper.id}/status`)
        .set('Authorization', vendor)
        .send({ isActive: true })
        .expect(200);
    });

    it('adds a batch, reporting skipped items instead of failing', async () => {
      const res = await http()
        .post(`${cartPath}/items/batch`)
        .set('Authorization', otherCustomer)
        .send({ items: [{ productId: dropper.id }, { productId: service.id }, { productId: missingId }] })
        .expect(200);
      expect(res.body.added).toEqual([dropper.id]);
      expect(res.body.skipped.map((s: { code: string }) => s.code)).toEqual(['NOT_A_PRODUCT', 'PRODUCT_NOT_FOUND']);
      expect(res.body.cart.items).toHaveLength(1);
    });

    it('keeps each customer cart private', async () => {
      const mine = await http().get(cartPath).set('Authorization', customer).expect(200);
      const theirs = await http().get(cartPath).set('Authorization', otherCustomer).expect(200);
      expect(mine.body.items.map((l: { productId: string }) => l.productId).sort()).toEqual([balm.id, earRinse.id].sort());
      expect(theirs.body.items.map((l: { productId: string }) => l.productId)).toEqual([dropper.id]);
      // Another customer cannot touch my line: it is simply not in their cart.
      await http().patch(`${cartPath}/items/${balm.id}`).set('Authorization', otherCustomer).send({ quantity: 1 }).expect(404);
      await http().delete(`${cartPath}/items/${balm.id}`).set('Authorization', otherCustomer).expect(200);
      expect((await http().get(cartPath).set('Authorization', customer)).body.items).toHaveLength(2);
    });

    it('clears the active cart but keeps saved-for-later items', async () => {
      await http().patch(`${cartPath}/items/${earRinse.id}`).set('Authorization', customer).send({ savedForLater: true }).expect(200);
      const cleared = await http().delete(cartPath).set('Authorization', customer).expect(200);
      expect(cleared.body.items).toEqual([]);
      expect(cleared.body.savedForLater).toHaveLength(1);
      expect(cleared.body.summary.totalCents).toBe(0);
    });
  });

  describe('favorites', () => {
    it('adds products idempotently without duplicates', async () => {
      await http().put(`${favPath}/${balm.id}`).set('Authorization', customer).expect(200, { productId: balm.id, favorited: true });
      await http().put(`${favPath}/${balm.id}`).set('Authorization', customer).expect(200, { productId: balm.id, favorited: true });
      await http().put(`${favPath}/${earRinse.id}`).set('Authorization', customer).expect(200);

      const list = await http().get(favPath).set('Authorization', customer).expect(200);
      expect(list.body.total).toBe(2);
      // Newest first.
      expect(list.body.items.map((f: { productId: string }) => f.productId)).toEqual([earRinse.id, balm.id]);
      expect(list.body.items[0]).toMatchObject({
        product: { name: earRinse.name, priceCents: 1800, availability: 'low_stock', seller: { name: 'Happy Paws Boutique' } },
      });
      expect(typeof list.body.items[0].savedAt).toBe('string');
    });

    it('rejects services and unknown products (products only)', async () => {
      const svc = await http().put(`${favPath}/${service.id}`).set('Authorization', customer).expect(422);
      expect(svc.body.code).toBe('NOT_A_PRODUCT');
      await http().put(`${favPath}/${missingId}`).set('Authorization', customer).expect(404);
      await http().post(`${favPath}/${service.id}/toggle`).set('Authorization', customer).expect(422);
    });

    it('checks status singly and in batches, and toggles', async () => {
      await http().get(`${favPath}/${balm.id}`).set('Authorization', customer).expect(200, { productId: balm.id, favorited: true });
      const batch = await http()
        .get(`${favPath}/status?productIds=${balm.id},${dropper.id}`)
        .set('Authorization', customer)
        .expect(200);
      expect(batch.body.items).toEqual([
        { productId: balm.id, favorited: true },
        { productId: dropper.id, favorited: false },
      ]);
      await http().get(`${favPath}/status?productIds=nope`).set('Authorization', customer).expect(400);

      await http().post(`${favPath}/${dropper.id}/toggle`).set('Authorization', customer).expect(200, { productId: dropper.id, favorited: true });
      await http().post(`${favPath}/${dropper.id}/toggle`).set('Authorization', customer).expect(200, { productId: dropper.id, favorited: false });
      const ids = await http().get(`${favPath}/ids`).set('Authorization', customer).expect(200);
      expect(ids.body.productIds.sort()).toEqual([balm.id, earRinse.id].sort());
    });

    it('removes idempotently and keeps favorites private', async () => {
      await http().delete(`${favPath}/${balm.id}`).set('Authorization', customer).expect(200, { productId: balm.id, favorited: false });
      await http().delete(`${favPath}/${balm.id}`).set('Authorization', customer).expect(200);
      const theirs = await http().get(favPath).set('Authorization', otherCustomer).expect(200);
      expect(theirs.body).toEqual({ items: [], total: 0 });
      await http().get(`${favPath}/${earRinse.id}`).set('Authorization', otherCustomer).expect(200, { productId: earRinse.id, favorited: false });
    });

    it('keeps hidden products in the list, marked unavailable', async () => {
      await http().patch(`/api/v1/vendor/products/${earRinse.id}/status`).set('Authorization', vendor).send({ isActive: false }).expect(200);
      const list = await http().get(favPath).set('Authorization', customer).expect(200);
      expect(list.body.items[0].product.availability).toBe('unavailable');
      await http().patch(`/api/v1/vendor/products/${earRinse.id}/status`).set('Authorization', vendor).send({ isActive: true }).expect(200);
    });
  });
});
