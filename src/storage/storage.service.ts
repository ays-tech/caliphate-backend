import {
  Injectable, InternalServerErrorException, BadRequestException, Logger, OnModuleInit,
} from '@nestjs/common';
import * as fs   from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { TEMP_UPLOAD_DIR } from '../common/upload.config';

// sharp loaded at runtime so missing package gives a clear warning
// instead of crashing the build
let sharp: any = null;
try { sharp = require('sharp'); } catch { /* not installed */ }

const IMAGE_MIMETYPES = new Set([
  'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/avif',
]);

// Extension derived from the (already whitelisted) MIME type — never from the
// client filename, so x.html with a spoofed mimetype can't be served as HTML
const MIME_EXT: Record<string, string> = {
  'application/pdf':      'pdf',
  'application/epub+zip': 'epub',
  'audio/mpeg':           'mp3',
  'audio/mp4':            'm4a',
  'audio/ogg':            'ogg',
  'audio/wav':            'wav',
  'audio/webm':           'weba',
  'video/mp4':            'mp4',
  'video/webm':           'webm',
  'video/ogg':            'ogv',
  'video/quicktime':      'mov',
  // images only land here when sharp is missing
  'image/jpeg':           'jpg',
  'image/jpg':            'jpg',
  'image/png':            'png',
  'image/webp':           'webp',
  'image/avif':           'avif',
};

