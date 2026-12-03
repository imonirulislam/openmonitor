const IS_DEV = process.env.NODE_ENV === "development";
const IS_PROD = process.env.NODE_ENV === "production";

export function newNonce(): string {
  return btoa(crypto.randomUUID());
}

export function isHttpsRequest(protocol: string, forwardedProto: string | null): boolean {
  if (protocol === "https:") return true;
  return forwardedProto?.split(",")[0]?.trim().toLowerCase() === "https";
}

export function buildCsp({ nonce, https }: { nonce: string; https: boolean }): string {
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${IS_DEV ? " 'unsafe-eval'" : ""}`,
    // No nonce here: one would switch 'unsafe-inline' off and drop every style attribute.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https:${https ? "" : " http:"}`,
    "font-src 'self'",
    `connect-src 'self'${IS_DEV ? " ws:" : ""}`,
    "frame-ancestors 'none'",
    // An SSO provider's origin has to be added here, see the add-auth-provider skill.
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'",
  ];
  if (IS_PROD && https) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}
