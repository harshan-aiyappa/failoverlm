"use client";
import { Copy, Monitor, Moon, Search, Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useEffect } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut } from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { NAV } from "@/lib/nav";
import { useConsoleStore } from "@/lib/store";

const COMMANDS = [
  { label: "Copy: start the local test stack", text: "cd web && npm run stack" },
  { label: "Copy: list tenant keys", text: "npm run keys -- list" },
  { label: "Copy: start the observability stack", text: "docker compose --profile observability up -d" },
];

/** ⌘K / Ctrl+K: go anywhere, switch theme, copy the commands the console can't run for you. */
export function CommandPalette() {
  const open = useConsoleStore((state) => state.paletteOpen);
  const setOpen = useConsoleStore((state) => state.setPaletteOpen);
  const router = useRouter();
  const { setTheme } = useTheme();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen(!useConsoleStore.getState().paletteOpen);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);

  const run = (action: () => void) => {
    setOpen(false);
    action();
  };

  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Command palette" description="Go to a page, change the theme or copy a command">
      <CommandInput placeholder="Go to, switch, copy…" />
      <CommandList>
        <CommandEmpty>Nothing matches. Try a page name, “dark” or “keys”.</CommandEmpty>
        {NAV.map((group) => (
          <CommandGroup key={group.label} heading={group.label}>
            {group.items.map((item) => (
              <CommandItem key={item.href} value={`${item.title} ${item.keywords.join(" ")}`} onSelect={() => run(() => router.push(item.href))}>
                <item.icon aria-hidden="true" />
                <span>{item.title}</span>
                <span className="ml-auto hidden truncate pl-4 text-xs text-muted-foreground sm:inline">{item.summary}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
        <CommandSeparator />
        <CommandGroup heading="Theme">
          <CommandItem value="theme light" onSelect={() => run(() => setTheme("light"))}>
            <Sun aria-hidden="true" /> Light theme
          </CommandItem>
          <CommandItem value="theme dark" onSelect={() => run(() => setTheme("dark"))}>
            <Moon aria-hidden="true" /> Dark theme
          </CommandItem>
          <CommandItem value="theme system" onSelect={() => run(() => setTheme("system"))}>
            <Monitor aria-hidden="true" /> Match the system
          </CommandItem>
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Commands to run yourself">
          {COMMANDS.map((command) => (
            <CommandItem
              key={command.text}
              value={command.label}
              onSelect={() =>
                run(() => {
                  void navigator.clipboard.writeText(command.text).then(
                    () => toast.success("Copied", { description: command.text }),
                    () => toast.error("Couldn't copy: the browser refused"),
                  );
                })
              }
            >
              <Copy aria-hidden="true" />
              <span>{command.label}</span>
              <CommandShortcut className="hidden font-mono sm:inline">{command.text}</CommandShortcut>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}

export function CommandTrigger() {
  const setOpen = useConsoleStore((state) => state.setPaletteOpen);
  return (
    <Button variant="outline" size="sm" className="gap-2 text-muted-foreground" onClick={() => setOpen(true)} aria-keyshortcuts="Control+K Meta+K" aria-haspopup="dialog">
      <Search aria-hidden="true" />
      <span className="sr-only md:not-sr-only">Search</span>
      <Kbd className="hidden md:inline-flex">⌘K</Kbd>
    </Button>
  );
}
