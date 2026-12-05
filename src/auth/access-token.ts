import jwt from 'jsonwebtoken';
import {
  JWT_AUDIENCE,
  JWT_ISSUER,
  jwtSecret,
} from '../security/security.config.js';
import type { AccessTokenPayload } from './auth.types.js';

/**
 * Verifies an access JWT (signature, algorithm, expiry, issuer, audience) and
 * returns its payload. Throws on any problem. Shared by the HTTP guard and the
 * WebSocket gateway so both enforce identical rules.
 */
export function verifyAccessToken(token: unknown): AccessTokenPayload & { exp?: number } {
  if (typeof token !== 'string' || !token || token.length > 4096) {
    throw new Error('Missing access token');
  }
  const payload = jwt.verify(token, jwtSecret('access'), {
    algorithms: ['HS256'],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  }) as AccessTokenPayload & { exp?: number };
  if (typeof payload.sub !== 'string' || !payload.role) {
    throw new Error('Malformed access token');
  }
  return payload;
}
