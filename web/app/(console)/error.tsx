"use client";
import Link from "next/link";
import { useEffect } from "react";
import { PageHeader } from "@/components/console/page-header";
import { Button } from "@/components/ui/button";

/**
 * A page threw while drawing. This is the console failing, not the gateway: the console is a separate
 * process that only reads the gateway, so requests through the gateway carry on either way.
 */
export default function ConsoleError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  // Server errors arrive with a digest that matches the console's server log; never show the raw message.
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : undefined;
  return (
    <>
      <PageHeader
        title="This page didn't load"
        lead="Something in the console went wrong while drawing this page. The gateway isn't affected: the console only reads from it. Try again, or check the data sources in Settings."
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => retry()}>Try again</Button>
        <Button variant="outline" asChild>
          <Link href="/settings#sources">Check data sources</Link>
        </Button>
      </div>
      {digest ? <p className="mt-4 font-mono text-xs text-muted-foreground">Error id {digest} (it matches the console's server log)</p> : null}
    </>
  );
}
