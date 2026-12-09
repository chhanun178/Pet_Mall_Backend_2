import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  fetchStorageObject,
  rasterImageExtension,
  supabaseStorageUrl,
  type RasterImage,
} from '../storage/supabase-storage.js';

const BUCKET = 'customer-avatars';
export const CUSTOMER_PHOTO_LIMIT = 2 * 1024 * 1024;

@Injectable()
export class CustomerPhotoStorageService {
  async upload(
    customerId: string,
    image: RasterImage,
    petId?: string,
  ): Promise<string> {
    const photoLabel = petId ? 'Pet' : 'Profile';
    if (image.buffer.length > CUSTOMER_PHOTO_LIMIT) {
      throw new PayloadTooLargeException(
        `${photoLabel} photos must be 2 MB or smaller.`,
      );
    }
    const extension = rasterImageExtension(image, CUSTOMER_PHOTO_LIMIT);
    if (!extension) {
      throw new BadRequestException([
        `${petId ? 'photo' : 'avatar'} must be a valid JPEG, PNG, or WebP image up to 2 MB.`,
      ]);
    }

    const folder = petId ? `${customerId}/pets/${petId}` : customerId;
    const key = `${folder}/${randomUUID()}.${extension}`;
    const response = await this.request(`${BUCKET}/${key}`, {
      method: 'POST',
      headers: { 'Content-Type': image.mimetype },
      body: new Uint8Array(image.buffer),
    });
    await response.body?.cancel().catch(() => undefined);
    return key;
  }

  async read(key: string) {
    // The key is generated on upload and retrieved from the caller's own row.
    const response = await this.request(`authenticated/${BUCKET}/${key}`, {
      method: 'GET',
    });
    const bytes = await response.arrayBuffer().catch(() => {
      throw new ServiceUnavailableException('The photo could not be loaded.');
    });
    const image = {
      buffer: Buffer.from(bytes),
      mimetype: response.headers.get('content-type') ?? '',
    };
    if (!rasterImageExtension(image, CUSTOMER_PHOTO_LIMIT)) {
      throw new ServiceUnavailableException('The photo could not be loaded.');
    }
    return image;
  }

  async remove(key: string): Promise<void> {
    const response = await this.request(BUCKET, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: [key] }),
    });
    await response.body?.cancel().catch(() => undefined);
  }

  private async request(path: string, options: RequestInit): Promise<Response> {
    const url = supabaseStorageUrl();
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (!url || !key) {
      throw new ServiceUnavailableException('Photo storage is not configured.');
    }

    let response: Response;
    try {
      response = await fetchStorageObject(`${url}/${path}`, key, options);
    } catch {
      throw new ServiceUnavailableException(
        'Photo storage is unavailable. Try again.',
      );
    }
    if (response.ok) return response;

    await response.body?.cancel().catch(() => undefined);
    if (options.method === 'GET' && response.status === 404) {
      throw new NotFoundException('Photo not found.');
    }
    throw new ServiceUnavailableException(
      'Photo storage is unavailable. Try again.',
    );
  }
}
