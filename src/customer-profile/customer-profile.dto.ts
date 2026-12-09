import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class ProfileDto {
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  fullName!: string;

  @Transform(trim)
  @IsOptional()
  @ValidateIf((_body, value: unknown) => value !== '')
  @IsString()
  @MinLength(7)
  @MaxLength(25)
  phone?: string;
}

export class PetDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  species!: string;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  breed?: string;

  @Transform(({ value }: { value: unknown }) => (value === '' ? null : value))
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'birthDate must use YYYY-MM-DD' })
  @IsDateString({ strict: true }, { message: 'birthDate must be a valid date' })
  birthDate?: string | null;
}

export class AddressDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  label!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  recipient!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  line1!: string;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(150)
  line2?: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  city!: string;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  region?: string;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  country!: string;
}

export class OrderPageDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  page = 1;
}
