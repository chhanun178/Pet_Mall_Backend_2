import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import type { AccessTokenPayload } from '../auth/auth.types.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { RolesGuard } from '../auth/guards/roles.guard.js';
import type { RasterImage } from '../storage/supabase-storage.js';
import { CUSTOMER_PHOTO_LIMIT } from './customer-photo-storage.service.js';
import {
  AddressDto,
  OrderPageDto,
  PetDto,
  ProfileDto,
} from './customer-profile.dto.js';
import { CustomerProfileService } from './customer-profile.service.js';

type AuthedRequest = Request & { user: AccessTokenPayload };

const petPhotoUpload = FileInterceptor('photo', {
  limits: {
    fileSize: CUSTOMER_PHOTO_LIMIT + 1,
    files: 1,
    fields: 4,
    fieldSize: 1024,
  },
});

@Controller('api/v1/customer')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CUSTOMER')
export class CustomerProfileController {
  constructor(private readonly profiles: CustomerProfileService) {}

  @Get('profile')
  @Header('Cache-Control', 'no-store')
  get(@Req() req: AuthedRequest) {
    return this.profiles.get(req.user.sub);
  }

  @Patch('profile')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(
    FileInterceptor('avatar', {
      limits: {
        fileSize: CUSTOMER_PHOTO_LIMIT + 1,
        files: 1,
        fields: 2,
        fieldSize: 1024,
      },
    }),
  )
  update(
    @Req() req: AuthedRequest,
    @Body() dto: ProfileDto,
    @UploadedFile() avatar?: RasterImage,
  ) {
    return this.profiles.updateProfile(req.user.sub, dto, avatar);
  }

  @Get('profile/avatar')
  @Header('Cache-Control', 'private, no-store')
  async readAvatar(@Req() req: AuthedRequest) {
    const image = await this.profiles.readAvatar(req.user.sub);
    return new StreamableFile(image.buffer, { type: image.mimetype });
  }

  @Post('profile/pets')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(petPhotoUpload)
  createPet(
    @Req() req: AuthedRequest,
    @Body() dto: PetDto,
    @UploadedFile() photo?: RasterImage,
  ) {
    return this.profiles.createPet(req.user.sub, dto, photo);
  }

  @Patch('profile/pets/:id')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(petPhotoUpload)
  updatePet(
    @Req() req: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PetDto,
    @UploadedFile() photo?: RasterImage,
  ) {
    return this.profiles.updatePet(req.user.sub, id, dto, photo);
  }

  @Get('profile/pets/:id/photo')
  @Header('Cache-Control', 'private, no-store')
  async readPetPhoto(
    @Req() req: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const image = await this.profiles.readPetPhoto(req.user.sub, id);
    return new StreamableFile(image.buffer, { type: image.mimetype });
  }

  @Post('profile/addresses')
  @Header('Cache-Control', 'no-store')
  createAddress(@Req() req: AuthedRequest, @Body() dto: AddressDto) {
    return this.profiles.createAddress(req.user.sub, dto);
  }

  @Patch('profile/addresses/:id')
  @Header('Cache-Control', 'no-store')
  updateAddress(
    @Req() req: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddressDto,
  ) {
    return this.profiles.updateAddress(req.user.sub, id, dto);
  }

  @Patch('profile/addresses/:id/default')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  async setDefaultAddress(
    @Req() req: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.profiles.setDefaultAddress(req.user.sub, id);
  }

  @Get('orders')
  @Header('Cache-Control', 'no-store')
  getOrders(@Req() req: AuthedRequest, @Query() query: OrderPageDto) {
    return this.profiles.getOrders(req.user.sub, query.page);
  }

  @Get('orders/:id')
  @Header('Cache-Control', 'no-store')
  getOrder(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.profiles.getOrder(req.user.sub, id);
  }
}
