/**
 * An env var read when the request runs. `process.env.NEXT_PUBLIC_X` written
 * out is replaced at build time, and the image is built without these set.
 */
export function runtimeEnv(name: string): string | undefined {
  const value = process.env[name];
  return value?.trim() ? value.trim() : undefined;
}

/** The API origin a visitor's browser can reach, which is not the internal API_URL. */
export function publicApiOrigin(): string | null {
  const configured = runtimeEnv("NEXT_PUBLIC_API_URL");
  if (!configured) return process.env.NODE_ENV === "production" ? null : "http://localhost:5002";
  try {
    const url = new URL(configured);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}
