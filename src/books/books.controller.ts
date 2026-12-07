import {
  Controller, Get, Post, Patch, Delete,
  Body, Param, Query,
  UseGuards, UseInterceptors, UploadedFiles, UploadedFile,
  ParseUUIDPipe,
} from '@nestjs/common';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { SkipThrottle } from '@nestjs/throttler';
import { BooksService } from './books.service';
import { StorageService } from '../storage/storage.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { ApprovedScholarGuard } from '../common/guards/approved-scholar.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../common/enums/role.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CreateBookDto, UpdateBookDto, CreateVolumeDto } from './books.dto';
import {
  imageUploadOptions, bookFileUploadOptions, createBookMultipartOptions,
} from '../common/upload.config';

// NaN / missing → fallback; clamping happens in the service
const toInt = (v: string | undefined, fallback: number) => {
  const n = parseInt(v ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
};

@Controller('books')
export class BooksController {
  constructor(
    private booksService: BooksService,
    private storage:      StorageService,
  ) {}

  // ── Public ────────────────────────────────────────────────────────────
  @Get()
  @SkipThrottle()
  findAll(
    @Query('search')    search?: string,
    @Query('scholarId') scholarId?: string,
    @Query('type')      type?: string,
    @Query('language')  language?: string,
    @Query('format')    format?: string,
    @Query('page')      page?: string,
    @Query('limit')     limit?: string,
  ) {
    return this.booksService.findAll({
      search, scholarId, type, language, format,
      page:  toInt(page, 1),
      limit: toInt(limit, 12),
    });
  }

  @Get('most-read')
  @SkipThrottle()
  findMostRead(@Query('limit') limit?: string) {
    return this.booksService.findMostRead(toInt(limit, 6));
  }

  @Get('recent')
  @SkipThrottle()
  findRecent(@Query('limit') limit?: string) {
    return this.booksService.findRecent(toInt(limit, 6));
  }

  // ── Scholar: my books ─────────────────────────────────────────────────
  @Get('my-books')
  @UseGuards(JwtAuthGuard)
  @SkipThrottle()
  getMyBooks(@CurrentUser() user: any) {
    return this.booksService.findMyBooks(user.id);
  }

  // ── Admin list ────────────────────────────────────────────────────────
  @Get('admin/all')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.SUPER_ADMIN)
  @SkipThrottle()
  findAllAdmin(
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('page')   page?: string,
    @Query('limit')  limit?: string,
  ) {
    return this.booksService.findAllAdmin({
      search, status,
      page:  toInt(page, 1),
      limit: toInt(limit, 12),
    });
  }

  // Public: approved volume files are already served openly from /uploads
  @Get('volumes/:volumeId/download')
  getSignedUrl(@Param('volumeId', ParseUUIDPipe) volumeId: string) {
    return this.booksService.getSignedVolumeUrl(volumeId);
  }

  // Light, side-effect-free summary for page titles and link previews
  // (does not count as a read). Approved books only.
  @Get(':id/summary')
  @SkipThrottle()
  findSummary(@Param('id', ParseUUIDPipe) id: string) {
    return this.booksService.findSummary(id);
  }

  // Non-approved books are visible only to admins and the uploader
  @Get(':id')
  @UseGuards(OptionalJwtAuthGuard)
  @SkipThrottle()
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user?: any,
  ) {
    return this.booksService.findOne(id, user);
  }

  // ── Create ────────────────────────────────────────────────────────────
  // Admins: PENDING. Approved scholars: DRAFT.
  @Post()
  @UseGuards(JwtAuthGuard, ApprovedScholarGuard)
  @UseInterceptors(
    FileFieldsInterceptor(
      [{ name: 'cover', maxCount: 1 }, { name: 'bookFile', maxCount: 1 }],
      createBookMultipartOptions,
    ),
  )
  create(
    @Body() body: CreateBookDto,
    @CurrentUser() user: any,
    @UploadedFiles() files?: { cover?: Express.Multer.File[]; bookFile?: Express.Multer.File[] },
  ) {
    const cover    = files?.cover?.[0];
    const bookFile = files?.bookFile?.[0];
    // Temp files are left behind if the service rejects before storing them
    return this.booksService
      .create(body, user.id, user.role, cover, bookFile)
      .finally(() => this.storage.discardTemp(cover, bookFile));
  }

  // ── Submit for review (DRAFT → PENDING) ──────────────────────────────
  @Patch(':id/submit')
  @UseGuards(JwtAuthGuard)
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: any,
  ) {
    return this.booksService.submit(id, user.id, user.role);
  }

  // ── Update ────────────────────────────────────────────────────────────
  @Patch(':id')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FileInterceptor('cover', imageUploadOptions))
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateBookDto,
    @CurrentUser() user: any,
    @UploadedFile() cover?: Express.Multer.File,
  ) {
    return this.booksService.update(id, body, user.id, user.role, cover);
  }

  // ── Add volume ────────────────────────────────────────────────────────
  @Post(':id/volumes')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FileInterceptor('file', bookFileUploadOptions))
  addVolume(
    @Param('id', ParseUUIDPipe) bookId: string,
    @Body() body: CreateVolumeDto,
    @CurrentUser() user: any,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.booksService
      .addVolume(bookId, body, file, user.id, user.role)
      .finally(() => this.storage.discardTemp(file));
  }

  // ── Admin approve / reject ────────────────────────────────────────────
  @Patch(':id/approve')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.SUPER_ADMIN)
  approve(@Param('id', ParseUUIDPipe) id: string) {
    return this.booksService.approve(id);
  }

  @Patch(':id/reject')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.SUPER_ADMIN)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('note') note?: string,
  ) {
    return this.booksService.reject(id, note);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  delete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: any,
  ) {
    return this.booksService.delete(id, user.id, user.role);
  }
}
