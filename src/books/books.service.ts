import {
  Injectable, NotFoundException, ForbiddenException, BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { PushService } from '../push/push.service';
import { IMAGE_TYPES } from '../common/upload.config';
import { searchBookIds } from '../common/arabic-search';
import { BookTypeEnum, BookLanguageEnum, BookFormatEnum } from './books.dto';

const BOOK_STATUSES = ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED'];

const clamp = (n: number | undefined, min: number, max: number, fallback: number) =>
  Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n as number))) : fallback;

@Injectable()
export class BooksService {
  constructor(
    private prisma:  PrismaService,
    private storage: StorageService,
    private push:    PushService,
  ) {}

  private isAdmin(role: string) {
    return role === 'ADMIN' || role === 'SUPER_ADMIN';
  }

  // Non-admins may change a book only while it is theirs, on their own approved
  // scholar profile, and still a DRAFT or REJECTED (rejected books go back to DRAFT).
  private async assertScholarCanChange(
    book: { uploadedById: string; scholarId: string; status: string },
    userId: string, userRole: string, action: string,
  ) {
    if (this.isAdmin(userRole)) return;
    if (book.uploadedById !== userId) throw new ForbiddenException(`You can only ${action} your own books`);
    if (userRole !== 'SCHOLAR')       throw new ForbiddenException('Only scholars can manage books');
    const scholar = await this.prisma.scholar.findUnique({ where: { userId } });
    if (!scholar || scholar.claimStatus !== 'APPROVED') {
      throw new ForbiddenException('Your scholar profile must be approved first');
    }
    if (book.scholarId !== scholar.id) {
      throw new ForbiddenException('This book is not on your scholar profile');
    }
    if (book.status !== 'DRAFT' && book.status !== 'REJECTED') {
      throw new ForbiddenException(`This book is ${book.status.toLowerCase()}; only draft or rejected books can be changed`);
    }
  }

  // Raw query strings → 400 on invalid enum values instead of a Prisma 500
  private checkEnum(name: string, value: string | undefined, allowed: string[]) {
    if (value && !allowed.includes(value)) {
      throw new BadRequestException(`Invalid ${name}: must be one of ${allowed.join(', ')}`);
    }
    return value || undefined;
  }

  // ── Create ────────────────────────────────────────────────────────────
  // Admins → PENDING  (straight to moderation)
  // Scholars → DRAFT  (must submit when ready)
  async create(
    data: { title: string; description?: string; scholarId: string; type?: string; language?: string; format?: string; volumeTitle?: string },
    uploadedById: string,
    userRole: string,
    coverFile?: Express.Multer.File,
    bookFile?:  Express.Multer.File,
  ) {
    if (!data.title?.trim()) throw new BadRequestException('Book title is required');
    if (!data.scholarId)     throw new BadRequestException('Scholar is required');

    // Scholars can only upload to their own scholar profile
    if (userRole === 'SCHOLAR') {
      const scholar = await this.prisma.scholar.findUnique({ where: { id: data.scholarId } });
      if (!scholar || scholar.userId !== uploadedById) {
        throw new ForbiddenException('You can only upload books to your own scholar profile');
      }
    }

    if (coverFile && !IMAGE_TYPES.includes(coverFile.mimetype)) {
      throw new BadRequestException('Cover must be JPEG, PNG, or WEBP');
    }

    let coverUrl: string | undefined;
    if (coverFile) coverUrl = await this.storage.uploadFile(coverFile, 'covers');

    const status = this.isAdmin(userRole) ? 'PENDING' : 'DRAFT';

    const book = await this.prisma.book.create({
      data: {
        title:       data.title.trim(),
        description: data.description?.trim() || null,
        scholarId:   data.scholarId,
        uploadedById,
        coverUrl,
        type:     (data.type     as any) || 'UNPUBLISHED',
        language: (data.language as any) || 'ARABIC',
        format:   (data.format   as any) || 'BOOK',
        status:   status as any,
      },
      include: {
        scholar:    true,
        uploadedBy: { select: { id: true, name: true } },
        _count:     { select: { volumes: true } },
      },
    });

    if (bookFile) {
      const fileUrl  = await this.storage.uploadFile(bookFile, 'volumes');
      const fileType = this.detectFileType(bookFile.mimetype);
      await this.prisma.bookVolume.create({
        data: {
          bookId:   book.id,
          title:    data.volumeTitle?.trim() || `${data.title.trim()} — Volume 1`,
          fileUrl, fileType, order: 1,
        },
      });
    }

    return book;
  }

  // ── Submit (DRAFT → PENDING) ──────────────────────────────────────────
  async submit(id: string, userId: string, userRole: string) {
    const book = await this.prisma.book.findUnique({ where: { id } });
    if (!book) throw new NotFoundException('Book not found');

    if (book.status !== 'DRAFT' && book.status !== 'REJECTED') {
      throw new BadRequestException(`Book is ${book.status.toLowerCase()} — only draft or rejected books can be submitted`);
    }
    await this.assertScholarCanChange(book, userId, userRole, 'submit');

    return this.prisma.book.update({
      where: { id },
      data:  { status: 'PENDING', reviewNote: null },
      include: { scholar: true, uploadedBy: { select: { id: true, name: true } } },
    });
  }

