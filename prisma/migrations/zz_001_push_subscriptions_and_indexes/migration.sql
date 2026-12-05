-- Reconciles the database with prisma/schema.prisma.
--
-- Migration folders have no timestamps and are applied in lexical order, so
-- this folder is prefixed "zz_" to run after every existing migration.
-- Every statement is idempotent so it is safe on databases where some of
-- these objects were already created by hand.

-- ── PushSubscription ────────────────────────────────────────────────
-- "add_push_subscriptions" only drops this table and no migration ever
-- created it, so fresh databases had no PushSubscription table.
CREATE TABLE IF NOT EXISTS "PushSubscription" (
    "id"        TEXT         NOT NULL,
    "endpoint"  TEXT         NOT NULL,
    "p256dh"    TEXT         NOT NULL,
    "auth"      TEXT         NOT NULL,
    "userId"    TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

-- Normalise a table that may have been created manually from the old
-- src/prisma migration (TIMESTAMP without precision, DB-side uuid default).
-- Prisma generates ids client-side (@default(uuid())).
ALTER TABLE "PushSubscription" ALTER COLUMN "id" DROP DEFAULT;
ALTER TABLE "PushSubscription" ALTER COLUMN "createdAt" TYPE TIMESTAMP(3);
ALTER TABLE "PushSubscription" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP;

CREATE UNIQUE INDEX IF NOT EXISTS "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");

-- ── Book ─────────────────────────────────────────────────────────────
-- schema.prisma declares @default(DRAFT); the init migration set PENDING.
ALTER TABLE "Book" ALTER COLUMN "status" SET DEFAULT 'DRAFT';

CREATE INDEX IF NOT EXISTS "Book_scholarId_idx"    ON "Book"("scholarId");
CREATE INDEX IF NOT EXISTS "Book_uploadedById_idx" ON "Book"("uploadedById");

-- ── Scholar.userId foreign key ──────────────────────────────────────
-- Prisma expects ON UPDATE CASCADE (its default); scholar_claim_system
-- created the constraint without it.
ALTER TABLE "Scholar" DROP CONSTRAINT IF EXISTS "Scholar_userId_fkey";
ALTER TABLE "Scholar" ADD CONSTRAINT "Scholar_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── Role enum: remove the obsolete AUTHOR value ─────────────────────
-- add_author_system added AUTHOR; scholar_claim_system migrated those users
-- to SCHOLAR but PostgreSQL cannot drop an enum value in place, so the type
-- is rebuilt. Skipped entirely when AUTHOR is already gone.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'Role' AND e.enumlabel = 'AUTHOR'
  ) THEN
    UPDATE "User" SET "role" = 'SCHOLAR' WHERE "role" = 'AUTHOR';

    CREATE TYPE "Role_new" AS ENUM ('USER', 'SCHOLAR', 'ADMIN', 'SUPER_ADMIN');
    ALTER TABLE "User" ALTER COLUMN "role" DROP DEFAULT;
    ALTER TABLE "User" ALTER COLUMN "role" TYPE "Role_new" USING ("role"::text::"Role_new");
    ALTER TYPE "Role" RENAME TO "Role_old";
    ALTER TYPE "Role_new" RENAME TO "Role";
    DROP TYPE "Role_old";
    ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'USER';
  END IF;
END $$;
