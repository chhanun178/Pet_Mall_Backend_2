import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, asc, desc, eq } from 'drizzle-orm';
import { DrizzleService } from '../database/drizzle.service.js';
import {
  customerAddresses,
  customerAvatars,
  customerOrders,
  customerPets,
  customerProfiles,
  users,
} from '../database/schema.js';
import type { RasterImage } from '../storage/supabase-storage.js';
import { CustomerPhotoStorageService } from './customer-photo-storage.service.js';
import type { AddressDto, PetDto, ProfileDto } from './customer-profile.dto.js';

const orderPageSize = 20;
const imageVersion = (key?: string | null) => key?.split('/').at(-1) ?? null;
const accountColumns = {
  fullName: customerProfiles.fullName,
  email: users.email,
  phone: users.phone,
  joinedAt: users.createdAt,
};
const petColumns = {
  id: customerPets.id,
  name: customerPets.name,
  species: customerPets.species,
  breed: customerPets.breed,
  birthDate: customerPets.birthDate,
  photoKey: customerPets.photoKey,
};
const addressColumns = {
  id: customerAddresses.id,
  label: customerAddresses.label,
  recipient: customerAddresses.recipient,
  line1: customerAddresses.line1,
  line2: customerAddresses.line2,
  city: customerAddresses.city,
  region: customerAddresses.region,
  postalCode: customerAddresses.postalCode,
  country: customerAddresses.country,
  isDefault: customerAddresses.isDefault,
};
const orderColumns = {
  id: customerOrders.id,
  orderNumber: customerOrders.orderNumber,
  status: customerOrders.status,
  totalCents: customerOrders.totalCents,
  placedAt: customerOrders.placedAt,
};

function addressValues(dto: AddressDto) {
  return {
    ...dto,
    line2: dto.line2 ?? '',
    region: dto.region ?? '',
    postalCode: dto.postalCode ?? '',
  };
}

function petValues(dto: PetDto) {
  if (
    dto.birthDate &&
    (dto.birthDate.startsWith('0000') ||
      dto.birthDate > new Date().toISOString().slice(0, 10))
  ) {
    throw new BadRequestException([
      'birthDate must be a valid date on or before today',
    ]);
  }
  return { ...dto, breed: dto.breed ?? '', birthDate: dto.birthDate ?? null };
}

type PetRecord = Omit<
  typeof customerPets.$inferSelect,
  'customerId' | 'createdAt'
>;

function publicPet({ photoKey, ...pet }: PetRecord) {
  return { ...pet, photoVersion: imageVersion(photoKey) };
}

function ownedPet(customerId: string, id: string) {
  return and(eq(customerPets.customerId, customerId), eq(customerPets.id, id));
}

@Injectable()
export class CustomerProfileService {
  private readonly logger = new Logger(CustomerProfileService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly photoStorage: CustomerPhotoStorageService,
  ) {}

  private get db() {
    if (!this.drizzle.db) {
      throw new ServiceUnavailableException('Profile storage is unavailable.');
    }
    return this.drizzle.db;
  }

  async get(customerId: string) {
    const db = this.db;
    const [row] = await db
      .select({ ...accountColumns, avatarKey: customerAvatars.objectKey })
      .from(customerProfiles)
      .innerJoin(users, eq(users.id, customerProfiles.userId))
      .leftJoin(
        customerAvatars,
        eq(customerAvatars.customerId, customerProfiles.userId),
      )
      .where(eq(customerProfiles.userId, customerId));
    if (!row) throw new NotFoundException('Profile not found');
    const { avatarKey, ...profile } = row;

    const [pets, addresses, recentOrders] = await Promise.all([
      db
        .select(petColumns)
        .from(customerPets)
        .where(eq(customerPets.customerId, customerId))
        .orderBy(asc(customerPets.createdAt), asc(customerPets.id)),
      db
        .select(addressColumns)
        .from(customerAddresses)
        .where(eq(customerAddresses.customerId, customerId))
        .orderBy(
          desc(customerAddresses.isDefault),
          asc(customerAddresses.createdAt),
          asc(customerAddresses.id),
        ),
      this.listOrders(customerId, 3, 0),
    ]);
    return {
      profile: { ...profile, avatarVersion: imageVersion(avatarKey) },
      pets: pets.map(publicPet),
      addresses,
      recentOrders,
    };
  }

