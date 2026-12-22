"use client";
import "./globals.css";
import ConsoleError from "./(console)/error";

/** The last resort: an error in the root layout itself. It replaces the whole document, so it brings its own. */
export default function GlobalError(props: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body className="min-h-dvh font-sans">
        <title>Error · FailoverLM</title>
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-3xl px-4 py-10 outline-none md:px-6">
          <ConsoleError {...props} />
        </main>
      </body>
    </html>
  );
}
