/**
 * Where the gateway may send requests (docs/learn/07, ADR 0006).
 *
 * Provider endpoints come from config only: no request field can name a URL,
 * so a tenant can't point the gateway at an internal address. On top of that:
 * - with `egress.allow` set, every provider's origin must be on it, so a
 *   config change can't quietly add a destination;
 * - link-local and cloud metadata addresses (169.254.0.0/16, fe80::/10,
 *   0.0.0.0, AWS's IPv6 fd00:ec2::254) are refused even if listed, also
 *   when an IPv4 address is written as IPv6 (::ffff:169.254.169.254);
 * - upstream calls never follow redirects (src/routing/attempt.ts), so a
 *   provider can't bounce the gateway, and its API key, somewhere else.
 *
 * Not covered: a listed host name whose DNS later points somewhere internal
 * (DNS rebinding). Pinning resolved addresses is the fix if that matters.
 */

/**
 * Hosts that must never be called: link-local (cloud metadata lives at 169.254.169.254, and at
 * fd00:ec2::254 on AWS's IPv6) and "any address". Expects a hostname as `new URL()` writes it,
 * which has already turned other IPv4 spellings (2852039166, 0xa9.254.169.254) into dotted form.
 */
export function forbiddenHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "0.0.0.0" || host === "::" || host === "metadata.google.internal" || host === "fd00:ec2::254") return true;
  const ipv4 = embeddedIPv4(host) ?? host;
  if (ipv4 === "0.0.0.0" || /^169\.254\.\d{1,3}\.\d{1,3}$/.test(ipv4)) return true;
  if (/^fe[89ab][0-9a-f]?:/.test(host)) return true;
  return false;
}

/**
 * The IPv4 address inside an IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d) IPv6
 * address, in either spelling: URL writes [::ffff:169.254.169.254] as [::ffff:a9fe:a9fe].
 */
function embeddedIPv4(host: string): string | undefined {
  const match = /^::(?:ffff:)?(?:(\d{1,3}(?:\.\d{1,3}){3})|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(host);
  if (match === null) return undefined;
  if (match[1] !== undefined) return match[1];
  const high = Number.parseInt(match[2] ?? "0", 16);
  const low = Number.parseInt(match[3] ?? "0", 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/** "https://openrouter.ai/api/v1" → "https://openrouter.ai" (default ports dropped, as URL does). */
export function originOf(url: string): string {
  return new URL(url).origin;
}

/**
 * Problems with the providers' addresses, for config validation. `allow` is the
 * list of origins (scheme, host and port) the gateway may call, if set.
 */
export function egressProblems(providers: Readonly<Record<string, { baseUrl: string }>>, allow: readonly string[] | undefined): string[] {
  const problems: string[] = [];
  const allowed = allow === undefined ? undefined : new Set(allow.map(originOf));
  for (const [name, provider] of Object.entries(providers)) {
    const url = new URL(provider.baseUrl);
    if (forbiddenHost(url.hostname)) problems.push(`providers.${name}: ${url.host} is a link-local or metadata address, never allowed`);
    else if (allowed !== undefined && !allowed.has(url.origin)) problems.push(`providers.${name}: ${url.origin} is not in egress.allow`);
    if (url.username !== "" || url.password !== "") problems.push(`providers.${name}: put credentials in apiKeyEnv, not in the URL`);
  }
  for (const origin of allow ?? []) {
    if (forbiddenHost(new URL(origin).hostname)) problems.push(`egress.allow: ${origin} is a link-local or metadata address, never allowed`);
  }
  return problems;
}