// Max dimensions per folder type, or per named preset passed to uploadFile().
// `fit: 'cover'` crops to the exact size; `format` defaults to WebP.
type ImageConfig = {
  width: number; height: number; quality: number;
  fit?: 'inside' | 'cover'; format?: 'webp' | 'jpeg' | 'png';
};
const IMAGE_CONFIG: Record<string, ImageConfig> = {
  scholars: { width: 400,  height: 400,  quality: 82 }, // profile photos — square crop
  covers:   { width: 600,  height: 900,  quality: 82 }, // book covers — portrait
  avatars:  { width: 400,  height: 400,  quality: 82 }, // same as scholars
  // Site settings images (super admin)
  'site-logo':    { width: 512,  height: 512,  quality: 90, format: 'png' },                // keeps transparency
  'site-favicon': { width: 512,  height: 512,  quality: 90, format: 'png', fit: 'cover' },  // square; PNG works everywhere
  'site-share':   { width: 1200, height: 630,  quality: 82, format: 'jpeg', fit: 'cover' }, // WhatsApp/Facebook skip WebP
  'site-hero':    { width: 1920, height: 1200, quality: 78 },
  default:  { width: 1200, height: 1200, quality: 80 }, // anything else
};

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger    = new Logger(StorageService.name);
  private readonly uploadDir = path.join(process.cwd(), 'uploads');
  private readonly baseUrl   = (process.env.API_URL || 'http://localhost:3001').replace(/\/$/, '');

  onModuleInit() {
    // Leftovers from a crash mid-upload
    fs.rmSync(TEMP_UPLOAD_DIR, { recursive: true, force: true });
    fs.mkdirSync(TEMP_UPLOAD_DIR, { recursive: true });

    if (process.env.NODE_ENV === 'production' && !process.env.API_URL) {
      this.logger.warn('API_URL not set — upload URLs will point at http://localhost:3001');
    }

    for (const folder of ['covers', 'scholars', 'volumes', 'avatars', 'site']) {
      const dir = path.join(this.uploadDir, folder);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
        this.logger.log(`Created: ${dir}`);
      }
    }

    if (!sharp) {
      this.logger.warn(
        'sharp not installed — images will be saved uncompressed.\n' +
        'Run: npm install sharp   to enable automatic compression.',
      );
    } else {
      this.logger.log('Image compression ready (sharp ✓)');
    }

    this.logger.log(`Storage → ${this.uploadDir}`);
    this.logger.log(`Base URL → ${this.baseUrl}/uploads/`);
  }

  // ── Sanitise filename ─────────────────────────────────────────────────
  private sanitise(original: string, mimetype: string): string {
    const parts = (original || '').split('.');
    if (parts.length > 1) parts.pop();
    const ext   = MIME_EXT[mimetype] || 'bin';
    const base  = parts.join('-')
      .replace(/[^a-zA-Z0-9-_]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'file';
    return `${base}.${ext}`;
  }

  // ── Upload ────────────────────────────────────────────────────────────
  // Accepts memory-stored files (file.buffer) and disk-stored temp files
  // (file.path). Temp files are moved into place or removed.
  async uploadFile(file: Express.Multer.File, folder: string, preset?: string): Promise<string> {
    try {
      return await this.store(file, folder, preset);
    } finally {
      await this.discardTemp(file);
    }
  }

  // Removes a multer temp file if it is still there (no-op for memory files)
  async discardTemp(...files: (Express.Multer.File | undefined)[]): Promise<void> {
    await Promise.all(
      files.filter((f) => f?.path).map((f) => fs.promises.rm(f.path, { force: true })),
    );
  }

  private async store(file: Express.Multer.File, folder: string, preset?: string): Promise<string> {
    if (!file?.size || (!file.path && !file.buffer?.length)) {
      throw new BadRequestException('File is empty');
    }
    const source = file.path || file.buffer;

    const folderPath = path.join(this.uploadDir, folder);
    if (!fs.existsSync(folderPath)) {
      fs.mkdirSync(folderPath, { recursive: true });
    }

    const isImage = IMAGE_MIMETYPES.has(file.mimetype);

    // ── Compress images with sharp ───────────────────────────────────
    if (isImage && sharp) {
      const cfg      = IMAGE_CONFIG[preset || folder] || IMAGE_CONFIG.default;
      const format   = cfg.format || 'webp';
      const filename = `${uuidv4()}.${format === 'jpeg' ? 'jpg' : format}`;
      const filePath = path.join(folderPath, filename);
      const before   = file.size;

      let img = sharp(source)
        .rotate()                        // auto-rotate from EXIF
        .resize(cfg.width, cfg.height, {
          fit:         cfg.fit || 'inside',  // default: never upscale, keep aspect ratio
          withoutEnlargement: cfg.fit !== 'cover',
        });
      img = format === 'jpeg' ? img.flatten({ background: '#ffffff' }).jpeg({ quality: cfg.quality, mozjpeg: true })
          : format === 'png'  ? img.png({ compressionLevel: 9 })
          :                     img.webp({ quality: cfg.quality });
      await img.toFile(filePath);

      const after = fs.statSync(filePath).size;
      this.logger.log(
        `Compressed ${folder}/${filename}: ` +
        `${(before / 1024).toFixed(0)} KB → ${(after / 1024).toFixed(0)} KB ` +
        `(${Math.round((1 - after / before) * 100)}% smaller)`,
      );

      return `${this.baseUrl}/uploads/${folder}/${filename}`;
    }

    // ── Non-image files (PDFs, audio, video) — save as-is ────────────
    const filename = `${uuidv4()}-${this.sanitise(file.originalname, file.mimetype)}`;
    const filePath = path.join(folderPath, filename);
    const sizeMB   = (file.size / 1_048_576).toFixed(2);

    this.logger.log(`Saving ${folder}/${filename} (${sizeMB} MB)…`);
    if (file.path) {
      await fs.promises.rename(file.path, filePath).catch(async (e) => {
        if (e.code !== 'EXDEV') throw e;
        await fs.promises.copyFile(file.path, filePath);   // across filesystems
      });
    } else {
      await fs.promises.writeFile(filePath, file.buffer);
    }
    this.logger.log(`Saved OK: ${folder}/${filename}`);

    return `${this.baseUrl}/uploads/${folder}/${filename}`;
  }

  // ── Signed URL (local disk = public URL, no signing needed) ──────────
  async getSignedUrl(fileUrl: string, _expiresIn = 3_600): Promise<string> {
    return fileUrl;
  }

  // ── Delete ────────────────────────────────────────────────────────────
  async deleteFile(fileUrl: string): Promise<void> {
    if (!fileUrl) return;

    let filePath: string;
    if (fileUrl.startsWith('http')) {
      try {
        const u        = new URL(fileUrl);
        const relative = u.pathname.replace(/^\/uploads\//, '');
        filePath       = path.join(this.uploadDir, relative);
      } catch { return; }
    } else {
      filePath = path.join(this.uploadDir, fileUrl);
    }

    try {
      if (fs.existsSync(filePath)) {
        await fs.promises.unlink(filePath);
        this.logger.log(`Deleted: ${filePath}`);
      }
    } catch (e: any) {
      this.logger.warn(`Delete failed ${filePath}: ${e.message}`);
    }
  }

  // ── Bulk recompress existing images (run once via admin endpoint) ─────
  async recompressExisting(): Promise<{ processed: number; saved: number; errors: string[] }> {
    if (!sharp) throw new InternalServerErrorException('sharp not installed');

    const imageFolders = ['scholars', 'covers', 'avatars'];
    let processed = 0;
    let savedBytes = 0;
    const errors: string[] = [];

    for (const folder of imageFolders) {
      const folderPath = path.join(this.uploadDir, folder);
      if (!fs.existsSync(folderPath)) continue;

      const files = fs.readdirSync(folderPath);
      const cfg   = IMAGE_CONFIG[folder] || IMAGE_CONFIG.default;

      for (const fname of files) {
        // Skip already-webp files that are small (already processed)
        if (fname.endsWith('.webp')) continue;

        const ext = path.extname(fname).toLowerCase();
        if (!['.jpg', '.jpeg', '.png', '.gif'].includes(ext)) continue;

        const inPath  = path.join(folderPath, fname);
        const outName = `${path.basename(fname, ext)}.webp`;
        const outPath = path.join(folderPath, outName);

        try {
          const before = fs.statSync(inPath).size;

          await sharp(inPath)
            .rotate()
            .resize(cfg.width, cfg.height, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: cfg.quality })
            .toFile(outPath);

          const after = fs.statSync(outPath).size;
          savedBytes += (before - after);
          processed++;

          // Remove original
          fs.unlinkSync(inPath);
          this.logger.log(`Recompressed: ${folder}/${fname} → ${outName} (saved ${((before - after) / 1024).toFixed(0)} KB)`);
        } catch (e: any) {
          errors.push(`${folder}/${fname}: ${e.message}`);
        }
      }
    }

    return {
      processed,
      saved:  Math.round(savedBytes / 1024),  // KB saved
      errors,
    };
  }
}
