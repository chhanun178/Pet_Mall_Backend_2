import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ProductsModule } from '../products/products.module.js';
import { CartController, CartPricingController } from './cart.controller.js';
import { CartRepository } from './cart.repository.js';
import { CartService } from './cart.service.js';

@Module({
  imports: [AuthModule, ProductsModule],
  controllers: [CartController, CartPricingController],
  providers: [CartRepository, CartService],
})
export class CartModule {}
