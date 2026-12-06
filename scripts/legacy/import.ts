/**
 * Import content downloaded by scripts/legacy/scrape.py into this backend:
 * scholars (name, biography, photo) and books (title, cover, type, language, PDF volume).
 *
 * Usage (from the backend folder, with DATABASE_URL and API_URL set):
 *   npx ts-node scripts/legacy/import.ts [DATA_DIR] [--remove-samples] [--dry-run]
 *
 *   DATA_DIR          folder with manifest.json (default: ./legacy-data)
 *   --remove-samples  delete the sample scholars/books created by prisma/seed.ts
 *   --dry-run         show what would happen, change nothing
 *
 * Safe to run again: what was imported is recorded in uploads/.legacy-import.json
 * and skipped next time. Files are written to ./uploads exactly like the API does
 * (images → WebP via sharp, PDFs copied as-is), and URLs use API_URL.
 */
import { PrismaClient } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';

let sharp: any = null;
try { sharp = require('sharp'); } catch { /* falls back to copying */ }

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const REMOVE_SAMPLES = args.includes('--remove-samples');
const DATA_DIR = path.resolve(args.find((a) => !a.startsWith('--')) || 'legacy-data');
const UPLOAD_DIR = path.join(process.cwd(), 'uploads');
const STATE_FILE = path.join(UPLOAD_DIR, '.legacy-import.json');
const BASE_URL = (process.env.API_URL || 'http://localhost:3001').replace(/\/$/, '');

// Same sizes as StorageService
const IMAGE_CONFIG: Record<string, { width: number; height: number; quality: number }> = {
  scholars: { width: 400, height: 400, quality: 82 },
  covers:   { width: 600, height: 900, quality: 82 },
};

interface LegacyAuthor { legacyId: number; name: string; biography?: string; imageFile?: string | null }
interface LegacyBook {
  legacyId: number; title: string; date?: string | null; language?: string;
  published?: boolean; authorLegacyId?: number; coverFile?: string | null; pdfFile?: string | null;
}
interface State { scholars: Record<string, string>; books: Record<string, string> }

const prisma = new PrismaClient();

const LANGS = new Set(['ENGLISH', 'ARABIC', 'HAUSA', 'FULFULDE']);
const UNKNOWN_AUTHOR = 'Unknown Author / مؤلف غير معروف';

async function saveImage(rel: string | null | undefined, folder: 'scholars' | 'covers'): Promise<string | null> {
  if (!rel) return null;
  const src = path.join(DATA_DIR, rel);
  if (!fs.existsSync(src)) return null;
  const dir = path.join(UPLOAD_DIR, folder);
  fs.mkdirSync(dir, { recursive: true });
  try {
    if (!sharp) throw new Error('sharp missing');
    const cfg = IMAGE_CONFIG[folder];
    const name = `${uuidv4()}.webp`;
    await sharp(src).rotate()
      .resize(cfg.width, cfg.height, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: cfg.quality }).toFile(path.join(dir, name));
    return `${BASE_URL}/uploads/${folder}/${name}`;
  } catch (e: any) {
    // Corrupt or unusual image: keep the original bytes rather than lose the picture
    const ext = (path.extname(src).toLowerCase().replace('.', '') || 'jpg').replace('jpeg', 'jpg');
    if (!['jpg', 'png', 'webp'].includes(ext)) { console.warn(`  ⚠ skipped image ${rel}: ${e.message}`); return null; }
    const name = `${uuidv4()}.${ext}`;
    fs.copyFileSync(src, path.join(dir, name));
    return `${BASE_URL}/uploads/${folder}/${name}`;
  }
}

function savePdf(rel: string, legacyId: number): string {
  const dir = path.join(UPLOAD_DIR, 'volumes');
  fs.mkdirSync(dir, { recursive: true });
  const name = `${uuidv4()}-legacy-book-${legacyId}.pdf`;
  fs.copyFileSync(path.join(DATA_DIR, rel), path.join(dir, name));
  return `${BASE_URL}/uploads/volumes/${name}`;
}

