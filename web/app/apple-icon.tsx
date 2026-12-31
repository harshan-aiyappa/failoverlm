import { ImageResponse } from "next/og";

/** The home-screen icon: the favicon's mark on a 180 px tile, rendered once at build (big enough to keep the stub). */
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#1c1a18" }}>
        <svg width="132" height="132" viewBox="0 0 32 32">
          <path d="M6 12h8" stroke="#5ac8e0" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M19.5 12h2" stroke="#5ac8e0" strokeOpacity="0.35" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M14 12l5.5 8.5H26" stroke="#b7a0fb" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <circle cx="14" cy="12" r="2.1" fill="#f4f1ec" />
        </svg>
      </div>
    ),
    size,
  );
}
