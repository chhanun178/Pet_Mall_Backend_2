import { existsSync } from 'node:fs';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createObserveModule } from '@nestjs/observe';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { allowedOrigins, isProduction } from './security/security.config.js';

function createApp() {
  const appKey = process.env.OBSERVE_APP_KEY?.trim();
  const appSecret = process.env.OBSERVE_APP_SECRET?.trim();
  if (!appKey || !appSecret) {
    return NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  }

  const { ObserveModule, ObserveInstrument } = createObserveModule();
  return NestFactory.create<NestExpressApplication>(
    {
      module: AppModule,
      imports: [ObserveModule.forRoot({ appKey, appSecret, serviceId: 'pet_mall_backend' })],
    },
    { instrument: ObserveInstrument, bodyParser: false },
  );
}

async function bootstrap() {
  if (existsSync('.env')) {
    process.loadEnvFile('.env');
  }

  const app = await createApp();
  const server = app.getHttpAdapter().getInstance() as {
    set(setting: string, value: unknown): void;
  };

  // Behind a load balancer / reverse proxy, set TRUST_PROXY (e.g. "1") so
  // req.ip is the real client and per-IP rate limits work.
  const trustProxy = process.env.TRUST_PROXY?.trim();
  if (trustProxy) {
    server.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
  }

  app.use(
    helmet({
      // JSON API: nothing here should ever render, frame, or load sub-resources.
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-site' },
      referrerPolicy: { policy: 'no-referrer' },
      strictTransportSecurity: isProduction()
        ? { maxAge: 63072000, includeSubDomains: true, preload: true }
        : false,
    }),
  );
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '100kb' });
  app.useBodyParser('urlencoded', { limit: '100kb', extended: false });

  const origins = allowedOrigins();
  app.enableCors({
    origin: (origin, callback) => {
      // Non-browser clients send no Origin; browsers must match the allowlist.
      callback(null, !origin || origins.includes(origin.replace(/\/+$/, '')));
    },
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  });
  app.enableShutdownHooks();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  await app.listen(process.env.PORT ?? 4000);
}
await bootstrap();
