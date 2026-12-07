import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsUUID } from 'class-validator';

const commaList = ({ value }: { value: unknown }) => {
  const raw = Array.isArray(value) ? value.join(',') : value;
  return typeof raw === 'string'
    ? raw.split(',').map((id) => id.trim()).filter(Boolean)
    : raw;
};

/** GET /favorites/status?productIds=<uuid>,<uuid> */
export class FavoriteStatusQueryDto {
  @Transform(commaList)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  productIds: string[];
}
