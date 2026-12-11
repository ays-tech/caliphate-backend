import {
  BadRequestException, Body, Controller, Get, Param, Post, Put, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SkipThrottle } from '@nestjs/throttler';
import { SettingsService } from './settings.service';
import { UpdateSettingsDto, UPLOAD_KINDS, UploadKind } from './settings.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../common/enums/role.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { siteImageUploadOptions } from '../common/upload.config';

@Controller('settings')
export class SettingsController {
  constructor(private settings: SettingsService) {}

  // Public: the website reads branding, contact details and home page content.
  // Not throttled: the frontend server fetches it while rendering pages.
  @Get()
  @SkipThrottle()
  get() {
    return this.settings.get();
  }

  @Put()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  update(@Body() body: UpdateSettingsDto, @CurrentUser() user: any) {
    return this.settings.update(body, user.id);
  }

  // Upload an image; the returned URL is saved with the next PUT /settings
  @Post('upload/:kind')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  @UseInterceptors(FileInterceptor('file', siteImageUploadOptions))
  upload(@Param('kind') kind: string, @UploadedFile() file: Express.Multer.File) {
    if (!UPLOAD_KINDS.includes(kind as UploadKind)) throw new BadRequestException('Unknown image type');
    return this.settings.upload(kind as UploadKind, file);
  }
}
