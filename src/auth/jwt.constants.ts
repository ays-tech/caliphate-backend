// ── JWT secret ──────────────────────────────────────────────────────────
// No fallback: a missing secret must fail loudly, never sign with a default.
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET environment variable is not set');
  return secret;
}
