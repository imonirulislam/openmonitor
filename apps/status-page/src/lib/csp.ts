const IS_DEV = process.env.NODE_ENV === "development";
const IS_PROD = process.env.NODE_ENV === "production";

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

const API_ORIGIN = originOf(process.env.NEXT_PUBLIC_API_URL);

export function newNonce(): string {
  return btoa(crypto.randomUUID());
}

export function isHttpsRequest(protocol: string, forwardedProto: string | null): boolean {
  if (forwardedProto) return forwardedProto.split(",")[0]?.trim().toLowerCase() === "https";
  return protocol === "https:";
}

export function buildCsp({ nonce, https }: { nonce: string; https: boolean }): string {
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${IS_DEV ? " 'unsafe-eval'" : ""}`,
    // No nonce here: one would switch 'unsafe-inline' off and drop tenant CSS and every style attribute.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: https:${https ? "" : " http:"}`,
    "font-src 'self'",
    ["connect-src 'self'", API_ORIGIN, IS_DEV ? "ws:" : null].filter(Boolean).join(" "),
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'",
  ];
  if (IS_PROD && https) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}
