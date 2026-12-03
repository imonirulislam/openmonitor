export function newNonce(): string {
  return btoa(crypto.randomUUID());
}

export function isHttpsRequest(protocol: string, forwardedProto: string | null): boolean {
  if (forwardedProto) return forwardedProto.split(",")[0]?.trim().toLowerCase() === "https";
  return protocol === "https:";
}

export function buildCsp({
  nonce,
  https,
  mode = process.env.NODE_ENV,
}: {
  nonce: string;
  https: boolean;
  mode?: string;
}): string {
  const dev = mode === "development";
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // No nonce here: one would switch 'unsafe-inline' off and drop tenant CSS and every style attribute.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: https:${https ? "" : " http:"}`,
    "font-src 'self'",
    // The browser talks to this origin only; the API is reached through /api/history.
    `connect-src 'self'${dev ? " ws:" : ""}`,
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'",
  ];
  if (mode === "production" && https) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}
