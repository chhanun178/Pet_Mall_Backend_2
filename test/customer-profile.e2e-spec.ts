import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { inArray } from 'drizzle-orm';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { OtpMailerService } from '../src/auth/otp-mailer.service.js';
import { DrizzleService } from '../src/database/drizzle.service.js';
import { customerOrders, users } from '../src/database/schema.js';

const databaseUrl = process.env.PROFILE_TEST_DATABASE_URL;
const profilePath = '/api/v1/customer/profile';
const ordersPath = '/api/v1/customer/orders';
const avatarPath = `${profilePath}/avatar`;
const storageBucket =
  'https://profile-storage.test/storage/v1/object/customer-avatars';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/r1sAAAAASUVORK5CYII=',
  'base64',
);
const home = {
  label: 'Home',
  recipient: 'Jane Shopper',
  line1: '24 Park Road',
  city: 'Phnom Penh',
  country: 'Cambodia',
};

describe.skipIf(!databaseUrl)('Customer Profile with PostgreSQL', () => {
  let app: INestApplication;
  let owner: { id: string; email: string; header: string };
  let other: typeof owner;
  let vendor: string;
  const createdUsers: string[] = [];
  const otps = new Map<string, string>();
  const avatarObjects = new Map<string, Uint8Array>();
  let failUpload = false;
  const http = () => request(app.getHttpServer());
  const db = () => app.get(DrizzleService).db!;

  async function register(label: string) {
    const email = `profile-${label}-${crypto.randomUUID()}@example.com`;
    await http()
      .post('/api/v1/auth/register')
      .send({ email, fullName: 'Jane Shopper', password: 'Password123' })
      .expect(201);
    const { body } = await http()
      .post('/api/v1/auth/verify-otp')
      .send({ email, otp: otps.get(email) })
      .expect(200);
    createdUsers.push(body.user.id);
    return { id: body.user.id, email, header: `Bearer ${body.accessToken}` };
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl!);
    vi.stubEnv('SEED_DEMO_ACCOUNTS', 'true');
    vi.stubEnv('SUPABASE_URL', 'https://profile-storage.test');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'sb_secret_profile_test');
    const originalFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (!url.startsWith('https://profile-storage.test/'))
        return originalFetch(input, init);
      expect(new Headers(init?.headers).get('apikey')).toBe(
        'sb_secret_profile_test',
      );

      if (init?.method === 'POST') {
        if (failUpload) return new Response(null, { status: 503 });
        expect(url.startsWith(`${storageBucket}/`)).toBe(true);
        expect(new Headers(init.headers).get('content-type')).toBe('image/png');
        avatarObjects.set(
          url.slice(storageBucket.length + 1),
          init.body as Uint8Array,
        );
        return new Response(null, { status: 200 });
      }
      if (init?.method === 'DELETE') {
        expect(url).toBe(storageBucket);
        const { prefixes } = JSON.parse(String(init.body)) as {
          prefixes: string[];
        };
        for (const key of prefixes) avatarObjects.delete(key);
        return new Response(null, { status: 200 });
      }
      const bucket = storageBucket.replace(
        '/object/',
        '/object/authenticated/',
      );
      expect(url.startsWith(`${bucket}/`)).toBe(true);
      const image = avatarObjects.get(url.slice(bucket.length + 1));
      return image
        ? new Response(new Uint8Array(image), {
            headers: { 'Content-Type': 'image/png' },
          })
        : new Response(null, { status: 404 });
    });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OtpMailerService)
      .useValue({
        sendVerificationOtp: async (email: string, otp: string) => {
          otps.set(email, otp);
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    owner = await register('owner');
    other = await register('other');
    const { body } = await http()
      .post('/api/v1/auth/login')
      .send({ email: 'partner@happypaws.shop', password: 'VendorPass2026!' })
      .expect(200);
    vendor = `Bearer ${body.accessToken}`;
  });

  afterAll(async () => {
    try {
      if (createdUsers.length) {
        await db().delete(users).where(inArray(users.id, createdUsers));
      }
    } finally {
      await app?.close();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });

  it('requires a customer session for profile, writes and order reads', async () => {
    await http().get(profilePath).expect(401);
    await http()
      .post(`${profilePath}/pets`)
      .send({ name: 'Milo', species: 'Cat' })
      .expect(401);
    await http().post(`${profilePath}/addresses`).send(home).expect(401);
    await http().get(ordersPath).expect(401);
    await http().get(profilePath).set('Authorization', vendor).expect(403);
    await http().get(ordersPath).set('Authorization', vendor).expect(403);
  });

  it('validates and persists account edits in the original account model', async () => {
    const { body } = await http()
      .get(profilePath)
      .set('Authorization', owner.header)
      .expect('Cache-Control', 'no-store')
      .expect(200);
    expect(body).toMatchObject({
      profile: {
        email: owner.email,
        fullName: 'Jane Shopper',
        joinedAt: expect.any(String),
      },
      pets: [],
      addresses: [],
      recentOrders: [],
    });

    const invalid = await http()
      .patch(profilePath)
      .set('Authorization', owner.header)
      .send({ fullName: ' ', phone: '123' })
      .expect(400);
    expect(invalid.body.message).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^fullName /),
        expect.stringMatching(/^phone /),
      ]),
    );
    await http()
      .patch(profilePath)
      .set('Authorization', owner.header)
      .send({ fullName: 'Someone Else', customerId: other.id })
      .expect(400);

    await http()
      .patch(profilePath)
      .set('Authorization', owner.header)
      .send({ fullName: ' Jane Rivera ', phone: '+855 12 345 678' })
      .expect(200);
    const me = await http()
      .get('/api/v1/auth/me')
      .set('Authorization', owner.header)
      .expect(200);
    expect(me.body.user).toMatchObject({
      phone: '+855 12 345 678',
      customerProfile: { fullName: 'Jane Rivera' },
    });
    await http()
      .patch(profilePath)
      .set('Authorization', owner.header)
      .send({ fullName: 'Jane Rivera', phone: '' })
      .expect(200);
    const ownerData = await http()
      .get(profilePath)
      .set('Authorization', owner.header)
      .expect(200);
    expect(ownerData.body.profile).toMatchObject({
      fullName: 'Jane Rivera',
      phone: null,
    });
    const otherData = await http()
      .get(profilePath)
      .set('Authorization', other.header)
      .expect(200);
    expect(otherData.body.profile.fullName).toBe('Jane Shopper');
  });

  it('validates, persists, and replaces a photo that only its customer can read', async () => {
    await http().get(avatarPath).expect(401);
    await http().get(avatarPath).set('Authorization', vendor).expect(403);
    await http().get(avatarPath).set('Authorization', owner.header).expect(404);

    const upload = (file: Buffer, name: string, header = owner.header) =>
      http()
        .patch(profilePath)
        .set('Authorization', header)
        .field('fullName', name)
        .attach('avatar', file, {
          filename: 'avatar.png',
          contentType: 'image/png',
        });

    await upload(png, 'Jane Photo', vendor).expect(403);
    await upload(Buffer.from('This is not a PNG'), 'Jane Photo').expect(400);
    const oversized = await upload(
      Buffer.alloc(2 * 1024 * 1024 + 1),
      'Jane Photo',
    );
    expect({
      status: oversized.status,
      message: oversized.body.message,
    }).toEqual({
      status: 413,
      message: 'Profile photos must be 2 MB or smaller.',
    });
    await upload(png, ' ').expect(400);
    expect(avatarObjects.size).toBe(0);

    const first = await upload(png, 'Jane Photo').expect(200);
    const version = first.body.avatarVersion;
    expect(version).toMatch(/^[0-9a-f-]+\.png$/);
    expect([...avatarObjects.keys()]).toEqual([`${owner.id}/${version}`]);
    const saved = await http()
      .get(profilePath)
      .set('Authorization', owner.header)
      .expect(200);
    expect(saved.body.profile).toMatchObject({
      fullName: 'Jane Photo',
      avatarVersion: version,
    });
    const download = await http()
      .get(avatarPath)
      .set('Authorization', owner.header)
      .expect('Content-Type', 'image/png')
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    expect(download.body).toEqual(png);
    await http()
      .get(`${avatarPath}?customerId=${owner.id}`)
      .set('Authorization', other.header)
      .expect(404);

    failUpload = true;
    try {
      await upload(png, 'Failed Replacement').expect(503);
    } finally {
      failUpload = false;
    }
    const unchanged = await http()
      .get(profilePath)
      .set('Authorization', owner.header)
      .expect(200);
    expect(unchanged.body.profile).toMatchObject({
      fullName: 'Jane Photo',
      avatarVersion: version,
    });

    const update = await http()
      .patch(profilePath)
      .set('Authorization', owner.header)
      .send({ fullName: 'Jane Updated' })
      .expect(200);
    expect(update.body.avatarVersion).toBe(version);

    const replacement = await upload(png, 'Jane Updated').expect(200);
    expect(replacement.body.avatarVersion).not.toBe(version);
    expect([...avatarObjects.keys()]).toEqual([
      `${owner.id}/${replacement.body.avatarVersion}`,
    ]);
  });

  it('persists pet changes and rejects access across customer accounts', async () => {
    const add = `${profilePath}/pets`;
    await http()
      .post(add)
      .set('Authorization', owner.header)
      .send({ name: 'Milo', species: 'Cat', birthDate: '2022-02-29' })
      .expect(400);
    const created = await http()
      .post(add)
      .set('Authorization', owner.header)
      .send({
        name: ' Milo ',
        species: 'Cat',
        breed: 'Siamese',
        birthDate: '2020-02-29',
      })
      .expect(201);
    const path = `${add}/${created.body.id}`;
    await http()
      .patch(path)
      .set('Authorization', other.header)
      .send({ name: 'Unauthorized', species: 'Cat' })
      .expect(404);
    await http()
      .patch(path)
      .set('Authorization', owner.header)
      .send({
        name: 'Milo II',
        species: 'Cat',
        breed: 'Siamese',
        birthDate: null,
      })
      .expect(200);
    const ownerData = await http()
      .get(profilePath)
      .set('Authorization', owner.header)
      .expect(200);
    expect(ownerData.body.pets).toEqual([
      { ...created.body, name: 'Milo II', birthDate: null },
    ]);
    const otherData = await http()
      .get(profilePath)
      .set('Authorization', other.header)
      .expect(200);
    expect(otherData.body.pets).toEqual([]);
  });

  it('stores a pet photo privately and preserves it when editing the pet without a file', async () => {
    const petsPath = `${profilePath}/pets`;
    const initialPhotoCount = avatarObjects.size;
    const invalid = await http()
      .post(petsPath)
      .set('Authorization', owner.header)
      .field('name', 'Juniper')
      .field('species', 'Cat')
      .attach('photo', Buffer.from('Invalid PNG'), {
        filename: 'pet.png',
        contentType: 'image/png',
      })
      .expect(400);
    expect(invalid.body.message[0]).toMatch(/^photo /);
    expect(avatarObjects.size).toBe(initialPhotoCount);

    const created = await http()
      .post(petsPath)
      .set('Authorization', owner.header)
      .field('name', 'Juniper')
      .field('species', 'Cat')
      .field('birthDate', '')
      .attach('photo', png, { filename: 'pet.png', contentType: 'image/png' })
      .expect(201);
    const petPath = `${petsPath}/${created.body.id}`;
    const photoPath = `${petPath}/photo`;
    const prefix = `${owner.id}/pets/${created.body.id}/`;
    const original = created.body.photoVersion;
    expect(created.body).toMatchObject({
      name: 'Juniper',
      birthDate: null,
      photoVersion: expect.any(String),
    });
    expect(created.body).not.toHaveProperty('photoKey');
    expect(avatarObjects.has(prefix + original)).toBe(true);

    await http().get(photoPath).expect(401);
    await http().get(photoPath).set('Authorization', vendor).expect(403);
    await http().get(photoPath).set('Authorization', other.header).expect(404);
    const download = await http()
      .get(photoPath)
      .set('Authorization', owner.header)
      .expect('Content-Type', 'image/png')
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    expect(download.body).toEqual(png);

    const replace = (header: string) =>
      http()
        .patch(petPath)
        .set('Authorization', header)
        .field('name', 'Juniper')
        .field('species', 'Cat')
        .field('birthDate', '2022-05-26')
        .attach('photo', png, {
          filename: 'new-pet.png',
          contentType: 'image/png',
        });
    await replace(other.header).expect(404);
    expect(
      [...avatarObjects.keys()].filter((key) => key.startsWith(prefix)),
    ).toEqual([prefix + original]);

    const replaced = await replace(owner.header).expect(200);
    expect(replaced.body.photoVersion).not.toBe(original);
    expect(replaced.body.birthDate).toBe('2022-05-26');
    expect(
      [...avatarObjects.keys()].filter((key) => key.startsWith(prefix)),
    ).toEqual([prefix + replaced.body.photoVersion]);

    const updated = await http()
      .patch(petPath)
      .set('Authorization', owner.header)
      .send({ name: 'June', species: 'Cat', birthDate: null })
      .expect(200);
    expect(updated.body.photoVersion).toBe(replaced.body.photoVersion);
    const profile = await http()
      .get(profilePath)
      .set('Authorization', owner.header)
      .expect(200);
    expect(profile.body.pets).toContainEqual(updated.body);
  });

  it('keeps one default after concurrent address creation and protects private addresses', async () => {
    const add = `${profilePath}/addresses`;
    await http()
      .post(add)
      .set('Authorization', owner.header)
      .send({ ...home, line1: ' ' })
      .expect(400);
    const addresses = await Promise.all([
      http()
        .post(add)
        .set('Authorization', owner.header)
        .send(home)
        .expect(201),
      http()
        .post(add)
        .set('Authorization', owner.header)
        .send({ ...home, label: 'Work' })
        .expect(201),
    ]);
    expect(addresses.filter(({ body }) => body.isDefault)).toHaveLength(1);
    const target = addresses.find(({ body }) => !body.isDefault)!.body;
    const path = `${add}/${target.id}`;
    await http()
      .patch(path)
      .set('Authorization', other.header)
      .send(home)
      .expect(404);
    await http()
      .patch(`${path}/default`)
      .set('Authorization', other.header)
      .expect(404);
    await http()
      .patch(path)
      .set('Authorization', owner.header)
      .send({ ...home, label: target.label, line2: 'Unit 8' })
      .expect(200);
    await http()
      .patch(`${path}/default`)
      .set('Authorization', owner.header)
      .expect(204);

    const ownerData = await http()
      .get(profilePath)
      .set('Authorization', owner.header)
      .expect(200);
    expect(ownerData.body.addresses[0]).toMatchObject({
      id: target.id,
      isDefault: true,
      line2: 'Unit 8',
    });
    expect(ownerData.body.addresses[1].isDefault).toBe(false);
    const otherData = await http()
      .get(profilePath)
      .set('Authorization', other.header)
      .expect(200);
    expect(otherData.body.addresses).toEqual([]);
  });

  it('lists and paginates owned orders and hides another customer’s order details', async () => {
    const prefix = crypto.randomUUID();
    const items = [{ name: 'Paw balm', quantity: 1, lineTotalCents: 2250 }];
    const rows = await db()
      .insert(customerOrders)
      .values(
        Array.from({ length: 22 }, (_, index) => ({
          customerId: index < 21 ? owner.id : other.id,
          orderNumber: `${prefix}-${index}`,
          status: 'delivered' as const,
          totalCents: 2250,
          items,
          placedAt: new Date(Date.UTC(2026, 0, index + 1)),
        })),
      )
      .returning();
    const latest = rows[20]!;
    const foreign = rows[21]!;

    const profile = await http()
      .get(profilePath)
      .set('Authorization', owner.header)
      .expect(200);
    expect(
      profile.body.recentOrders.map(({ id }: { id: string }) => id),
    ).toEqual([latest.id, rows[19]!.id, rows[18]!.id]);
    const firstPage = await http()
      .get(ordersPath)
      .set('Authorization', owner.header)
      .expect(200);
    expect(firstPage.body.orders).toHaveLength(20);
    expect(firstPage.body.hasMore).toBe(true);
    const lastPage = await http()
      .get(`${ordersPath}?page=2`)
      .set('Authorization', owner.header)
      .expect(200);
    expect(lastPage.body.orders).toMatchObject([{ id: rows[0]!.id }]);
    expect(lastPage.body.hasMore).toBe(false);
    const detail = await http()
      .get(`${ordersPath}/${latest.id}`)
      .set('Authorization', owner.header)
      .expect(200);
    expect(detail.body).toMatchObject({
      orderNumber: latest.orderNumber,
      totalCents: 2250,
      items,
    });
    await http()
      .get(`${ordersPath}/${foreign.id}`)
      .set('Authorization', owner.header)
      .expect(404);
    await http()
      .get(`${ordersPath}/${latest.id}`)
      .set('Authorization', other.header)
      .expect(404);
    const otherOrders = await http()
      .get(ordersPath)
      .set('Authorization', other.header)
      .expect(200);
    expect(otherOrders.body.orders).toMatchObject([{ id: foreign.id }]);
    await http()
      .get(`${ordersPath}?page=-1`)
      .set('Authorization', owner.header)
      .expect(400);
  });
});
