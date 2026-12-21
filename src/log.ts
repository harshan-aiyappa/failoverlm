/**
 * Structured logs: one JSON line per event. Fields are plain values only, which
 * keeps prompts, answers and other objects out of the logs by construction.
 */

/** `ts` and `event` belong to the logger: a field can't take either name. */
export type LogFields = Readonly<Record<string, string | number | boolean | null | undefined> & { ts?: never; event?: never }>;
export type Logger = (event: string, fields?: LogFields) => void;

export function jsonLogger(write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Logger {
  return (event, fields = {}) => {
    const ts = new Date().toISOString();
    // The time and the name come first and always win. A field named `event` once replaced the name, so
    // failed settles were logged as "settle" (FAILURES.md); the type refuses it, and this covers spreads.
    write(JSON.stringify(Object.assign({ ts, event }, fields, { ts, event })));
  };
}

/** For tests: keeps every entry in memory. */
export function memoryLogger(): Logger & { entries: { event: string; fields: LogFields }[] } {
  const entries: { event: string; fields: LogFields }[] = [];
  const logger = (event: string, fields: LogFields = {}) => {
    entries.push({ event, fields });
  };
  return Object.assign(logger, { entries });
}
