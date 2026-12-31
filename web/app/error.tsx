"use client";
import ConsoleError from "./(console)/error";

/**
 * Errors in the console's own layout (the sidebar, the header, the command palette) happen above the
 * pages' error boundary, so they land here, inside the root layout but without the console's shell.
 */
export default function RootError(props: { error: unknown; retry: () => void }) {
  return (
    <main id="main" tabIndex={-1} className="mx-auto w-full max-w-3xl px-4 py-10 outline-none md:px-6">
      <ConsoleError {...props} />
    </main>
  );
}
