import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { OtpMailerService } from '../src/auth/otp-mailer.service.js';

const root = '/api/v1/messages';

describe('Messaging real-time channel (e2e, in-memory)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let customerToken: string;
  let vendorToken: string;
  let adminToken: string;
  let productId: string;
  const sockets: Socket[] = [];
  const otps = new Map<string, string>();

  const http = () => request(app.getHttpServer());
  const login = async (email: string, password: string) =>
    (await http().post('/api/v1/auth/login').send({ email, password }).expect(200))
      .body.accessToken as string;

  const connect = (token: unknown, origin = 'http://localhost:3000') =>
    new Promise<Socket>((resolve, reject) => {
      const socket = io(`${baseUrl}/messages`, {
        auth: { token },
        transports: ['websocket'],
        extraHeaders: { Origin: origin },
        reconnection: false,
        forceNew: true,
      });
      sockets.push(socket);
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', (err) => reject(err));
    });

  const next = <T>(socket: Socket, event: string, timeoutMs = 2000) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${event}`)), timeoutMs);
      socket.once(event, (payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  const nothing = (socket: Socket, event: string, ms = 400) =>
    new Promise<void>((resolve, reject) => {
      const handler = () => reject(new Error(`unexpected ${event}`));
      socket.once(event, handler);
      setTimeout(() => {
        socket.off(event, handler);
        resolve();
      }, ms);
    });

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('PRESENCE_OFFLINE_GRACE_MS', '150');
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
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;

    customerToken = await login('customer@petmall.com', 'PetLover2026!');
    vendorToken = await login('partner@happypaws.shop', 'VendorPass2026!');
    adminToken = await login('admin@petmall.com', 'AdminPass2026!');
    const inventory = await http()
      .get('/api/v1/vendor/products')
      .set('Authorization', `Bearer ${vendorToken}`)
      .expect(200);
    productId = inventory.body.items[0].id;
  });

  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    vi.unstubAllEnvs();
    await app?.close();
  });

  it('rejects connections without a valid token, from foreign origins, or for admins', async () => {
    await expect(connect(undefined)).rejects.toThrow('unauthorized');
    await expect(connect('not.a.jwt')).rejects.toThrow('unauthorized');
    await expect(connect(customerToken, 'https://evil.example')).rejects.toThrow('origin_not_allowed');
    await expect(connect(adminToken)).rejects.toThrow('forbidden');
  });

  it('pushes new messages, read receipts, and typing to the right people only', async () => {
    const vendor = await connect(vendorToken);
    const customer = await connect(customerToken);
    const customerOtherTab = await connect(customerToken);

    // Customer starts the conversation: vendor receives it instantly.
    const vendorGotFirst = next<{ conversationId: string; message: { body: string; fromMe: boolean } }>(vendor, 'message:new');
    const started = await http()
      .post(`${root}/conversations`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ productId, body: 'Hello from the socket test' })
      .expect(201);
    const conversationId = started.body.id as string;
    const first = await vendorGotFirst;
    expect(first).toMatchObject({
      conversationId,
      message: { body: 'Hello from the socket test', fromMe: false },
    });

    // Vendor replies: both customer tabs get it, marked as not from them.
    const tabA = next<{ message: { body: string; fromMe: boolean } }>(customer, 'message:new');
    const tabB = next<{ message: { body: string; fromMe: boolean } }>(customerOtherTab, 'message:new');
    const vendorEcho = next<{ message: { fromMe: boolean } }>(vendor, 'message:new');
    await http()
      .post(`${root}/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ body: 'Instant reply' })
      .expect(201);
    expect((await tabA).message).toMatchObject({ body: 'Instant reply', fromMe: false });
    expect((await tabB).message).toMatchObject({ body: 'Instant reply', fromMe: false });
    expect((await vendorEcho).message.fromMe).toBe(true);

    // Customer reads: vendor sees the read receipt.
    const receipt = next<{ conversationId: string; readAt: string }>(vendor, 'conversation:read');
    await http()
      .post(`${root}/conversations/${conversationId}/read`)
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(200);
    expect(await receipt).toMatchObject({ conversationId, readAt: expect.any(String), byMe: false });

    // Typing is relayed to the counterpart only.
    const typing = next<{ conversationId: string }>(vendor, 'typing');
    customer.emit('typing', { conversationId });
    expect(await typing).toEqual({ conversationId });
  });

  it('never leaks events to users outside the conversation', async () => {
    // Register a second customer.
    const email = 'socket.outsider@example.com';
    await http()
      .post('/api/v1/auth/register')
      .send({ fullName: 'Socket Outsider', email, password: 'Password123' })
      .expect(201);
    const verified = await http()
      .post('/api/v1/auth/verify-otp')
      .send({ email, otp: otps.get(email) })
      .expect(200);
    const outsiderToken = verified.body.accessToken as string;

    const customer = await connect(customerToken);
    const started = await http()
      .post(`${root}/conversations`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ productId })
      .expect(201);

    // Typing for an unknown conversation or with a malformed payload is ignored.
    const vendor = await connect(vendorToken);
    customer.emit('typing', { conversationId: '00000000-0000-4000-8000-000000000000' });
    customer.emit('typing', { conversationId: 'garbage' });
    customer.emit('typing', null);
    await nothing(vendor, 'typing');

    const outsider = await connect(outsiderToken);
    const silent = nothing(outsider, 'message:new');
    await http()
      .post(`${root}/conversations/${started.body.id}/messages`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ body: 'private' })
      .expect(201);
    await silent;
    // An outsider typing into someone else's conversation reaches nobody.
    outsider.emit('typing', { conversationId: started.body.id });
    await nothing(vendor, 'typing');
  });

  it('shares Messenger-style active status only between conversation participants', async () => {
    // Make sure a conversation exists between the demo customer and vendor.
    const started = await http()
      .post(`${root}/conversations`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ productId })
      .expect(201);
    const conversationId = started.body.id as string;

    for (const socket of sockets) socket.disconnect();
    sockets.length = 0;
    await new Promise((r) => setTimeout(r, 300));

    const vendor = await connect(vendorToken);
    const comesOnline = next<{ conversationId: string; online: boolean }>(vendor, 'presence');
    const customer = await connect(customerToken);
    expect(await comesOnline).toEqual({ conversationId, online: true, lastSeenAt: null });

    // The inbox reports the counterpart as active now.
    const inbox = await http()
      .get(`${root}/conversations`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .expect(200);
    const convo = inbox.body.find((c: { id: string }) => c.id === conversationId);
    expect(convo.counterpartPresence).toEqual({ online: true, lastSeenAt: null });

    // Closing the last tab announces "offline" with a last-active time (after the grace period).
    const goesOffline = next<{ online: boolean; lastSeenAt: string }>(vendor, 'presence', 3000);
    customer.disconnect();
    const offline = await goesOffline;
    expect(offline.online).toBe(false);
    expect(new Date(offline.lastSeenAt).getTime()).toBeGreaterThan(Date.now() - 10_000);

    // A quick reconnect within the grace period does not flap the status.
    const again = await connect(customerToken);
    await next(vendor, 'presence');
    again.disconnect();
    const back = await connect(customerToken);
    await nothing(vendor, 'presence', 300);
    back.disconnect();
  });
});
