import { Body, ConflictException, Controller, Get, Header, Put, Req, UseGuards } from '@nestjs/common';
import { IsNumber, Max, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsString, MaxLength, Min, ValidateNested, ArrayMaxSize } from 'class-validator';
import { Type } from 'class-transformer';
import { and, eq } from 'drizzle-orm';
import { DrizzleService } from '../database/drizzle.service.js';
import { shoppingStates } from '../database/schema.js';
import type { AccessTokenPayload } from './auth.types.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { RolesGuard } from './guards/roles.guard.js';
import { Roles } from './decorators/roles.decorator.js';

class ListingSummary {
  @IsString() @MaxLength(200) id!: string;
  @IsString() @MaxLength(300) name!: string;
  @IsString() @MaxLength(300) merchantId!: string;
  @IsString() @MaxLength(4096) image!: string;
  @IsInt() @Min(0) priceCents!: number;
  @IsIn(['unassigned', 'buster', 'luna', 'milo']) petId!: string;
}
class CartLine extends ListingSummary {
  @IsString() @MaxLength(4000) description!: string;
  @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) badges!: string[];
  @IsInt() @Min(1) @Max(10) quantity!: number;
}
class Favorite extends ListingSummary {
  @IsIn(['service', 'product']) kind!: string;
  @IsIn(['service', 'canine', 'feline', 'general']) category!: string;
  @IsString() @MaxLength(300) boutique!: string;
  @IsString() @MaxLength(4000) detail!: string;
  @IsIn(['in-stock', 'low-stock', 'out-of-stock', 'bookable']) availability!: string;
  @IsNumber() @Min(0) @Max(5) rating!: number;
  @IsInt() @Min(0) reviews!: number;
  @IsInt() @Min(0) savedOrder!: number;
}
class ShoppingData {
  @IsArray() @ArrayMaxSize(250) @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => CartLine) items!: CartLine[];
  @IsArray() @ArrayMaxSize(250) @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => CartLine) savedForLater!: CartLine[];
  @IsArray() @ArrayMaxSize(250) @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => Favorite) favorites!: Favorite[];
  @IsArray() @ArrayMaxSize(250) @IsString({ each: true }) followed!: string[];
  @IsIn(['courier', 'pickup']) fulfillment!: string;
  @IsString() @MaxLength(30) coupon!: string;
  @IsString() @MaxLength(300) notes!: string;
  @IsBoolean() privateWishlist!: boolean;
}
class SaveShoppingDto {
  @IsInt() @Min(0) revision!: number;
  @IsObject() @ValidateNested() @Type(() => ShoppingData) data!: ShoppingData;
}

@Controller('api/v1/customer/shopping')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CUSTOMER')
export class ShoppingController {
  private readonly memory = new Map<string, SaveShoppingDto>();
  constructor(private readonly drizzle: DrizzleService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Req() req: { user: AccessTokenPayload }) {
    const id = req.user.sub;
    const db = this.drizzle.db;
    const row = db
      ? (await db.select({ revision: shoppingStates.revision, data: shoppingStates.data })
          .from(shoppingStates).where(eq(shoppingStates.userId, id)))[0]
      : this.memory.get(id);
    return row ?? { revision: 0, data: null };
  }

  @Put()
  async save(@Req() req: { user: AccessTokenPayload }, @Body() body: SaveShoppingDto) {
    const userId = req.user.sub;
    const { revision, data } = body;
    const next = { revision: revision + 1, data };
    const db = this.drizzle.db;
    if (db) {
      const result = revision === 0
        ? await db.insert(shoppingStates).values({ userId, ...next }).onConflictDoNothing().returning({ revision: shoppingStates.revision })
        : await db.update(shoppingStates).set(next)
            .where(and(eq(shoppingStates.userId, userId), eq(shoppingStates.revision, revision)))
            .returning({ revision: shoppingStates.revision });
      if (result.length) return next;
    } else if ((this.memory.get(userId)?.revision ?? 0) === revision) {
      this.memory.set(userId, next);
      return next;
    }
    throw new ConflictException('Your shopping details changed. Refresh and retry.');
  }
}
