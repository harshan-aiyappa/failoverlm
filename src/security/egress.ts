/**
 * Where the gateway may send requests (docs/learn/07, ADR 0006).
 *
 * Provider endpoints come from config only: no request field can name a URL,
 * so a tenant can't point the gateway at an internal address. On top of that:
 * - with `egress.allow` set, every provider's origin must be on it, so a
 *   config change can't quietly add a destination;
 * - link-local and cloud metadata addresses (169.254.0.0/16, fe80::/10,
 *   0.0.0.0) are refused even if listed;
 * - upstream calls never follow redirects (src/routing/attempt.ts), so a
 *   provider can't bounce the gateway, and its API key, somewhere else.
 *
 * Not covered: a listed host name whose DNS later points somewhere internal
 * (DNS rebinding). Pinning resolved addresses is the fix if that matters.
 */

/** Hosts that must never be called: link-local (cloud metadata lives at 169.254.169.254) and "any address". */
export function forbiddenHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "0.0.0.0" || host === "::" || host === "metadata.google.internal") return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^fe[89ab][0-9a-f]?:/.test(host)) return true;
  return false;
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
