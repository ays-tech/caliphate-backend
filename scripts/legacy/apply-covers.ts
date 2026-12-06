/**
 * Points imported books at the covers made by scripts/legacy/make-covers.js.
 *
 *   npx ts-node scripts/legacy/apply-covers.ts [DATA_DIR] [--dry-run]
 *   npx ts-node scripts/legacy/apply-covers.ts --undo        (restore the previous covers)
 *
 * Reads DATA_DIR/covers/<legacyId>.webp (default ./legacy-data) and the legacyId → book id map
 * that import.ts wrote to uploads/.legacy-import.json. Each cover is copied into uploads/covers/
 * under a new name and the book's coverUrl updated. Old cover files are left in place and the
 * previous URLs are saved to uploads/.legacy-covers.json, which --undo uses.
 * Safe to run again: books already using their new cover are skipped.
 */
import { PrismaClient } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const UNDO = args.includes('--undo');
const DATA_DIR = path.resolve(args.find((a) => !a.startsWith('--')) || 'legacy-data');
const UPLOADS = path.join(process.cwd(), 'uploads');
const IMPORT_STATE = path.join(UPLOADS, '.legacy-import.json');
const COVER_STATE = path.join(UPLOADS, '.legacy-covers.json');
const BASE_URL = (process.env.API_URL || 'http://localhost:3001').replace(/\/$/, '');

// legacyId → { bookId, previous, current }
type State = Record<string, { bookId: string; previous: string | null; current: string }>;

const prisma = new PrismaClient();

async function undo() {
  if (!fs.existsSync(COVER_STATE)) throw new Error('Nothing to undo: uploads/.legacy-covers.json not found');
  const state: State = JSON.parse(fs.readFileSync(COVER_STATE, 'utf8'));
  let n = 0;
  for (const s of Object.values(state)) {
    if (!DRY) await prisma.book.updateMany({ where: { id: s.bookId, coverUrl: s.current }, data: { coverUrl: s.previous } });
    n++;
  }
  if (!DRY) fs.renameSync(COVER_STATE, COVER_STATE + `.undone-${Date.now()}`);
  console.log(`${DRY ? 'Would restore' : 'Restored'} previous covers on ${n} books`);
}

async function apply() {
  const books: Record<string, string> = JSON.parse(fs.readFileSync(IMPORT_STATE, 'utf8')).books;
  const state: State = fs.existsSync(COVER_STATE) ? JSON.parse(fs.readFileSync(COVER_STATE, 'utf8')) : {};
  const dir = path.join(UPLOADS, 'covers');
  fs.mkdirSync(dir, { recursive: true });

  let updated = 0, skipped = 0, missing = 0;
  for (const [legacyId, bookId] of Object.entries(books)) {
    const src = path.join(DATA_DIR, 'covers', `${legacyId}.webp`);
    if (!fs.existsSync(src)) { missing++; continue; }
    const book = await prisma.book.findUnique({ where: { id: bookId }, select: { coverUrl: true } });
    if (!book) { missing++; continue; }
    if (state[legacyId] && book.coverUrl === state[legacyId].current) { skipped++; continue; }

    updated++;
    if (DRY) continue;
    const name = `${uuidv4()}.webp`;
    fs.copyFileSync(src, path.join(dir, name));
    const url = `${BASE_URL}/uploads/covers/${name}`;
    await prisma.book.update({ where: { id: bookId }, data: { coverUrl: url } });
    state[legacyId] = { bookId, previous: state[legacyId]?.previous ?? book.coverUrl, current: url };
    fs.writeFileSync(COVER_STATE, JSON.stringify(state, null, 1));
  }
  console.log(`${DRY ? 'Would update' : 'Updated'} ${updated} covers, ${skipped} already current, ${missing} without a cover or book`);
}

(UNDO ? undo() : apply())
  .catch((e) => { console.error('✗', e.message || e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
