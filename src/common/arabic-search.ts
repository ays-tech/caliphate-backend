import { Prisma } from '@prisma/client';

// Arabic-tolerant search. Readers often type without hamza or vowel marks,
// or use ه / ي for ة / ى, so "احياء" must find "إحياء" and "كفايه" must find "كفاية".
// The same folding is applied to the query (here) and to the stored text (in SQL).

// Vowel marks (tashkeel), Quranic marks, superscript alef, tatweel
const MARKS = '[ؐ-ًؚ-ٰٟۖ-ۭـ]';
const FROM = 'أإآٱةىؤئ';
const TO   = 'ااااهيوي';

export function foldArabic(s: string): string {
  let out = s.toLowerCase().replace(new RegExp(MARKS, 'g'), '');
  for (let i = 0; i < FROM.length; i++) out = out.split(FROM[i]).join(TO[i]);
  return out.replace(/\s+/g, ' ').trim();
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => '\\' + c);

/** SQL that folds a text column the same way foldArabic folds the query. */
const foldSql = (col: Prisma.Sql) =>
  Prisma.sql`translate(regexp_replace(lower(${col}), ${MARKS}, '', 'g'), ${FROM}, ${TO})`;

/**
 * Ids of books whose title or scholar name contains every word of `search`,
 * ignoring case, Arabic vowel marks and hamza/ta-marbuta/alef-maqsura spelling.
 * Returns null when the search has no usable words.
 */
export async function searchBookIds(
  prisma: { $queryRaw: (q: Prisma.Sql) => Promise<unknown> },
  search: string,
): Promise<string[] | null> {
  const words = foldArabic(search).split(' ').filter(Boolean).slice(0, 8);
  if (!words.length) return null;
  const haystack = foldSql(Prisma.sql`b."title" || ' ' || coalesce(s."name", '')`);
  const conditions = words.map((w) => Prisma.sql`${haystack} LIKE ${'%' + escapeLike(w) + '%'}`);
  const rows = (await prisma.$queryRaw(Prisma.sql`
    SELECT b."id" FROM "Book" b LEFT JOIN "Scholar" s ON s."id" = b."scholarId"
    WHERE ${Prisma.join(conditions, ' AND ')}
  `)) as { id: string }[];
  return rows.map((r) => r.id);
}
