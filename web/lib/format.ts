/** Number and time formatting, one place, so every page says numbers the same way. */

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });

/** 1,284 under 10,000; 12.9K above (the stat-tile rule). */
export function count(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const rounded = Math.round(value);
  return Math.abs(rounded) < 10_000 ? whole.format(rounded) : compact.format(rounded);
}

/** Micro-USD (the gateway's money unit) as dollars, with enough digits to show small amounts. */
export function microsToUsd(micros: number | null | undefined): string {
  if (micros === null || micros === undefined) return "—";
  return usd(micros / 1_000_000);
}

export function usd(dollars: number | null | undefined): string {
  if (dollars === null || dollars === undefined) return "—";
  const abs = Math.abs(dollars);
  const digits = abs === 0 ? 2 : abs < 0.01 ? 4 : abs < 1 ? 3 : 2;
  return new Intl.NumberFormat("en", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(dollars);
}

/** Per-million-token price in micro-USD → "$0.15 / M". */
export function pricePerM(micros: number): string {
  return `${usd(micros / 1_000_000)} / M`;
}

export function percent(ratio: number | null | undefined, digits = 1): string {
  if (ratio === null || ratio === undefined) return "—";
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function ms(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value >= 10_000) return `${(value / 1000).toFixed(1)} s`;
  if (value >= 1_000) return `${(value / 1000).toFixed(2)} s`;
  return `${Math.round(value)} ms`;
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
export function ago(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return relative.format(seconds, "second");
  if (abs < 3_600) return relative.format(Math.round(seconds / 60), "minute");
  if (abs < 86_400) return relative.format(Math.round(seconds / 3_600), "hour");
  return relative.format(Math.round(seconds / 86_400), "day");
}

const stamp = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
/**
 * "22 Dec, 17:26:07", in the machine's time zone. The parts come from Intl, but the punctuation is
 * ours: each engine's locale data joins them its own way (WebKit writes "22 Dec at 17:26:07"), and a
 * timestamp the server renders must read the same once the browser takes the page over. Server and
 * browser share a time zone because the console runs on loopback (ADR 0009).
 */
export function timestamp(iso: string): string {
  const part = Object.fromEntries(stamp.formatToParts(new Date(iso)).map(({ type, value }) => [type, value]));
  return `${part.day} ${part.month}, ${part.hour}:${part.minute}:${part.second}`;
}
