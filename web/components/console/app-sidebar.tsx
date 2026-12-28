"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  SIDEBAR_NAV_ID,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { NAV, navItemFor } from "@/lib/nav";
import { Wordmark } from "./logo";
import { SourcesSummary } from "./sources-summary";

/** `fixtures`: from the server's environment, so the sidebar says so on the first paint. */
export function AppSidebar({ fixtures }: { fixtures: boolean }) {
  const pathname = usePathname();
  const active = navItemFor(pathname);
  const { isMobile, closeMobileForNavigation } = useSidebar();
  return (
    <Sidebar collapsible="icon" variant="sidebar">
      {/* The home link and the page links are one navigation landmark; the status card below is its own region. */}
      <nav id={SIDEBAR_NAV_ID} aria-label="Console" className="flex min-h-0 flex-1 flex-col">
      <SidebarHeader className="h-14 justify-center border-b border-sidebar-border px-3">
        <Link href="/" className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:[&_[data-wordmark]]:sr-only">
          <Wordmark />
        </Link>
      </SidebarHeader>
      <SidebarContent>
        {NAV.map((group) => (
          <SidebarGroup key={group.label}>
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map((item) => (
                  <SidebarMenuItem key={item.href}>
                    <SidebarMenuButton
                      asChild
                      isActive={active?.href === item.href}
                      tooltip={item.title}
                      // The track you're on: a signal-coloured rail at the left edge, beside the tinted row.
                      className="relative data-active:before:absolute data-active:before:inset-y-1.5 data-active:before:left-0 data-active:before:w-0.5 data-active:before:rounded-full data-active:before:bg-signal data-active:[&>svg]:text-signal"
                    >
                      <Link href={item.href} aria-current={active?.href === item.href ? "page" : undefined} onClick={() => isMobile && closeMobileForNavigation()}>
                        <item.icon aria-hidden="true" />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      </nav>
      <SidebarFooter className="border-t border-sidebar-border group-data-[collapsible=icon]:hidden">
        <SourcesSummary fixtures={fixtures} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
