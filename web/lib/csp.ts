/**
 * The console's Content Security Policy, built per request with a fresh nonce (proxy.ts).
 *
 * - Scripts: only this origin's, and only those carrying the nonce or loaded by one ('strict-dynamic').
 *   Next puts the nonce on its own scripts; next-themes gets it for its inline theme script. No
 *   'unsafe-inline' for scripts. 'unsafe-eval' only in development, where React needs it for its
 *   error overlays; never in a production build.
 * - Styles: 'unsafe-inline', on purpose. The console sets style attributes (chart heights, the
 *   backdrop's signals, toasts), which a nonce can't cover, and listing a nonce would switch
 *   'unsafe-inline' off. An injected style can't run code; scripts stay strict.
 * - Everything else: this origin only. No frames of this page anywhere, no plugins, no <base> or
 *   form posts elsewhere. Data and blob images for icons and chart exports.
 * - No upgrade-insecure-requests: the console serves plain http on loopback (gap console-login).
 */
export function buildCsp(nonce: string, dev: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    // The dev server's hot reload is a websocket to this origin.
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** A nonce: 128 random bits, base64. Unpredictable and new on every request. */
export function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}