async function removeSamples() {
  // Seed data is the only content whose pictures live under /media/
  const books = await prisma.book.findMany({ where: { coverUrl: { contains: '/media/' } }, select: { id: true } });
  const scholars = await prisma.scholar.findMany({
    where: { pictureUrl: { contains: '/media/' }, userId: null }, select: { id: true },
  });
  console.log(`→ Removing ${books.length} sample books and up to ${scholars.length} sample scholars`);
  if (DRY) return;
  await prisma.book.deleteMany({ where: { id: { in: books.map((b) => b.id) } } });
  // Only scholars left with no books of their own
  await prisma.scholar.deleteMany({ where: { id: { in: scholars.map((s) => s.id) }, books: { none: {} } } });
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf8'));
  const authors: LegacyAuthor[] = manifest.authors;
  const books: LegacyBook[] = manifest.books;
  console.log(`Manifest: ${authors.length} authors, ${books.length} books  →  ${BASE_URL}${DRY ? '  (dry run)' : ''}`);

  const state: State = fs.existsSync(STATE_FILE)
    ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    : { scholars: {}, books: {} };
  const saveState = () => { if (!DRY) { fs.mkdirSync(UPLOAD_DIR, { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1)); } };

  const admin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN' }, orderBy: { createdAt: 'asc' } });
  if (!admin) throw new Error('No SUPER_ADMIN user found. Run the seed first (npm run seed).');

  if (REMOVE_SAMPLES) await removeSamples();

  // ── Scholars ─────────────────────────────────────────────────────
  const scholarIdFor = new Map<number, string>();
  let newScholars = 0;
  for (const a of authors) {
    const existing = state.scholars[a.legacyId];
    if (existing && await prisma.scholar.findUnique({ where: { id: existing } })) {
      scholarIdFor.set(a.legacyId, existing);
      continue;
    }
    newScholars++;
    if (DRY) { scholarIdFor.set(a.legacyId, `dry-${a.legacyId}`); continue; }
    const s = await prisma.scholar.create({
      data: {
        name: a.name,
        biography: a.biography?.trim() || null,
        pictureUrl: await saveImage(a.imageFile, 'scholars'),
      },
    });
    state.scholars[a.legacyId] = s.id;
    scholarIdFor.set(a.legacyId, s.id);
    saveState();
  }
  console.log(`→ Scholars: ${newScholars} new, ${authors.length - newScholars} already imported`);

  // Books the old site never linked to an author go under one placeholder scholar
  let unknownId: string | null = null;
  const orphanCount = books.filter((b) => !b.authorLegacyId || !scholarIdFor.has(b.authorLegacyId)).length;
  if (orphanCount) {
    console.log(`→ ${orphanCount} books have no author on the old site → "${UNKNOWN_AUTHOR}"`);
    if (!DRY) {
      const found = await prisma.scholar.findFirst({ where: { name: UNKNOWN_AUTHOR } });
      unknownId = found?.id ?? (await prisma.scholar.create({ data: { name: UNKNOWN_AUTHOR } })).id;
    }
  }

  // ── Books ────────────────────────────────────────────────────────
  let created = 0, skipped = 0, noFile = 0;
  for (const b of books) {
    const existing = state.books[b.legacyId];
    if (existing && await prisma.book.findUnique({ where: { id: existing } })) { skipped++; continue; }
    if (!b.pdfFile || !fs.existsSync(path.join(DATA_DIR, b.pdfFile))) noFile++;
    created++;
    if (DRY) continue;

    const title = (b.title || `Book ${b.legacyId}`).trim();
    const lang = (b.language || 'ARABIC').toUpperCase();
    const when = b.date && !isNaN(Date.parse(b.date)) ? new Date(b.date) : undefined;
    const book = await prisma.book.create({
      data: {
        title,
        scholarId: (b.authorLegacyId && scholarIdFor.get(b.authorLegacyId)) || unknownId,
        uploadedById: admin.id,
        coverUrl: (await saveImage(b.coverFile, 'covers')) ?? undefined,
        type: b.published === false ? 'UNPUBLISHED' : 'PUBLISHED',
        language: (LANGS.has(lang) ? lang : 'ARABIC') as any,
        format: 'BOOK',
        status: 'APPROVED',
        ...(when ? { createdAt: when } : {}),
      },
    });
    if (b.pdfFile && fs.existsSync(path.join(DATA_DIR, b.pdfFile))) {
      await prisma.bookVolume.create({
        data: { bookId: book.id, title: `${title} — Volume 1`, fileUrl: savePdf(b.pdfFile, b.legacyId), fileType: 'pdf', order: 1 },
      });
    }
    state.books[b.legacyId] = book.id;
    saveState();
    if (created % 25 === 0) console.log(`  ${created} books…`);
  }
  console.log(`→ Books: ${created} new, ${skipped} already imported${noFile ? `, ${noFile} without a PDF` : ''}`);
  console.log(DRY ? 'Dry run: nothing changed.' : '✓ Import finished');
}

main()
  .catch((e) => { console.error('✗', e.message || e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
