import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/console/page-header";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <>
      {/* The metadata export sets the title in the server's HTML; browsers get the streamed metadata of the
          layout instead, so React's <title> sets it there as well. */}
      <title>Page not found · FailoverLM</title>
      <PageHeader
        title="Page not found"
        lead={
          <>
            There's no console page at this address. The pages are in the sidebar, or press <Kbd>Ctrl</Kbd> <Kbd>K</Kbd> (<Kbd>⌘</Kbd> <Kbd>K</Kbd> on a Mac) to
            find one.
          </>
        }
      />
      <Button asChild>
        <Link href="/">Go to Overview</Link>
      </Button>
    </>
  );
}
