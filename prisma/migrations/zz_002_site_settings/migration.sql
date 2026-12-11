-- Site settings edited by the super admin: one row holding a JSON document.
-- Prefixed "zz_002" so it runs after zz_001 (migrations apply in lexical order).
CREATE TABLE IF NOT EXISTS "SiteSettings" (
    "id"          INTEGER      NOT NULL DEFAULT 1,
    "data"        JSONB        NOT NULL,
    "updatedAt"   TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,
    CONSTRAINT "SiteSettings_pkey" PRIMARY KEY ("id")
);
