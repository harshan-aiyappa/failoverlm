import "@fontsource-variable/ibm-plex-sans";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { MOTION_COOKIE } from "@/lib/motion-cookie";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: { default: "FailoverLM console", template: "%s · FailoverLM" },
  applicationName: "FailoverLM console",
  description: "Routes, failovers, usage and a playground for the FailoverLM gateway.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f5f2" },
    { media: "(prefers-color-scheme: dark)", color: "#0e0d0c" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // "Reduce motion", chosen in the console: rendered on the server, so nothing moves before load.
  const reduce = (await cookies()).get(MOTION_COOKIE)?.value === "reduce";
  // This request's CSP nonce (proxy.ts), for next-themes' inline theme script.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning data-motion={reduce ? "reduce" : undefined}>
      {/* Extensions such as ColorZilla add attributes to <body> before React loads (cz-shortcut-listen);
          this ignores attribute differences on this one element, not in anything inside it. */}
      <body className="min-h-dvh font-sans" suppressHydrationWarning>
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
