import { Transform, Type } from 'class-transformer';
import {
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const MESSAGE_MAX_LENGTH = 2000;

// Control characters (except tab/newline) and Unicode bidi overrides are
// stripped: they enable invisible text and filename/URL spoofing in chat.
const UNSAFE_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g;

export const sanitizeMessageBody = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .replace(/\r\n?/g, '\n')
        .replace(UNSAFE_CHARS, '')
        .replace(/\n{4,}/g, '\n\n\n')
        .trim()
    : value;

export class SendMessageDto {
  @Transform(sanitizeMessageBody)
  @IsString()
  @MinLength(1, { message: 'Message cannot be empty' })
  @MaxLength(MESSAGE_MAX_LENGTH, {
    message: `Message must be ${MESSAGE_MAX_LENGTH} characters or fewer`,
  })
  body!: string;
}

export class StartConversationDto {
  @IsUUID()
  productId!: string;

  @IsOptional()
  @Transform(sanitizeMessageBody)
  @IsString()
  @MinLength(1, { message: 'Message cannot be empty' })
  @MaxLength(MESSAGE_MAX_LENGTH, {
    message: `Message must be ${MESSAGE_MAX_LENGTH} characters or fewer`,
  })
  body?: string;
}

export class MessageQueryDto {
  /** Return messages created at or after this instant (polling). */
  @IsOptional()
  @IsISO8601({ strict: true })
  after?: string;

  /** Return messages created strictly before this instant (older history). */
  @IsOptional()
  @IsISO8601({ strict: true })
  before?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
