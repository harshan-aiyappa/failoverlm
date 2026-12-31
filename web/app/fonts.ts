import localFont from "next/font/local";

/**
 * IBM Plex, served by Next from the fontsource packages' files. Only the Latin sans is preloaded: it
 * sets nearly every word on a page, and while it loads, text shows in Arial resized to Plex's metrics,
 * so nothing moves when it swaps in. Latin Extended (names such as Łódź or Ştefan) is fetched only when
 * a page has such a letter; other scripts show in that resized fallback. Mono (ids, keys, commands) is
 * small and below the fold of most pages, so it isn't preloaded.
 */
// Next reads these options at build time, so each is written out in full: the unicode ranges are
// fontsource's Latin and Latin Extended subsets.

export const plexSans = localFont({
  src: "../node_modules/@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2",
  weight: "100 700",
  display: "swap",
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD" }],
  adjustFontFallback: "Arial",
  variable: "--font-plex-sans",
});

export const plexSansExt = localFont({
  src: "../node_modules/@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-ext-wght-normal.woff2",
  weight: "100 700",
  display: "swap",
  declarations: [{ prop: "unicode-range", value: "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF" }],
  preload: false,
  adjustFontFallback: false,
  variable: "--font-plex-sans-ext",
});

export const plexMono = localFont({
  src: [
    { path: "../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2", weight: "400" },
    { path: "../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2", weight: "500" },
  ],
  display: "swap",
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD" }],
  preload: false,
  adjustFontFallback: false,
  variable: "--font-plex-mono",
});

export const plexMonoExt = localFont({
  src: [
    { path: "../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-ext-400-normal.woff2", weight: "400" },
    { path: "../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-ext-500-normal.woff2", weight: "500" },
  ],
  display: "swap",
  declarations: [{ prop: "unicode-range", value: "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF" }],
  preload: false,
  adjustFontFallback: false,
  variable: "--font-plex-mono-ext",
});

/** On <html>: sets the four variables that globals.css's --font-sans and --font-mono read. */
export const fontVariables = [plexSans.variable, plexSansExt.variable, plexMono.variable, plexMonoExt.variable].join(" ");
