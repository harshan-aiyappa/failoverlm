import type { ConfigView, Envelope } from "@/lib/contracts";
import { ConfigFileError, readConfig } from "@/lib/server/config-file";
import { readEnv } from "@/lib/server/env";
import { json, ok } from "@/lib/server/http";

export const dynamic = "force-dynamic";

const NOTE = "From the config file the gateway reads when it starts: edits since its last start aren't live yet.";

export async function GET(): Promise<Response> {
  const env = readEnv();
  let body: Envelope<ConfigView>;
  if (env.FAILOVERLM_CONFIG_PATH === undefined) {
    body = {
      state: "not_connected",
      source: "config",
      reason: "No config file is connected.",
      howToConnect: "Set FAILOVERLM_CONFIG_PATH to the JSON file the gateway runs with (e.g. config/failoverlm.budgets.example.json).",
    };
  } else {
    try {
      body = ok("config", await readConfig(env.FAILOVERLM_CONFIG_PATH), NOTE);
    } catch (error) {
      body = { state: "error", source: "config", message: error instanceof ConfigFileError ? error.message : "the config file couldn't be read" };
    }
  }
  return json(body);
}