  async updateProfile(
    customerId: string,
    dto: ProfileDto,
    avatar?: RasterImage,
  ) {
    const db = this.db;
    const uploadedKey =
      avatar && (await this.photoStorage.upload(customerId, avatar));
    let replacedKey: string | undefined;

    try {
      const details = await db.transaction(async (tx) => {
        const [account] = await tx
          .update(users)
          .set({
            phone: dto.phone === undefined ? undefined : dto.phone || null,
            updatedAt: new Date(),
          })
          .where(and(eq(users.id, customerId), eq(users.role, 'CUSTOMER')))
          .returning({
            email: users.email,
            phone: users.phone,
            joinedAt: users.createdAt,
          });
        if (!account) throw new NotFoundException('Profile not found');

        const [profile] = await tx
          .update(customerProfiles)
          .set({ fullName: dto.fullName })
          .where(eq(customerProfiles.userId, customerId))
          .returning({ fullName: customerProfiles.fullName });
        if (!profile) throw new NotFoundException('Profile not found');
        // Updating the customer row serializes replacements for this account.
        const [currentAvatar] = await tx
          .select({ key: customerAvatars.objectKey })
          .from(customerAvatars)
          .where(eq(customerAvatars.customerId, customerId));
        if (uploadedKey) {
          replacedKey = currentAvatar?.key;
          await tx
            .insert(customerAvatars)
            .values({ customerId, objectKey: uploadedKey })
            .onConflictDoUpdate({
              target: customerAvatars.customerId,
              set: { objectKey: uploadedKey },
            });
        }
        return {
          ...account,
          ...profile,
          avatarVersion: imageVersion(uploadedKey ?? currentAvatar?.key),
        };
      });
      if (replacedKey) await this.removePhoto(replacedKey);
      return details;
    } catch (error) {
      await this.discardUnusedUpload(uploadedKey, () =>
        this.findAvatarKey(customerId),
      );
      throw error;
    }
  }

  async readAvatar(customerId: string) {
    const key = await this.findAvatarKey(customerId);
    if (!key) throw new NotFoundException('Profile photo not found.');
    return this.photoStorage.read(key);
  }

  private async findAvatarKey(customerId: string) {
    const [avatar] = await this.db
      .select({ key: customerAvatars.objectKey })
      .from(customerAvatars)
      .where(eq(customerAvatars.customerId, customerId));
    return avatar?.key;
  }

  private async removePhoto(key: string) {
    try {
      await this.photoStorage.remove(key);
    } catch {
      this.logger.warn('Could not clean up an unused customer photo.');
    }
  }

  private async discardUnusedUpload(
    key: string | undefined,
    findCurrentKey: () => Promise<string | null | undefined>,
  ) {
    if (!key) return;
    // A lost commit response can leave the upload referenced by the record.
    try {
      if ((await findCurrentKey()) !== key) await this.removePhoto(key);
    } catch {
      this.logger.warn(
        'Could not check whether a customer photo upload is in use.',
      );
    }
  }

  async createPet(customerId: string, dto: PetDto, photo?: RasterImage) {
    const db = this.db;
    const values = petValues(dto);
    const id = randomUUID();
    const photoKey =
      photo && (await this.photoStorage.upload(customerId, photo, id));
    try {
      const [pet] = await db
        .insert(customerPets)
        .values({ id, customerId, ...values, photoKey })
        .returning(petColumns);
      return publicPet(pet);
    } catch (error) {
      await this.discardUnusedUpload(
        photoKey,
        async () => (await this.findPetPhoto(customerId, id))?.key,
      );
      throw error;
    }
  }

