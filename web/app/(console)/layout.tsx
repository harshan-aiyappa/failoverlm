import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { cookies } from "next/headers";
import { AppSidebar } from "@/components/console/app-sidebar";
import { Backdrop } from "@/components/console/backdrop";
import { CommandPalette } from "@/components/console/command-palette";
import { SiteHeader } from "@/components/console/site-header";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { keys } from "@/lib/query-keys";
import { readEnv } from "@/lib/server/env";
import { configEnvelope } from "@/lib/server/envelopes";

export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const open = (await cookies()).get("sidebar_state")?.value !== "false";
  // The config is a local file read: seed the client cache with it, so every panel built from it is
  // on the first paint (no placeholder that the page then jumps past).
  const seed = new QueryClient();
  seed.setQueryData(keys.config, await configEnvelope());
  return (
    <HydrationBoundary state={dehydrate(seed)}>
      <SidebarProvider defaultOpen={open}>
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
        >
          Skip to content
        </a>
        <AppSidebar fixtures={readEnv().FAILOVERLM_CONSOLE_FIXTURES === "1"} />
        <SidebarInset className="min-w-0">
          <Backdrop />
          <SiteHeader />
          <main id="main" tabIndex={-1} className="relative mx-auto w-full max-w-[1400px] min-w-0 flex-1 px-4 pt-5 pb-16 outline-none md:px-6 md:pt-7">
            {children}
          </main>
        </SidebarInset>
        <CommandPalette />
      </SidebarProvider>
    </HydrationBoundary>
  );
}
