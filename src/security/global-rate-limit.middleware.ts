import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

const WINDOW_MS = 60_000;

/**
 * Coarse per-IP request ceiling for the whole API (fixed one-minute window),
 * protecting against scraping and request floods. Route-specific limits
 * (login, OTP, messaging) still apply on top of this.
 *
 * Memory-only: with several API instances, put a shared limiter (gateway, CDN
 * or Redis) in front as well.
 */
@Injectable()
export class GlobalRateLimitMiddleware implements NestMiddleware {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly limit = Math.max(
    10,
    Number(process.env.GLOBAL_RATE_LIMIT_PER_MINUTE) || 600,
  );

  use(req: Request, res: Response, next: NextFunction): void {
    const now = Date.now();
    const key = String(req.ip || req.socket?.remoteAddress || 'unknown');
    let entry = this.windows.get(key);

    if (!entry || now - entry.start >= WINDOW_MS) {
      entry = { start: now, count: 0 };
      this.windows.set(key, entry);
    }
    entry.count += 1;

    if (this.windows.size > 10_000) this.prune(now);

    if (entry.count > this.limit) {
      const retryAfter = Math.ceil((entry.start + WINDOW_MS - now) / 1000);
      res.setHeader('Retry-After', String(Math.max(1, retryAfter)));
      res.status(429).json({
        statusCode: 429,
        message: 'Too many requests. Please slow down.',
        error: 'Too Many Requests',
      });
      return;
    }
    next();
  }

  private prune(now: number): void {
    for (const [key, entry] of this.windows) {
      if (now - entry.start >= WINDOW_MS) this.windows.delete(key);
    }
  }
}
