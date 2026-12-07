import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
  AddCartItemDto,
  AddCartItemsDto,
  ApplyCouponDto,
  UpdateCartItemDto,
  UpdateCartSettingsDto,
} from './cart.dto.js';
import { CartService, pricingRules } from './cart.service.js';

type AuthedRequest = Request & { user: AccessTokenPayload };

/** Public pricing rules so guests see the same fees the server will charge. */
@Controller('api/v1/shopping/pricing')
export class CartPricingController {
  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  get() {
    return pricingRules();
  }
}

/**
 * The signed-in customer's own cart. The customer id always comes from the
 * verified access token, never from the URL or body. Every response is the
 * full recalculated cart, so the client never computes money.
 */
@Controller('api/v1/customer/cart')
@UseGuards(JwtAuthGuard, RolesGuard, AuthRateLimitGuard)
@Roles('CUSTOMER')
export class CartController {
  constructor(private readonly cart: CartService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(@Req() req: AuthedRequest) {
    return this.cart.getCart(req.user.sub);
  }

  @Patch()
  @Header('Cache-Control', 'no-store')
  @RateLimit(60, 60)
  updateSettings(@Req() req: AuthedRequest, @Body() dto: UpdateCartSettingsDto) {
    return this.cart.updateSettings(req.user.sub, dto);
  }

  @Delete()
  @Header('Cache-Control', 'no-store')
  @RateLimit(30, 60)
  clear(@Req() req: AuthedRequest) {
    return this.cart.clear(req.user.sub);
  }

  @Post('items')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RateLimit(120, 60)
  addItem(@Req() req: AuthedRequest, @Body() dto: AddCartItemDto) {
    return this.cart.addItem(req.user.sub, dto);
  }

  @Post('items/batch')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RateLimit(20, 60)
  addItems(@Req() req: AuthedRequest, @Body() dto: AddCartItemsDto) {
    return this.cart.addItems(req.user.sub, dto);
  }

  @Patch('items/:productId')
  @Header('Cache-Control', 'no-store')
  @RateLimit(120, 60)
  updateItem(
    @Req() req: AuthedRequest,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: UpdateCartItemDto,
  ) {
    return this.cart.updateItem(req.user.sub, productId, dto);
  }

  @Delete('items/:productId')
  @Header('Cache-Control', 'no-store')
  @RateLimit(120, 60)
  removeItem(
    @Req() req: AuthedRequest,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.cart.removeItem(req.user.sub, productId);
  }

  @Post('coupon')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  // Low limit: coupon codes must not be guessable by brute force.
  @RateLimit(10, 60)
  applyCoupon(@Req() req: AuthedRequest, @Body() dto: ApplyCouponDto) {
    return this.cart.applyCoupon(req.user.sub, dto);
  }

  @Delete('coupon')
  @Header('Cache-Control', 'no-store')
  @RateLimit(30, 60)
  removeCoupon(@Req() req: AuthedRequest) {
    return this.cart.removeCoupon(req.user.sub);
  }
}
