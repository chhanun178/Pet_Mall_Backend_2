import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  fetchStorageObject,
  rasterImageExtension,
  supabaseStorageUrl,
  type RasterImage,
} from '../storage/supabase-storage.js';

const BUCKET = 'product-images';
export const PRODUCT_IMAGE_LIMIT = 5 * 1024 * 1024;

export type ProductImage = RasterImage;

@Injectable()
export class ProductStorageService {
  private readonly memoryImages = new Map<string, string>();

  private get configuredUrl(): string | null {
    return supabaseStorageUrl() ?? null;
  }

  private get configuredKey(): string | null {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    return key || null;
  }

  private get isConfigured(): boolean {
    return Boolean(this.configuredUrl && this.configuredKey);
  }

  private get baseUrl() {
    const url = this.configuredUrl;
    if (!url)
      throw new ServiceUnavailableException(
        'Product image storage is not configured.',
      );
    return url;
  }

  publicUrl(path: string): string {
    if (
      path.startsWith('http://') ||
      path.startsWith('https://') ||
      path.startsWith('data:')
    ) {
      return path;
    }
    const localDataUrl = this.memoryImages.get(path);
    if (localDataUrl) return localDataUrl;
    if (!this.configuredUrl) return path;
    return `${this.baseUrl}/public/${BUCKET}/${path}`;
  }

  async upload(
    vendorId: string,
    { buffer, mimetype }: ProductImage,
  ): Promise<string> {
    const extension = rasterImageExtension(
      { buffer, mimetype },
      PRODUCT_IMAGE_LIMIT,
    );
    if (!extension) {
      throw new BadRequestException(
        'Upload a valid JPEG, PNG, or WebP image up to 5 MB.',
      );
    }
    const path = `${vendorId}/${randomUUID()}.${extension}`;
    if (!this.isConfigured) {
      this.memoryImages.set(
        path,
        `data:${mimetype};base64,${buffer.toString('base64')}`,
      );
      return path;
    }
    await this.request(`${this.baseUrl}/${BUCKET}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': mimetype, 'Cache-Control': 'max-age=3600' },
      body: new Uint8Array(buffer),
    });
    return path;
  }

  async remove(path: string): Promise<void> {
    if (this.memoryImages.delete(path) || !this.isConfigured) {
      return;
    }
    await this.request(`${this.baseUrl}/${BUCKET}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: [path] }),
    });
  }

  private async request(url: string, options: RequestInit): Promise<void> {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (!key)
      throw new ServiceUnavailableException(
        'Product image storage is not configured.',
      );

    let response: Response;
    try {
      response = await fetchStorageObject(url, key, options);
    } catch {
      throw new ServiceUnavailableException(
        'Product image storage is unavailable. Try again.',
      );
    }

    void response.body?.cancel().catch(() => undefined);
    if (!response.ok) {
      throw new ServiceUnavailableException(
        'Product image storage is unavailable. Try again.',
      );
    }
  }
}
