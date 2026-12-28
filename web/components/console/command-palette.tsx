"use client";
import { Copy, Monitor, Moon, Pause, Play, Search, Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Fragment, useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut } from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { commandFilter } from "@/lib/command-filter";
import { useMotion } from "@/lib/motion";
import { NAV } from "@/lib/nav";
import { useConsoleStore } from "@/lib/store";

const COMMANDS = [
  { label: "Copy: start the local test stack", text: "cd web && npm run stack" },
  { label: "Copy: list tenant keys", text: "npm run keys -- list" },
  { label: "Copy: start the observability stack", text: "docker compose --profile observability up -d" },
];

/** ⌘K / Ctrl+K: go anywhere, switch theme or motion, copy the commands the console can't run for you. */
export function CommandPalette() {
  const open = useConsoleStore((state) => state.paletteOpen);
  const setOpen = useConsoleStore((state) => state.setPaletteOpen);
  const router = useRouter();
  const { setTheme } = useTheme();
  const [motion, setMotion] = useMotion();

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

  const sections: Section[] = [
    ...NAV.map((group) => ({
      heading: group.label,
      entries: group.items.map((item) => ({
        id: item.href,
        value: item.title,
        keywords: item.keywords,
        select: () => router.push(item.href),
        content: (
          <>
            <item.icon aria-hidden="true" />
            <span>{item.title}</span>
            <span className="ml-auto hidden truncate pl-4 text-xs text-muted-foreground sm:inline">{item.summary}</span>
          </>
        ),
      })),
    })),
    {
      heading: "Theme and motion",
      entries: [
        { id: "theme-light", value: "theme light", select: () => setTheme("light"), content: <><Sun aria-hidden="true" /> Light theme</> },
        { id: "theme-dark", value: "theme dark", select: () => setTheme("dark"), content: <><Moon aria-hidden="true" /> Dark theme</> },
        { id: "theme-system", value: "theme system", select: () => setTheme("system"), content: <><Monitor aria-hidden="true" /> Match the system</> },
        motion === "reduce"
          ? { id: "motion-system", value: "allow motion", keywords: ["animation", "motion", "system"], select: () => setMotion("system"), content: <><Play aria-hidden="true" /> Allow motion (as the system sets it)</> }
          : { id: "motion-reduce", value: "reduce motion", keywords: ["animation", "stop", "pause"], select: () => setMotion("reduce"), content: <><Pause aria-hidden="true" /> Reduce motion</> },
      ],
    },
    {
      heading: "Commands to run yourself",
      entries: COMMANDS.map((command) => ({
        id: command.text,
        value: command.label,
        select: () =>
          void navigator.clipboard.writeText(command.text).then(
            () => toast.success("Copied", { description: command.text }),
            // Nothing on screen holds the command, so the toast carries it, to select by hand.
            () => toast.error("Couldn't copy: the browser refused", { description: command.text }),
          ),
        content: (
          <>
            <Copy aria-hidden="true" />
            <span>{command.label}</span>
            <CommandShortcut className="hidden font-mono sm:inline">{command.text}</CommandShortcut>
          </>
        ),
      })),
    },
  ];

  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Command palette" description="Go to a page, change the theme or motion, or copy a command">
      <PaletteBody sections={sections} run={run} />
    </CommandDialog>
  );
}

interface Entry {
  id: string;
  value: string;
  keywords?: string[];
  select: () => void;
  content: ReactNode;
}

interface Section {
  heading: string;
  entries: Entry[];
}

/**
 * Inside the dialog, so it mounts fresh (empty search) each time the palette opens. With nothing typed
 * the entries show in their groups; once something is typed they show as one list, best match first.
 * cmdk 1.1.1 ranks entries inside a group but never reorders the groups themselves (it looks groups up by
 * an id their markup doesn't carry), so a weak match in an earlier group would sit above a strong one.
 */
function PaletteBody({ sections, run }: { sections: Section[]; run: (action: () => void) => void }) {
  const [search, setSearch] = useState("");
  const item = (entry: Entry) => (
    <CommandItem key={entry.id} value={entry.value} keywords={entry.keywords} onSelect={() => run(entry.select)}>
      {entry.content}
    </CommandItem>
  );
  return (
    // cmdk's input, list and items read their state from this root; without it they crash on open.
    <Command loop label="Command palette" filter={commandFilter}>
      <CommandInput placeholder="Go to, switch, copy…" value={search} onValueChange={setSearch} />
      <CommandList>
        <CommandEmpty>Nothing matches. Try a page name, “dark” or “keys”.</CommandEmpty>
        {search.trim() === ""
          ? sections.map((section, index) => (
              <Fragment key={section.heading}>
                {index >= NAV.length ? <CommandSeparator /> : null}
                <CommandGroup heading={section.heading}>{section.entries.map(item)}</CommandGroup>
              </Fragment>
            ))
          : sections.flatMap((section) => section.entries).map(item)}
      </CommandList>
    </Command>
  );
}

export function CommandTrigger() {
  const setOpen = useConsoleStore((state) => state.setPaletteOpen);
  // Safari doesn't focus a button that is clicked, so the palette wouldn't know where to give focus back
  // on close. Take focus first, as every other browser already has.
  const open = (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.focus({ preventScroll: true });
    setOpen(true);
  };
  return (
    <Button variant="outline" size="sm" className="gap-2 text-muted-foreground" onClick={open} aria-keyshortcuts="Control+K Meta+K" aria-haspopup="dialog">
      <Search aria-hidden="true" />
      <span className="sr-only md:not-sr-only">Search</span>
      <Kbd className="hidden md:inline-flex">⌘K</Kbd>
    </Button>
  );
}
