import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { OtpMailerService } from '../src/auth/otp-mailer.service.js';

const root = '/api/v1/messages';

describe('Customer <-> Vendor messaging (e2e, in-memory)', () => {
  let app: INestApplication;
  const otps = new Map<string, string>();
  let customerToken: string;
  let vendorToken: string;
  let productId: string;

  const http = () => request(app.getHttpServer());
  const login = async (email: string, password: string) =>
    (await http().post('/api/v1/auth/login').send({ email, password }).expect(200))
      .body.accessToken as string;

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', '');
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

    customerToken = await login('customer@petmall.com', 'PetLover2026!');
    vendorToken = await login('partner@happypaws.shop', 'VendorPass2026!');

    // Listing the vendor inventory seeds demo products in memory mode.
    const inventory = await http()
      .get('/api/v1/vendor/products')
      .set('Authorization', `Bearer ${vendorToken}`)
      .expect(200);
    productId = inventory.body.items[0].id;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
  });

  it('lets a customer message a seller and the vendor reply, with unread tracking', async () => {
    const started = await http()
      .post(`${root}/conversations`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ productId, body: '  Is this lick-safe?‮  ' })
      .expect(201);

    expect(started.body.counterpart).toEqual({ name: 'Happy Paws Boutique', role: 'VENDOR' });
    expect(started.body.lastMessage).toEqual({ body: 'Is this lick-safe?', fromMe: true });
    expect(JSON.stringify(started.body)).not.toMatch(/customerId|vendorId|senderId/);
    const conversationId = started.body.id as string;

    const notifications = '/api/v1/notifications';
    const listAlerts = (token: string, filter = 'all') =>
      http().get(notifications).query({ filter }).set('Authorization', `Bearer ${token}`).expect(200);

    expect((await listAlerts(customerToken)).body.items).toEqual([]);
    expect((await listAlerts(vendorToken, 'unread')).body).toMatchObject({
      items: [{ conversationId, sender: 'Alex Rivera', preview: 'Is this lick-safe?', unread: true }],
      hasMore: false,
    });

    // Starting again reuses the same conversation.
    const again = await http()
      .post(`${root}/conversations`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ productId })
      .expect(201);
    expect(again.body.id).toBe(conversationId);

    const unread = await http()
      .get(`${root}/unread-count`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .expect(200);
    expect(unread.body.unread).toBe(1);

    const inbox = await http()
      .get(`${root}/conversations`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .expect(200);
    expect(inbox.body).toHaveLength(1);
    expect(inbox.body[0]).toMatchObject({
      id: conversationId,
      counterpart: { name: 'Alex Rivera', role: 'CUSTOMER' },
      unreadCount: 1,
    });

    const reply = await http()
      .post(`${root}/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ body: 'Yes, 100% food-grade.' })
      .expect(201);
    expect(reply.body.fromMe).toBe(true);

    expect((await listAlerts(customerToken, 'unread')).body.items).toMatchObject([
      { conversationId, sender: 'Happy Paws Boutique', preview: 'Yes, 100% food-grade.', unread: true },
    ]);
    expect((await listAlerts(vendorToken)).body.items[0]).toMatchObject({
      preview: 'Is this lick-safe?', unread: false,
    });
    await http().post(`${notifications}/${conversationId}/read`)
      .set('Authorization', `Bearer ${customerToken}`).expect(200);
    expect((await listAlerts(customerToken, 'unread')).body.items).toEqual([]);
    expect((await listAlerts(customerToken)).body.items[0].unread).toBe(false);

    // The vendor replying marks the thread read for the vendor.
    const vendorUnread = await http()
      .get(`${root}/unread-count`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .expect(200);
    expect(vendorUnread.body.unread).toBe(0);

    // Customer polls for new messages since the reply's timestamp.
    const poll = await http()
      .get(`${root}/conversations/${conversationId}/messages`)
      .query({ after: reply.body.createdAt })
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(200);
    expect(poll.body.messages.map((m: { body: string; fromMe: boolean }) => [m.body, m.fromMe]))
      .toEqual([['Yes, 100% food-grade.', false]]);
    expect(poll.body.counterpartLastReadAt).toEqual(expect.any(String));

    await http()
      .post(`${root}/conversations/${conversationId}/read`)
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(200);
    const customerUnread = await http()
      .get(`${root}/unread-count`)
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(200);
    expect(customerUnread.body.unread).toBe(0);

    const history = await http()
      .get(`${root}/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(200);
    expect(history.body.messages).toHaveLength(2);
  });

  it('hides other people\'s conversations and enforces roles and validation', async () => {
    const own = await http()
      .post(`${root}/conversations`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ productId })
      .expect(201);

    // A second customer cannot read or post into someone else's conversation.
    const email = 'second.buyer@example.com';
    await http()
      .post('/api/v1/auth/register')
      .send({ fullName: 'Second Buyer', email, password: 'Password123' })
      .expect(201);
    const verified = await http()
      .post('/api/v1/auth/verify-otp')
      .send({ email, otp: otps.get(email) })
      .expect(200);
    const outsider = verified.body.accessToken as string;

    await http()
      .get(`${root}/conversations/${own.body.id}/messages`)
      .set('Authorization', `Bearer ${outsider}`)
      .expect(404);
    await http()
      .post(`${root}/conversations/${own.body.id}/messages`)
      .set('Authorization', `Bearer ${outsider}`)
      .send({ body: 'hi' })
      .expect(404);
    await http().get('/api/v1/notifications').expect(401);
    await http().get('/api/v1/notifications').set('Authorization', `Bearer ${outsider}`)
      .expect(200, { items: [], hasMore: false });
    await http().post(`/api/v1/notifications/${own.body.id}/read`)
      .set('Authorization', `Bearer ${outsider}`).expect(404);
    const outsiderInbox = await http()
      .get(`${root}/conversations`)
      .set('Authorization', `Bearer ${outsider}`)
      .expect(200);
    expect(outsiderInbox.body).toEqual([]);

    // Vendors reply but cannot open conversations; admins have no inbox.
    await http()
      .post(`${root}/conversations`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ productId })
      .expect(403);
    const adminToken = await login('admin@petmall.com', 'AdminPass2026!');
    await http()
      .get(`${root}/conversations`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(403);

    await http().get(`${root}/conversations`).expect(401);

    // Validation: empty, whitespace-only, oversize, unknown product, extra fields.
    for (const body of ['', '   \n  ', 'x'.repeat(2001)]) {
      await http()
        .post(`${root}/conversations/${own.body.id}/messages`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ body })
        .expect(400);
    }
    await http()
      .post(`${root}/conversations/${own.body.id}/messages`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ body: 'ok', senderId: 'spoof' })
      .expect(400);
    await http()
      .post(`${root}/conversations`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ productId: '00000000-0000-4000-8000-000000000000' })
      .expect(404);
    await http()
      .get(`${root}/conversations/not-a-uuid/messages`)
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(400);
  });
});
