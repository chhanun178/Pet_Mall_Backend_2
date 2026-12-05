import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { allowedOrigins } from './security.config.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence in depth for cookie-authenticated endpoints (refresh, logout).
 * Browsers always send Origin on cross-site state-changing requests, so any
 * Origin outside the allowlist is rejected. Requests without Origin (curl,
 * server-to-server, tests) carry no ambient browser cookies and pass through.
 */
@Injectable()
export class OriginCheckMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    if (SAFE_METHODS.has(req.method)) return next();

    const origin = req.headers.origin;
    if (!origin) return next();

    if (allowedOrigins().includes(origin.replace(/\/+$/, ''))) return next();

    res.status(403).json({
      statusCode: 403,
      message: 'Cross-origin request blocked',
      error: 'Forbidden',
    });
  }
}
