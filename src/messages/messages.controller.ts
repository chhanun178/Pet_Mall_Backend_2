import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AccessTokenPayload } from '../auth/auth.types.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { AuthRateLimitGuard, RateLimit } from '../auth/guards/rate-limit.guard.js';
import { RolesGuard } from '../auth/guards/roles.guard.js';
import {
  MessageQueryDto,
  SendMessageDto,
  StartConversationDto,
} from './messages.dto.js';
import { MessagesService } from './messages.service.js';

type AuthedRequest = Request & { user: AccessTokenPayload };

@Controller('api/v1/messages')
@UseGuards(JwtAuthGuard, RolesGuard, AuthRateLimitGuard)
@Roles('CUSTOMER', 'VENDOR')
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Get('conversations')
  @Header('Cache-Control', 'no-store')
  list(@Req() req: AuthedRequest) {
    return this.messages.listConversations(req.user);
  }

  @Post('conversations')
  @RateLimit(10, 60)
  start(@Req() req: AuthedRequest, @Body() dto: StartConversationDto) {
    return this.messages.startConversation(req.user, dto);
  }

  @Get('unread-count')
  @Header('Cache-Control', 'no-store')
  unread(@Req() req: AuthedRequest) {
    return this.messages.unreadCount(req.user);
  }

  @Get('conversations/:id/messages')
  @Header('Cache-Control', 'no-store')
  history(
    @Req() req: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: MessageQueryDto,
  ) {
    return this.messages.listMessages(req.user, id, query);
  }

  @Post('conversations/:id/messages')
  @RateLimit(30, 60)
  send(
    @Req() req: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendMessageDto,
  ) {
    return this.messages.sendMessage(req.user, id, dto);
  }

  @Post('conversations/:id/read')
  @HttpCode(HttpStatus.OK)
  @RateLimit(120, 60)
  read(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.messages.markRead(req.user, id);
  }
}
