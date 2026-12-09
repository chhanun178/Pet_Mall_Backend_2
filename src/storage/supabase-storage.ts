export interface RasterImage {
  buffer: Buffer;
  mimetype: string;
}

export function rasterImageExtension(
  { buffer, mimetype }: RasterImage,
  byteLimit: number,
): string | undefined {
  if (!buffer.length || buffer.length > byteLimit) return undefined;

  if (
    mimetype === 'image/jpeg' &&
    buffer.subarray(0, 3).toString('hex') === 'ffd8ff'
  ) {
    return 'jpg';
  }
  if (
    mimetype === 'image/png' &&
    buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
  ) {
    return 'png';
  }
  if (
    mimetype === 'image/webp' &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return undefined;
}

export function supabaseStorageUrl(): string | undefined {
  const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  if (!url || url.includes('[project-ref]')) return undefined;
  return `${url}/storage/v1/object`;
}

export async function fetchStorageObject(
  url: string,
  key: string,
  options: RequestInit,
): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set('apikey', key);
  if (key.startsWith('eyJ')) headers.set('Authorization', `Bearer ${key}`);

  return fetch(url, {
    ...options,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
}
