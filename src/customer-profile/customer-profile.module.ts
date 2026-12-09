import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CustomerPhotoStorageService } from './customer-photo-storage.service.js';
import { CustomerProfileController } from './customer-profile.controller.js';
import { CustomerProfileService } from './customer-profile.service.js';

@Module({
  imports: [AuthModule],
  controllers: [CustomerProfileController],
  providers: [CustomerProfileService, CustomerPhotoStorageService],
})
export class CustomerProfileModule {}
