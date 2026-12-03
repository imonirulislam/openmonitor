/** Postgres unique_violation. Newer drizzle wraps the driver error, so the code may sit on `cause`. */
export function isUniqueViolation(err: unknown): boolean {
  for (const e of [err, (err as { cause?: unknown } | null)?.cause]) {
    if (typeof e === "object" && e !== null && (e as { code?: unknown }).code === "23505") {
      return true;
    }
  }
  return false;
}
