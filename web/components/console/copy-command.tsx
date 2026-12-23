"use client";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** A shell command to run elsewhere, shown whole (it wraps, never scrolls), with a copy button. */
export function CopyCommand({ command, label }: { command: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2 rounded-lg border bg-muted/50 p-2 pl-3">
      {/* The name is on a figure: on a <pre> (a generic element) screen readers ignore it. */}
      <figure aria-label={label} className="min-w-0 flex-1">
        <pre className="py-1.5 font-mono text-[13px] leading-relaxed break-all whitespace-pre-wrap">
          <span aria-hidden="true" className="select-none text-muted-foreground">
            ${" "}
          </span>
          {command}
        </pre>
      </figure>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          void navigator.clipboard.writeText(command).then(
            () => {
              setCopied(true);
              toast.success("Copied", { description: command });
              setTimeout(() => setCopied(false), 1500);
            },
            () => toast.error("Couldn't copy: the browser refused. Select the text instead."),
          )
        }
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        <span>{copied ? "Copied" : "Copy"}</span>
      </Button>
    </div>
  );
}
