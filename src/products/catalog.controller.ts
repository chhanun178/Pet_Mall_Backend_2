import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import { PublicProductQueryDto } from './product.dto.js';
import { ProductsService } from './products.service.js';

@Controller('api/v1/products')
export class CatalogController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Query() query: PublicProductQueryDto) {
    return this.products.listPublic(query);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.products.getPublic(id);
  }
}
