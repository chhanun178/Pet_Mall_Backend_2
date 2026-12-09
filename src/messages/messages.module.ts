import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ProductsModule } from '../products/products.module.js';
import { NotificationsController } from './notifications.controller.js';
import { MessagesController } from './messages.controller.js';
import { MessagesGateway } from './messages.gateway.js';
import { MessagesRealtime } from './messages.realtime.js';
import { MessagesRepository } from './messages.repository.js';
import { MessagesService } from './messages.service.js';

@Module({
  imports: [AuthModule, ProductsModule],
  controllers: [MessagesController, NotificationsController],
  providers: [MessagesRepository, MessagesService, MessagesRealtime, MessagesGateway],
})
export class MessagesModule {}
