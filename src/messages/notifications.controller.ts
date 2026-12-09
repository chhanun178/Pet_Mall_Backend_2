import { Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import type { Request } from 'express';
import type { AccessTokenPayload } from '../auth/auth.types.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { RolesGuard } from '../auth/guards/roles.guard.js';
import { MessagesService } from './messages.service.js';

type AccountRequest = Request & { user: AccessTokenPayload };

class NotificationsQuery {
  @IsOptional()
  @IsIn(['all', 'unread'])
  filter?: 'all' | 'unread';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  offset?: number;
}

@Controller('api/v1/notifications')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CUSTOMER', 'VENDOR')
export class NotificationsController {
  constructor(private readonly messages: MessagesService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Req() req: AccountRequest, @Query() query: NotificationsQuery) {
    return this.messages.listNotifications(req.user, query.filter === 'unread', query.offset ?? 0);
  }

  @Post(':conversationId/read')
  @HttpCode(200)
  read(@Req() req: AccountRequest, @Param('conversationId', ParseUUIDPipe) id: string) {
    return this.messages.markRead(req.user, id);
  }
}
