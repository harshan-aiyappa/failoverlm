"use client";
import { Copy, Monitor, Moon, Pause, Play, Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useCommandState } from "cmdk";
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { toast } from "sonner";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { useRangeHref } from "@/components/console/range-picker";
import { commandFilter } from "@/lib/command-filter";
import { useMotion } from "@/lib/motion";
import { NAV } from "@/lib/nav";
import { useConsoleStore } from "@/lib/store";

const COMMANDS = [
  { label: "Copy: start the local test stack", text: "cd web && npm run stack" },
  { label: "Copy: list tenant keys", text: "npm run keys -- list" },
  { label: "Copy: start the observability stack", text: "docker compose --profile observability up -d" },
];

/**
 * The palette's dialog: go anywhere, switch theme or motion, copy the commands the console can't run for
 * you. Its own chunk (cmdk and the dialog), loaded by command-palette.tsx when the browser is idle or
 * on first open, so no page waits for it.
 */
export function PaletteDialog() {
  const open = useConsoleStore((state) => state.paletteOpen);
  const setOpen = useConsoleStore((state) => state.setPaletteOpen);
  const router = useRouter();
  const { setTheme } = useTheme();
  const [motion, setMotion] = useMotion();
  const rangeHref = useRangeHref();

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
        select: () => router.push(rangeHref(item.href)),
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
  const root = useRef<HTMLDivElement>(null);
  const item = (entry: Entry) => (
    <CommandItem key={entry.id} value={entry.value} keywords={entry.keywords} onSelect={() => run(entry.select)}>
      {entry.content}
    </CommandItem>
  );
  return (
    // cmdk's input, list and items read their state from this root; without it they crash on open.
    <Command ref={root} loop label="Command palette" filter={commandFilter}>
      <CommandInput placeholder="Go to, switch, copy…" value={search} onValueChange={setSearch} />
      <CommandList>
        <CommandEmpty>Nothing matches. Try a page name, “dark” or “keys”.</CommandEmpty>
        {search.trim() === ""
          ? sections.map((section, index) => (
              <Fragment key={section.heading}>
                {/* Not cmdk's separator: role="separator" isn't allowed inside a listbox. */}
                {index >= NAV.length ? <div role="none" className="-mx-1 h-px bg-border" /> : null}
                <CommandGroup heading={section.heading}>{section.entries.map(item)}</CommandGroup>
              </Fragment>
            ))
          : sections.flatMap((section) => section.entries).map(item)}
      </CommandList>
      <ActiveOptionSync root={root} />
    </Command>
  );
}

/**
 * Points the input's aria-activedescendant at the option that is really highlighted, which is what a
 * screen reader announces. cmdk 1.1.1 works the id out before the options re-render: on open it's empty,
 * and when the list switches between grouped and flat (the options remount with new ids) it keeps an id
 * that no longer exists or names the previous option. Rendered after the input, so this runs after cmdk
 * has written its own value, and reads the answer from the page.
 */
function ActiveOptionSync({ root }: { root: RefObject<HTMLDivElement | null> }) {
  const value = useCommandState((state) => state.value);
  const search = useCommandState((state) => state.search);
  const fromCmdk = useCommandState((state) => state.selectedItemId);
  useLayoutEffect(() => {
    const input = root.current?.querySelector("[cmdk-input]");
    if (!input) return;
    const active = root.current?.querySelector('[cmdk-item][aria-selected="true"]');
    if (active?.id) input.setAttribute("aria-activedescendant", active.id);
    else input.removeAttribute("aria-activedescendant");
  }, [root, value, search, fromCmdk]);
  return null;
}
