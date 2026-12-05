import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CatalogController } from './catalog.controller.js';
import { ProductStorageService } from './product-storage.service.js';
import { ProductsController } from './products.controller.js';
import { ProductsService } from './products.service.js';

@Module({
  imports: [AuthModule],
  controllers: [ProductsController, CatalogController],
  providers: [ProductsService, ProductStorageService],
  exports: [ProductsService],
})
export class ProductsModule {}
