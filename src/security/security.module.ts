import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { GlobalRateLimitMiddleware } from './global-rate-limit.middleware.js';
import { OriginCheckMiddleware } from './origin-check.middleware.js';

@Module({
  providers: [GlobalRateLimitMiddleware, OriginCheckMiddleware],
})
export class SecurityModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(GlobalRateLimitMiddleware, OriginCheckMiddleware)
      .forRoutes('*path');
  }
}
