import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { CartModule } from './cart/cart.module.js';
import { FavoritesModule } from './favorites/favorites.module.js';
import { CustomerProfileModule } from './customer-profile/customer-profile.module.js';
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
    CartModule,
    FavoritesModule,
    CustomerProfileModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
