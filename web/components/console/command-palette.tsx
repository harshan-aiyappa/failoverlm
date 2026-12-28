"use client";
import { Search } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useState, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { useConsoleStore } from "@/lib/store";

const loadDialog = () => import("./palette-dialog").then((m) => m.PaletteDialog);
const PaletteDialog = dynamic(loadDialog, { ssr: false });

/**
 * ⌘K / Ctrl+K anywhere. The dialog (cmdk) is its own chunk, fetched at the first open (or when the pointer
 * or focus reaches the Search button, just before), so a page that never opens it never loads it. The
 * console is served from this machine, so that first fetch takes milliseconds. Once open, the dialog stays
 * mounted, so it can close with its animation.
 */
export function CommandPalette() {
  const open = useConsoleStore((state) => state.paletteOpen);
  const setOpen = useConsoleStore((state) => state.setPaletteOpen);
  const [wanted, setWanted] = useState(false);
  if (open && !wanted) setWanted(true);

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

  return wanted ? <PaletteDialog /> : null;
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
    <Button
      variant="outline"
      size="sm"
      className="gap-2 text-muted-foreground"
      onClick={open}
      onPointerEnter={() => void loadDialog()}
      onFocus={() => void loadDialog()}
      aria-keyshortcuts="Control+K Meta+K"
      aria-haspopup="dialog"
    >
      <Search aria-hidden="true" />
      <span className="sr-only md:not-sr-only">Search</span>
      <Kbd className="hidden md:inline-flex">⌘K</Kbd>
    </Button>
  );
}