  async updatePet(
    customerId: string,
    id: string,
    dto: PetDto,
    photo?: RasterImage,
  ) {
    const db = this.db;
    const values = petValues(dto);
    const owned = ownedPet(customerId, id);
    if (!photo) {
      const [pet] = await db
        .update(customerPets)
        .set(values)
        .where(owned)
        .returning(petColumns);
      if (!pet) throw new NotFoundException('Pet not found');
      return publicPet(pet);
    }

    if (!(await this.findPetPhoto(customerId, id)))
      throw new NotFoundException('Pet not found');
    const photoKey = await this.photoStorage.upload(customerId, photo, id);
    try {
      const { pet, replacedKey } = await db.transaction(async (tx) => {
        const [current] = await tx
          .select({ key: customerPets.photoKey })
          .from(customerPets)
          .where(owned)
          .for('update');
        if (!current) throw new NotFoundException('Pet not found');
        const [pet] = await tx
          .update(customerPets)
          .set({ ...values, photoKey })
          .where(owned)
          .returning(petColumns);
        return { pet, replacedKey: current.key };
      });
      if (replacedKey) await this.removePhoto(replacedKey);
      return publicPet(pet);
    } catch (error) {
      await this.discardUnusedUpload(
        photoKey,
        async () => (await this.findPetPhoto(customerId, id))?.key,
      );
      throw error;
    }
  }

  async readPetPhoto(customerId: string, id: string) {
    const photo = await this.findPetPhoto(customerId, id);
    if (!photo?.key) throw new NotFoundException('Pet photo not found.');
    return this.photoStorage.read(photo.key);
  }

  private async findPetPhoto(customerId: string, id: string) {
    const [photo] = await this.db
      .select({ key: customerPets.photoKey })
      .from(customerPets)
      .where(ownedPet(customerId, id));
    return photo;
  }

  async createAddress(customerId: string, dto: AddressDto) {
    return this.db.transaction(async (tx) => {
      // Serialize creation and default changes for this customer.
      const [owner] = await tx
        .select({ id: customerProfiles.userId })
        .from(customerProfiles)
        .where(eq(customerProfiles.userId, customerId))
        .for('update');
      if (!owner) throw new NotFoundException('Profile not found');

      const [currentDefault] = await tx
        .select({ id: customerAddresses.id })
        .from(customerAddresses)
        .where(
          and(
            eq(customerAddresses.customerId, customerId),
            eq(customerAddresses.isDefault, true),
          ),
        );
      const [address] = await tx
        .insert(customerAddresses)
        .values({
          customerId,
          ...addressValues(dto),
          isDefault: !currentDefault,
        })
        .returning(addressColumns);
      return address;
    });
  }

  async updateAddress(customerId: string, id: string, dto: AddressDto) {
    const [address] = await this.db
      .update(customerAddresses)
      .set(addressValues(dto))
      .where(
        and(
          eq(customerAddresses.customerId, customerId),
          eq(customerAddresses.id, id),
        ),
      )
      .returning(addressColumns);
    if (!address) throw new NotFoundException('Address not found');
    return address;
  }

  async setDefaultAddress(customerId: string, id: string) {
    await this.db.transaction(async (tx) => {
      await tx
        .select({ id: customerProfiles.userId })
        .from(customerProfiles)
        .where(eq(customerProfiles.userId, customerId))
        .for('update');

      const owned = and(
        eq(customerAddresses.customerId, customerId),
        eq(customerAddresses.id, id),
      );
      const [address] = await tx
        .select({ id: customerAddresses.id })
        .from(customerAddresses)
        .where(owned);
      if (!address) throw new NotFoundException('Address not found');

      await tx
        .update(customerAddresses)
        .set({ isDefault: false })
        .where(
          and(
            eq(customerAddresses.customerId, customerId),
            eq(customerAddresses.isDefault, true),
          ),
        );
      await tx.update(customerAddresses).set({ isDefault: true }).where(owned);
    });
  }

  private listOrders(customerId: string, limit: number, offset: number) {
    return this.db
      .select(orderColumns)
      .from(customerOrders)
      .where(eq(customerOrders.customerId, customerId))
      .orderBy(desc(customerOrders.placedAt), desc(customerOrders.id))
      .limit(limit)
      .offset(offset);
  }

  async getOrders(customerId: string, page: number) {
    const rows = await this.listOrders(
      customerId,
      orderPageSize + 1,
      (page - 1) * orderPageSize,
    );
    return {
      orders: rows.slice(0, orderPageSize),
      hasMore: rows.length > orderPageSize,
    };
  }

  async getOrder(customerId: string, id: string) {
    const [order] = await this.db
      .select({ ...orderColumns, items: customerOrders.items })
      .from(customerOrders)
      .where(
        and(
          eq(customerOrders.customerId, customerId),
          eq(customerOrders.id, id),
        ),
      );
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }
}
