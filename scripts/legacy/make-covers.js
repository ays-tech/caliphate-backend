/**
 * Makes a cover for every imported book from the first useful page of its PDF.
 * macOS only (uses PDFKit via render-page.swift). Run from the backend folder:
 *
 *   swiftc -O scripts/legacy/render-page.swift -o /tmp/render-page
 *   RENDER_PAGE=/tmp/render-page node scripts/legacy/make-covers.js [DATA_DIR]
 *
 * Writes DATA_DIR/covers/<legacyId>.webp (600x800) and DATA_DIR/covers/covers.json.
 * A page counts as blank when, after trimming the white scan margins, little is
 * left or it is nearly one flat colour; then the next page is tried (up to 3).
 * Resumable: existing covers are kept unless --force is given.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

const args = process.argv.slice(2);
const FORCE = args.includes('--force');
const DATA = path.resolve(args.find((a) => !a.startsWith('--')) || 'legacy-data');
const OUT = path.join(DATA, 'covers');
const RENDER = process.env.RENDER_PAGE || '/tmp/render-page';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'covers-'));
const W = 600, H = 800, MAX_PAGES_TRIED = 3;

// Hand-checked exceptions (legacy book number → choice)
//  startPage: first page to try (1-based); darken: deepen faint ink (keeps white paper white)
const OVERRIDES = {
  112: { startPage: 2 },   // page 1 is only a small stamp; page 2 is a full manuscript page
  126: { darken: true },   // faint title page
  133: { darken: true },   // faint title page
};

fs.mkdirSync(OUT, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(DATA, 'manifest.json'), 'utf8'));
const resultsFile = path.join(OUT, 'covers.json');
const results = fs.existsSync(resultsFile) && !FORCE ? JSON.parse(fs.readFileSync(resultsFile, 'utf8')) : {};

async function analyse(png) {
  const meta = await sharp(png).metadata();
  let trimmed, info;
  try {
    ({ data: trimmed, info } = await sharp(png).flatten({ background: '#fff' })
      .trim({ background: '#ffffff', threshold: 40 }).toBuffer({ resolveWithObject: true }));
  } catch {
    return { blank: true, reason: 'all white' };
  }
  const area = (info.width * info.height) / (meta.width * meta.height);
  const { channels } = await sharp(trimmed).greyscale().stats();
  const stdev = channels[0].stdev;
  // Very little left after trimming, or almost uniform: treat as blank
  const blank = area < 0.12 || stdev < 9;
  return { blank, trimmed, area: +area.toFixed(2), stdev: +stdev.toFixed(1), reason: blank ? (area < 0.12 ? 'tiny content' : 'flat') : '' };
}

async function coverFor(book) {
  const pdf = path.join(DATA, book.pdfFile || '');
  if (!book.pdfFile || !fs.existsSync(pdf)) return { ok: false, reason: 'no pdf' };
  const tried = [];
  const ov = OVERRIDES[book.legacyId] || {};
  const first = (ov.startPage || 1) - 1;
  for (let page = first; page < first + MAX_PAGES_TRIED; page++) {
    const png = path.join(TMP, `${book.legacyId}-${page}.png`);
    let pages = 0;
    try {
      const out = execFileSync(RENDER, [pdf, png, String(page), '1400'], { encoding: 'utf8', timeout: 120000 });
      pages = parseInt((out.match(/pages=(\d+)/) || [])[1] || '0', 10);
    } catch {
      tried.push({ page: page + 1, reason: 'render failed' });
      break;
    }
    const a = await analyse(png);
    fs.rmSync(png, { force: true });
    tried.push({ page: page + 1, area: a.area, stdev: a.stdev, reason: a.reason });
    if (!a.blank) {
      const file = path.join(OUT, `${book.legacyId}.webp`);
      const m = await sharp(a.trimmed).metadata();
      const aspect = m.width / m.height;
      let img;
      if (aspect > (W / H) * 1.15) {
        // Wider than the card: cropping would cut the text off at the sides.
        // Fit the whole page and fill the gaps with a blurred copy of itself.
        const bg = await sharp(a.trimmed).resize(W, H, { fit: 'cover' }).blur(25).modulate({ brightness: 0.9 }).toBuffer();
        const fg = await sharp(a.trimmed).resize(W, H, { fit: 'inside' }).toBuffer();
        img = sharp(bg).composite([{ input: fg, gravity: 'center' }]);
      } else {
        img = sharp(a.trimmed).resize(W, H, { fit: 'cover', position: 'top' });
      }
      // v' = 1.8v - 204 keeps white at 255 and pulls grey ink much darker
      if (ov.darken) img = sharp(await img.toBuffer()).linear(1.8, -204);
      await img
        .modulate({ brightness: 1.02 })
        .sharpen({ sigma: 0.6 })
        .webp({ quality: 78 })
        .toFile(file);
      return { ok: true, page: page + 1, pages, bytes: fs.statSync(file).size, tried };
    }
    if (page + 1 >= pages) break;
  }
  return { ok: false, reason: 'no usable page', tried };
}

(async () => {
  const books = manifest.books;
  let done = 0;
  for (const b of books) {
    const file = path.join(OUT, `${b.legacyId}.webp`);
    if (!FORCE && results[b.legacyId]?.ok && fs.existsSync(file)) { done++; continue; }
    results[b.legacyId] = { title: b.title, ...(await coverFor(b)) };
    done++;
    if (done % 25 === 0) {
      fs.writeFileSync(resultsFile, JSON.stringify(results, null, 1));
      console.log(`${done}/${books.length}`);
    }
  }
  fs.writeFileSync(resultsFile, JSON.stringify(results, null, 1));
  fs.rmSync(TMP, { recursive: true, force: true });
  const vals = Object.values(results);
  const ok = vals.filter((r) => r.ok);
  const fromLater = ok.filter((r) => r.page > 1).length;
  const kb = ok.reduce((s, r) => s + r.bytes, 0) / 1024;
  console.log(`✓ ${ok.length}/${vals.length} covers (${fromLater} from page 2-3), avg ${(kb / (ok.length || 1)).toFixed(0)} KB, total ${(kb / 1024).toFixed(1)} MB`);
  const failed = Object.entries(results).filter(([, r]) => !r.ok);
  if (failed.length) console.log('No cover (keeps current):', failed.map(([id, r]) => `${id} (${r.reason})`).join(', '));
})();
