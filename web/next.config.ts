import type { NextConfig } from "next";

/**
 * The console has no sign-in yet (docs/console/integration-gaps.md, console-login): it listens on
 * 127.0.0.1 only (see package.json). These headers keep it from being framed, sniffed or leaking
 * its URLs to other sites.
 */
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  // Keeps `next dev` from writing extra files into the project.
  agentRules: false,
  experimental: { agentUpgrade: false, agentFeedback: false },
  // web/ is its own package inside the gateway's repo: its root, not the repo's (two lockfiles).
  turbopack: { root: import.meta.dirname },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default config;
