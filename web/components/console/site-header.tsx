"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment } from "react";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { NAV, navItemFor } from "@/lib/nav";
import { CommandTrigger } from "./command-palette";
import { LogoTile } from "./logo";
import { ThemeToggle } from "./theme-toggle";

export function SiteHeader() {
  const pathname = usePathname();
  const item = navItemFor(pathname);
  const group = NAV.find((g) => g.items.some((i) => i.href === item?.href));
  const crumbs = [group?.label, item?.title].filter((value): value is string => value !== undefined);
  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/70 md:px-4">
      <SidebarTrigger aria-label="Show or hide the navigation" />
      {/* Below lg the sidebar is a sheet, so the mark lives here too. */}
      <Link href="/" aria-label="FailoverLM Console, Overview" className="-mx-2.5 grid size-11 place-items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden">
        <LogoTile className="size-6 [&_svg]:size-4" />
      </Link>
      <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-5" />
      <Breadcrumb className="min-w-0">
        <BreadcrumbList className="flex-nowrap">
          <BreadcrumbItem className="hidden sm:inline-flex">
            <BreadcrumbLink asChild>
              <Link href="/">Console</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          {crumbs.map((crumb, index) => (
            <Fragment key={crumb}>
              <BreadcrumbSeparator className="hidden sm:inline-flex" />
              <BreadcrumbItem className={index === 0 && crumbs.length > 1 ? "hidden sm:inline-flex" : "min-w-0"}>
                {index === crumbs.length - 1 ? <BreadcrumbPage className="truncate">{crumb}</BreadcrumbPage> : <span>{crumb}</span>}
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      <div className="ml-auto flex items-center gap-1.5">
        <CommandTrigger />
        <ThemeToggle />
      </div>
    </header>
  );
}
