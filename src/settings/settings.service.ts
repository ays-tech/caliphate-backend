import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { DEFAULT_SETTINGS, SiteSettingsData, withDefaults } from './settings.defaults';
import { UpdateSettingsDto, UploadKind } from './settings.dto';

const ROW_ID = 1;

@Injectable()
export class SettingsService {
  // Every public page render reads settings; keep the parsed document in memory
  // and replace it on save (single API process under PM2).
  private cache: { data: SiteSettingsData; updatedAt: Date | null } | null = null;
  private readonly uploadsPrefix =
    `${(process.env.API_URL || 'http://localhost:3001').replace(/\/$/, '')}/uploads/site/`;

  constructor(private prisma: PrismaService, private storage: StorageService) {}

  async get(): Promise<{ data: SiteSettingsData; updatedAt: Date | null }> {
    if (!this.cache) {
      const row = await this.prisma.siteSettings.findUnique({ where: { id: ROW_ID } });
      this.cache = { data: withDefaults(row?.data), updatedAt: row?.updatedAt ?? null };
    }
    return this.cache;
  }

  async update(dto: UpdateSettingsDto, userId: string) {
    const next = withDefaults(dto) as SiteSettingsData;

    // Optional images: '' means "use the built-in one"
    for (const key of ['logoUrl', 'faviconUrl', 'shareImageUrl'] as const) {
      const v = next.brand[key]?.trim() || null;
      if (v) this.assertImageRef(v, `brand.${key}`);
      next.brand[key] = v;
    }
    next.hero.slides.forEach((s, i) => this.assertImageRef(s.url, `hero slide ${i + 1}`));
    if (!next.hero.slides.length) next.hero.slides = DEFAULT_SETTINGS.hero.slides;
    if (!next.announcement.endsAt) next.announcement.endsAt = null;

    const before = (await this.get()).data;
    const row = await this.prisma.siteSettings.upsert({
      where:  { id: ROW_ID },
      create: { id: ROW_ID, data: next as any, updatedById: userId },
      update: { data: next as any, updatedById: userId },
    });
    this.cache = { data: next, updatedAt: row.updatedAt };

    // Remove uploaded images the new settings no longer use
    const used = new Set(this.uploadedImages(next));
    await Promise.all(
      this.uploadedImages(before).filter((u) => !used.has(u)).map((u) => this.storage.deleteFile(u)),
    );
    return this.cache;
  }

  async upload(kind: UploadKind, file: Express.Multer.File) {
    if (!file) throw new BadRequestException('Choose an image to upload');
    const url = await this.storage.uploadFile(file, 'site', `site-${kind}`);
    return { url };
  }

  // Only our own uploads or the frontend's built-in /images/… files: no
  // third-party hot-linking and no javascript:/data: URLs in <img src>.
  private assertImageRef(url: string, field: string) {
    const own = url.startsWith(this.uploadsPrefix) && /^[\w-]+\.(png|jpe?g|webp)$/.test(url.slice(this.uploadsPrefix.length));
    const builtIn = /^\/images\/[\w.-]+\.(png|jpe?g|webp)$/.test(url);
    if (!own && !builtIn) throw new BadRequestException(`${field}: upload the image here instead of linking to it`);
  }

  private uploadedImages(s: SiteSettingsData): string[] {
    return [s.brand.logoUrl, s.brand.faviconUrl, s.brand.shareImageUrl, ...s.hero.slides.map((x) => x.url)]
      .filter((u): u is string => !!u && u.startsWith(this.uploadsPrefix));
  }
}
