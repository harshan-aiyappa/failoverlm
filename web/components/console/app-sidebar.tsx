"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useRangeHref } from "@/components/console/range-picker";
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
  const rangeHref = useRangeHref();
  const [scroller, moreBelow] = useMoreBelow<HTMLDivElement>();
  return (
    <Sidebar collapsible="icon" variant="sidebar">
      {/* On a phone the sheet scrolls as a whole, links first and the status card after them, so the card never
          covers the Tools group; a fade at the bottom says there's more. On desktop the links scroll above a fixed card. */}
      <div ref={scroller} className="relative flex min-h-0 flex-1 flex-col max-lg:no-scrollbar max-lg:overflow-y-auto">
      {/* The home link and the page links are one navigation landmark; the status card below is its own region. */}
      <nav id={SIDEBAR_NAV_ID} aria-label="Console" className="flex min-h-0 flex-1 flex-col max-lg:flex-none">
      <SidebarHeader className="h-14 justify-center border-b border-sidebar-border px-3">
        <Link href={rangeHref("/")} className="flex min-h-11 items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:[&_[data-wordmark]]:sr-only">
          <Wordmark />
        </Link>
      </SidebarHeader>
      <SidebarContent className="max-lg:overflow-visible">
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
                      <Link href={rangeHref(item.href)} aria-current={active?.href === item.href ? "page" : undefined} onClick={() => isMobile && closeMobileForNavigation()}>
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
      {isMobile && moreBelow ? <div aria-hidden="true" data-more-below className="pointer-events-none sticky bottom-0 -mt-10 h-10 shrink-0 bg-gradient-to-t from-sidebar to-transparent" /> : null}
      </div>
      <SidebarRail />
    </Sidebar>
  );
}

/** Whether the element can scroll further down: for the fade that hints at more links below. */
function useMoreBelow<T extends HTMLElement>() {
  // A callback ref: on a phone the sheet's content mounts only when the sheet opens, after this component.
  const [element, ref] = useState<T | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (!element) return;
    const check = () => setMore(element.scrollHeight - element.scrollTop - element.clientHeight > 4);
    check();
    element.addEventListener("scroll", check, { passive: true });
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", check);
      observer.disconnect();
    };
  }, [element]);
  return [ref, more] as const;
}
