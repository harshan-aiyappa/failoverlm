/** Number and time formatting, one place, so every page says numbers the same way. */

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });

/** 1,284 under 10,000; 12.9K above (the stat-tile rule). */
export function count(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const rounded = Math.round(value);
  return Math.abs(rounded) < 10_000 ? whole.format(rounded) : compact.format(rounded);
}

/** A rate a minute: two significant figures under 10 (0.05, 0.2, 2.7), so close axis ticks never read the same. */
export function perMinute(value: number): string {
  if (value === 0) return "0/min";
  return Math.abs(value) >= 10 ? `${count(value)}/min` : `${Number(value.toPrecision(2))}/min`;
}

/** Micro-USD (the gateway's money unit) as dollars, with enough digits to show small amounts. */
export function microsToUsd(micros: number | null | undefined, digits?: number): string {
  if (micros === null || micros === undefined) return "—";
  return usd(micros / 1_000_000, digits);
}

/** Decimals that show a dollar amount: 2 from $1, 3 under $1, 4 under a cent. */
export function usdDigits(dollars: number): number {
  const abs = Math.abs(dollars);
  return abs === 0 ? 2 : abs < 0.01 ? 4 : abs < 1 ? 3 : 2;
}

/** `digits` fixes the decimals, so a column of amounts lines up ($0.1000, $0.0200, $0.0050). */
export function usd(dollars: number | null | undefined, digits?: number): string {
  if (dollars === null || dollars === undefined) return "—";
  digits ??= usdDigits(dollars);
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
/** "10:33:11", in the machine's time zone, 24-hour, for "as of" lines. */
export function clock(iso: string): string {
  const part = Object.fromEntries(stamp.formatToParts(new Date(iso)).map(({ type, value }) => [type, value]));
  return `${part.hour}:${part.minute}:${part.second}`;
}

/** "1 route", "2 routes": the noun follows the count. `many` for irregular plurals. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function timestamp(iso: string): string {
  const part = Object.fromEntries(stamp.formatToParts(new Date(iso)).map(({ type, value }) => [type, value]));
  return `${part.day} ${part.month}, ${part.hour}:${part.minute}:${part.second}`;
}

/** A chart's times, from epoch milliseconds, with the same parts and punctuation as timestamp(). */
export function chartTime(ms: number, shape: "day" | "minute" | "both"): string {
  const part = Object.fromEntries(stamp.formatToParts(new Date(ms)).map(({ type, value }) => [type, value]));
  const day = `${part.day} ${part.month}`;
  const minute = `${part.hour}:${part.minute}`;
  return shape === "day" ? day : shape === "minute" ? minute : `${day}, ${minute}`;
}
