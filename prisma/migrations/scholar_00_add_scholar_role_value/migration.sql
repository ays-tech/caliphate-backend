-- Prerequisite for "scholar_claim_system".
--
-- That migration runs `ALTER TYPE "Role" ADD VALUE 'SCHOLAR'` and then
-- `UPDATE "User" SET "role" = 'SCHOLAR' ...` in the same transaction, which
-- PostgreSQL rejects on a fresh database ("unsafe use of new value").
-- Prisma applies each migration folder in its own transaction and in lexical
-- order, so this folder ("scholar_00_...") commits the enum value first.
--
-- Idempotent: a no-op on databases where SCHOLAR already exists.
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'SCHOLAR';
