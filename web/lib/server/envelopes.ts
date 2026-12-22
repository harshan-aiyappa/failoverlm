import "server-only";
import { z } from "zod";
import { OUTCOMES, type ConfigView, type Envelope, type KeyRow, type RequestPage } from "@/lib/contracts";
import { ConfigFileError, readConfig } from "./config-file";
import { readEnv } from "./env";
import { currentShape, fixtureAttempts, fixtureKeys, queryAttempts } from "./fixtures";
import { ok } from "./http";

/*
 * What the console's API answers, built once and used twice: by the route handlers, and by the
 * console's server components, which seed the client cache with the same answer. Everything here
 * is local (a file read, or a fixture), so seeding costs no network call and panels built from it
 * are on the first paint instead of arriving after it and pushing the page down.
 */

const NOTE = "From the config file the gateway reads when it starts: edits since its last start aren't live yet.";

/** The config the gateway runs with, read-only. */
export async function configEnvelope(): Promise<Envelope<ConfigView>> {
  const env = readEnv();
  if (env.FAILOVERLM_CONFIG_PATH === undefined) {
    return {
      state: "not_connected",
      source: "config",
      reason: "No config file is connected.",
      howToConnect: "Set FAILOVERLM_CONFIG_PATH to the JSON file the gateway runs with (e.g. config/failoverlm.budgets.example.json).",
    };
  }
  try {
    return ok("config", await readConfig(env.FAILOVERLM_CONFIG_PATH), NOTE);
  } catch (error) {
    return { state: "error", source: "config", message: error instanceof ConfigFileError ? error.message : "the config file couldn't be read" };
  }
}

/** Tenant keys. v1.0.0 manages them with npm run keys only (gap key-admin). */
export async function keysEnvelope(): Promise<Envelope<KeyRow[]>> {
  const env = readEnv();
  if (env.FAILOVERLM_CONSOLE_FIXTURES !== "1") return { state: "missing_endpoint", gap: "key-admin" };
  return ok("fixture", fixtureKeys(await currentShape(env.FAILOVERLM_CONFIG_PATH)), "Development fixture: synthetic keys (prefixes flm_live_fx…), not the key store.");
}

export const requestQuerySchema = z.object({
  q: z.string().max(100).default(""),
  route: z.string().max(64).nullable().default(null),
  outcome: z.enum(OUTCOMES).nullable().default(null),
  page: z.coerce.number().int().min(0).max(10_000).default(0),
  pageSize: z.coerce.number().int().refine((n) => [10, 25, 50, 100].includes(n)).default(25),
});
export type RequestQuery = z.infer<typeof requestQuerySchema>;

/**
 * The request log. v1.0.0 has no endpoint for it (gap request-log): the rows are in the ledger,
 * which the console doesn't read directly. With fixtures on, a labelled synthetic log stands in so
 * the table, its filters and its paging can be built and tested against the shape the endpoint needs.
 */
export async function requestsEnvelope(query: RequestQuery): Promise<Envelope<RequestPage>> {
  const env = readEnv();
  if (env.FAILOVERLM_CONSOLE_FIXTURES !== "1") return { state: "missing_endpoint", gap: "request-log" };
  const page = queryAttempts(fixtureAttempts(await currentShape(env.FAILOVERLM_CONFIG_PATH)), query);
  return ok("fixture", page, "Development fixture: synthetic rows (ids start fx_), not traffic. The gateway has no request-log endpoint yet.");
}