  // ── Update ────────────────────────────────────────────────────────────
  async update(
    id: string,
    data: { title?: string; description?: string; scholarId?: string; type?: string; language?: string; format?: string },
    userId: string,
    userRole: string,
    coverFile?: Express.Multer.File,
  ) {
    const book = await this.prisma.book.findUnique({ where: { id } });
    if (!book) throw new NotFoundException('Book not found');

    await this.assertScholarCanChange(book, userId, userRole, 'edit');
    // Scholars stay on their own profile (checked above), so ignore any reassignment
    if (!this.isAdmin(userRole)) data.scholarId = undefined;

    if (coverFile && !IMAGE_TYPES.includes(coverFile.mimetype)) {
      throw new BadRequestException('Cover must be JPEG, PNG, or WEBP');
    }

    let coverUrl = book.coverUrl;
    if (coverFile) {
      coverUrl = await this.storage.uploadFile(coverFile, 'covers');
      if (book.coverUrl) this.storage.deleteFile(book.coverUrl).catch(() => {});
    }

    return this.prisma.book.update({
      where: { id },
      data: {
        ...(data.title?.trim()             && { title:       data.title.trim() }),
        ...(data.description !== undefined && { description: data.description?.trim() || null }),
        ...(data.scholarId                 && { scholarId:   data.scholarId }),
        ...(data.type                      && { type:        data.type as any }),
        ...(data.language                  && { language:    data.language as any }),
        ...(data.format                    && { format:      data.format as any }),
        coverUrl,
        // Scholar edits keep (or return) the book to DRAFT; the review note stays until resubmission
        status: this.isAdmin(userRole) ? ('PENDING' as any) : ('DRAFT' as any),
      },
      include: {
        scholar:    true,
        uploadedBy: { select: { id: true, name: true } },
        _count:     { select: { volumes: true } },
      },
    });
  }

  // ── Add Volume ────────────────────────────────────────────────────────
  async addVolume(bookId: string, volumeData: { title: string; order?: number }, file: Express.Multer.File, userId: string, userRole: string) {
    const book = await this.prisma.book.findUnique({ where: { id: bookId } });
    if (!book) throw new NotFoundException('Book not found');
    await this.assertScholarCanChange(book, userId, userRole, 'add volumes to');
    if (!volumeData.title?.trim()) throw new BadRequestException('Volume title is required');
    if (!file) throw new BadRequestException('A file is required');

    const fileUrl  = await this.storage.uploadFile(file, 'volumes');
    const fileType = this.detectFileType(file.mimetype);
    const volume = await this.prisma.bookVolume.create({
      data: { bookId, title: volumeData.title.trim(), fileUrl, fileType, order: volumeData.order || 1 },
    });
    if (!this.isAdmin(userRole) && book.status === 'REJECTED') {
      await this.prisma.book.update({ where: { id: bookId }, data: { status: 'DRAFT' } });
    }
    return volume;
  }

  private detectFileType(mimetype: string): string {
    if (mimetype === 'application/pdf')      return 'pdf';
    if (mimetype === 'application/epub+zip') return 'epub';
    if (mimetype.startsWith('audio/'))       return 'audio';
    if (mimetype.startsWith('video/'))       return 'video';
    if (mimetype.startsWith('image/'))       return 'image';
    return 'other';
  }

