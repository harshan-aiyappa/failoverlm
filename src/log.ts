/**
 * Structured logs: one JSON line per event. Fields are plain values only, which
 * keeps prompts, answers and other objects out of the logs by construction.
 */

export type LogFields = Readonly<Record<string, string | number | boolean | null | undefined>>;
export type Logger = (event: string, fields?: LogFields) => void;

export function jsonLogger(write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Logger {
  return (event, fields = {}) => write(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
}

/** For tests: keeps every entry in memory. */
export function memoryLogger(): Logger & { entries: { event: string; fields: LogFields }[] } {
  const entries: { event: string; fields: LogFields }[] = [];
  const logger = (event: string, fields: LogFields = {}) => {
    entries.push({ event, fields });
  };
  return Object.assign(logger, { entries });
}
