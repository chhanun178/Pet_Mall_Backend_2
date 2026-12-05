/**
 * Central security configuration shared by main.ts, guards and middleware.
 */

const DEV_FRONTEND = 'http://localhost:3000';

export const isProduction = () => process.env.NODE_ENV === 'production';

/** Browser origins allowed to call the API with credentials (comma separated). */
export function allowedOrigins(): string[] {
  const raw = process.env.FRONTEND_URL || DEV_FRONTEND;
  return raw
    .split(',')
    .map((value) => value.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

/** First configured frontend origin; used for OAuth redirects. */
export function primaryFrontendUrl(): string {
  return allowedOrigins()[0] ?? DEV_FRONTEND;
}

export const JWT_ISSUER = 'pet-mall-api';
export const JWT_AUDIENCE = 'pet-mall-web';

const MIN_SECRET_LENGTH = 32;

/**
 * Returns a JWT secret from the environment. Production refuses to start with
 * a missing, placeholder, or short secret; development falls back to a
 * clearly-labelled local value.
 */
export function jwtSecret(kind: 'access' | 'refresh'): string {
  const envName = kind === 'access' ? 'JWT_ACCESS_SECRET' : 'JWT_REFRESH_SECRET';
  const secret = process.env[envName]?.trim();
  const configured = Boolean(secret && !secret.includes('replace-with-'));

  if (isProduction()) {
    if (!configured || secret!.length < MIN_SECRET_LENGTH) {
      throw new Error(
        `${envName} must be set to a random value of at least ${MIN_SECRET_LENGTH} characters in production`,
      );
    }
    return secret!;
  }
  return configured ? secret! : `dev-pet-mall-${kind}-secret-change-me`;
}

/** SameSite policy for auth cookies. Use "none" only when the web app and API are on different sites. */
export function cookieSameSite(): 'lax' | 'strict' | 'none' {
  const value = process.env.COOKIE_SAMESITE?.trim().toLowerCase();
  return value === 'strict' || value === 'none' ? value : 'lax';
}

export function secureCookies(): boolean {
  return isProduction() || cookieSameSite() === 'none';
}