  // ── Public list ───────────────────────────────────────────────────────
  async findAll(query: { search?: string; scholarId?: string; type?: string; language?: string; format?: string; page?: number; limit?: number }) {
    const page     = clamp(query.page,  1, 1_000_000, 1);
    const limit    = clamp(query.limit, 1, 50, 12);
    const skip     = (page - 1) * limit;
    const type     = this.checkEnum('type',     query.type,     Object.values(BookTypeEnum));
    const language = this.checkEnum('language', query.language, Object.values(BookLanguageEnum));
    const format   = this.checkEnum('format',   query.format,   Object.values(BookFormatEnum));
    const where: any = { status: 'APPROVED' };
    if (query.search?.trim()) {
      const ids = await searchBookIds(this.prisma, query.search);
      if (ids) where.id = { in: ids };
    }
    if (query.scholarId) where.scholarId = query.scholarId;
    if (type)            where.type      = type;
    if (language)        where.language  = language;
    if (format)          where.format    = format;

    const [books, total] = await Promise.all([
      this.prisma.book.findMany({
        where, skip, take: limit,
        include: {
          scholar:    { select: { id: true, name: true, pictureUrl: true } },
          uploadedBy: { select: { id: true, name: true } },
          _count:     { select: { volumes: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.book.count({ where }),
    ]);
    return { data: books, total, page, totalPages: Math.ceil(total / limit) };
  }

  // ── Admin list ────────────────────────────────────────────────────────
  async findAllAdmin(query: { search?: string; status?: string; page?: number; limit?: number }) {
    const page   = clamp(query.page,  1, 1_000_000, 1);
    const limit  = clamp(query.limit, 1, 50, 12);
    const skip   = (page - 1) * limit;
    const status = this.checkEnum('status', query.status, BOOK_STATUSES);
    const where: any = {};
    if (query.search?.trim()) {
      const ids = await searchBookIds(this.prisma, query.search);
      if (ids) where.id = { in: ids };
    }
    if (status)       where.status = status;

    const [books, total] = await Promise.all([
      this.prisma.book.findMany({
        where, skip, take: limit,
        include: {
          scholar:    { select: { id: true, name: true } },
          uploadedBy: { select: { id: true, name: true } },
          _count:     { select: { volumes: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.book.count({ where }),
    ]);
    return { data: books, total, page, totalPages: Math.ceil(total / limit) };
  }

  async findMyBooks(userId: string) {
    return this.prisma.book.findMany({
      where:   { uploadedById: userId },
      include: { scholar: { select: { id: true, name: true } }, _count: { select: { volumes: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findMostRead(limit = 6) {
    return this.prisma.book.findMany({
      where: { status: 'APPROVED' }, orderBy: { readCount: 'desc' }, take: clamp(limit, 1, 20, 6),
      include: { scholar: { select: { id: true, name: true, pictureUrl: true } }, _count: { select: { volumes: true } } },
    });
  }

  async findRecent(limit = 6) {
    return this.prisma.book.findMany({
      where: { status: 'APPROVED' }, orderBy: { createdAt: 'desc' }, take: clamp(limit, 1, 20, 6),
      include: { scholar: { select: { id: true, name: true, pictureUrl: true } }, _count: { select: { volumes: true } } },
    });
  }

  async findOne(id: string, user?: { id: string; role: string } | null) {
    const book = await this.prisma.book.findUnique({
      where: { id },
      include: { scholar: true, uploadedBy: { select: { id: true, name: true } }, volumes: { orderBy: { order: 'asc' } } },
    });
    if (!book) throw new NotFoundException('Book not found');
    if (book.status !== 'APPROVED') {
      const canSee = !!user && (this.isAdmin(user.role) || book.uploadedById === user.id);
      if (!canSee) throw new NotFoundException('Book not found');
      return book;
    }
    this.prisma.book.update({ where: { id }, data: { readCount: { increment: 1 } } }).catch(() => {});
    return book;
  }

  async findSummary(id: string) {
    const book = await this.prisma.book.findFirst({
      where:  { id, status: 'APPROVED' },
      select: {
        id: true, title: true, description: true, coverUrl: true,
        type: true, language: true, format: true, updatedAt: true,
        scholar: { select: { id: true, name: true } },
        _count:  { select: { volumes: true } },
      },
    });
    if (!book) throw new NotFoundException('Book not found');
    return book;
  }

  async approve(id: string) {
    const book = await this.prisma.book.findUnique({ where: { id }, include: { scholar: true } });
    if (!book) throw new NotFoundException('Book not found');
    const approved = await this.prisma.book.update({
      where: { id }, data: { status: 'APPROVED', reviewNote: null }, include: { scholar: true },
    });
    this.push.sendToAll({
      title: '📚 New Book — CaliphateMakhtaba',
      body:  `${book.title} by ${book.scholar?.name || 'Unknown Scholar'}`,
      url:   `/books/${book.id}`,
      tag:   `book-${book.id}`,
    }).catch(() => {});
    return approved;
  }

  async reject(id: string, reviewNote?: string) {
    const book = await this.prisma.book.findUnique({ where: { id } });
    if (!book) throw new NotFoundException('Book not found');
    return this.prisma.book.update({
      where: { id }, data: { status: 'REJECTED', reviewNote: reviewNote || null }, include: { scholar: true },
    });
  }

  async delete(id: string, userId: string, userRole: string) {
    const book = await this.prisma.book.findUnique({ where: { id }, include: { volumes: true } });
    if (!book) throw new NotFoundException('Book not found');
    if (!this.isAdmin(userRole) && book.uploadedById !== userId) {
      throw new ForbiddenException('You can only delete your own books');
    }
    if (book.coverUrl) this.storage.deleteFile(book.coverUrl).catch(() => {});
    for (const vol of book.volumes) this.storage.deleteFile(vol.fileUrl).catch(() => {});
    await this.prisma.book.delete({ where: { id } });
    return { message: 'Book deleted successfully' };
  }

  async getSignedVolumeUrl(volumeId: string) {
    const volume = await this.prisma.bookVolume.findUnique({
      where: { id: volumeId }, include: { book: { select: { status: true } } },
    });
    if (!volume) throw new NotFoundException('Volume not found');
    if (volume.book.status !== 'APPROVED') throw new ForbiddenException('Book is not yet approved');
    const url = await this.storage.getSignedUrl(volume.fileUrl);
    return { url, fileType: volume.fileType };
  }
}
