import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, newNonce } from "@/lib/csp";

/**
 * Sets the Content Security Policy on every page, with a nonce made for this request (lib/csp.ts).
 * The policy goes on the request too: Next reads the nonce from it and puts it on its own scripts,
 * and the root layout passes it to next-themes for its inline theme script (x-nonce).
 */
export function proxy(request: NextRequest) {
  const nonce = newNonce();
  const csp = buildCsp(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      // Pages only: not the JSON API, static files or prefetches (they run no scripts of their own).
      source: "/((?!api|_next/static|_next/image|favicon.ico|icon.svg|apple-icon).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
