import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { DrizzleModule } from './database/drizzle.module.js';
import { MessagesModule } from './messages/messages.module.js';
import { ProductsModule } from './products/products.module.js';
import { SecurityModule } from './security/security.module.js';

@Module({
  imports: [
    SecurityModule,
    DrizzleModule,
    AuthModule,
    ProductsModule,
    MessagesModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
