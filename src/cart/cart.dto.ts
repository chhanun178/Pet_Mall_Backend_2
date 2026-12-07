import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { CART_RULES, FULFILLMENTS, PET_IDS, type Fulfillment } from './cart.config.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;
// PostgreSQL text cannot contain a NUL character.
// oxlint-disable-next-line no-control-regex
const databaseText = /^[^\u0000]*$/u;

export class AddCartItemDto {
  @IsUUID()
  productId: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(CART_RULES.maxQuantityPerItem)
  quantity = 1;

  @IsOptional()
  @IsIn(PET_IDS)
  petId?: string;
}

export class AddCartItemsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AddCartItemDto)
  items: AddCartItemDto[];
}

export class UpdateCartItemDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(CART_RULES.maxQuantityPerItem)
  quantity?: number;

  @IsOptional()
  @IsIn(PET_IDS)
  petId?: string;

  @IsOptional()
  @IsBoolean()
  savedForLater?: boolean;
}

export class UpdateCartSettingsDto {
  @IsOptional()
  @IsIn(FULFILLMENTS)
  fulfillment?: Fulfillment;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(databaseText)
  @MaxLength(300)
  notes?: string;
}

export class ApplyCouponDto {
  @Transform(upper)
  @IsString()
  @Matches(/^[A-Z0-9_-]{3,30}$/, { message: 'Enter a valid coupon code.' })
  code: string;
}
