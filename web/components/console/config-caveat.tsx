import { timestamp } from "@/lib/format";

/**
 * Every "Config file" badge reads the file as saved, but the gateway runs the config it started
 * with. Until /health reports a start time or a config hash, the honest line is when the file was saved.
 */
export function ConfigCaveat({ modifiedAt }: { modifiedAt: string }) {
  return (
    <p className="text-xs text-muted-foreground">
      Config as saved at <time dateTime={modifiedAt}>{timestamp(modifiedAt)}</time>; the gateway runs the config it started with, so restart it after a
      change.
    </p>
  );
}
