import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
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
import { FavoriteStatusQueryDto } from './favorites.dto.js';
import { FavoritesService } from './favorites.service.js';

type AuthedRequest = Request & { user: AccessTokenPayload };

/** The signed-in customer's own favorite products (customer id from the token only). */
@Controller('api/v1/customer/favorites')
@UseGuards(JwtAuthGuard, RolesGuard, AuthRateLimitGuard)
@Roles('CUSTOMER')
export class FavoritesController {
  constructor(private readonly favorites: FavoritesService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Req() req: AuthedRequest) {
    return this.favorites.list(req.user.sub);
  }

  /** Just the saved product ids, for heart icons and header counts. */
  @Get('ids')
  @Header('Cache-Control', 'no-store')
  ids(@Req() req: AuthedRequest) {
    return this.favorites.ids(req.user.sub);
  }

  /** Batch check: ?productIds=<uuid>,<uuid> (max 100). */
  @Get('status')
  @Header('Cache-Control', 'no-store')
  status(@Req() req: AuthedRequest, @Query() query: FavoriteStatusQueryDto) {
    return this.favorites.status(req.user.sub, query.productIds);
  }

  @Get(':productId')
  @Header('Cache-Control', 'no-store')
  isFavorite(
    @Req() req: AuthedRequest,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.favorites.isFavorite(req.user.sub, productId);
  }

  /** Idempotent add. */
  @Put(':productId')
  @Header('Cache-Control', 'no-store')
  @RateLimit(120, 60)
  add(@Req() req: AuthedRequest, @Param('productId', ParseUUIDPipe) productId: string) {
    return this.favorites.add(req.user.sub, productId);
  }

  /** Idempotent remove. */
  @Delete(':productId')
  @Header('Cache-Control', 'no-store')
  @RateLimit(120, 60)
  remove(@Req() req: AuthedRequest, @Param('productId', ParseUUIDPipe) productId: string) {
    return this.favorites.remove(req.user.sub, productId);
  }

  @Post(':productId/toggle')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RateLimit(120, 60)
  toggle(@Req() req: AuthedRequest, @Param('productId', ParseUUIDPipe) productId: string) {
    return this.favorites.toggle(req.user.sub, productId);
  }
}
