/**
 * Tenant keys (S6, ADR 0006). Keys live in Postgres (FAILOVERLM_DATABASE_URL).
 *
 *   npm run keys -- create --tenant acme [--routes default,support] [--rate 60] [--label "support app"] [--expires 2027-03-31] [--choose-tier]
 *   npm run keys -- list [--tenant acme]
 *   npm run keys -- revoke <prefix or id>
 *
 * `create` prints the key once. Only its hash is stored, so it can't be shown
 * again: a lost key is revoked and replaced. To rotate, create the new key,
 * move the caller to it, then revoke the old one; both work in between.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DATABASE_URL_ENV } from "../src/config.ts";
import { createPostgresKeyStore } from "../src/security/keys.ts";
import type { TenantKey } from "../src/security/keys.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    tenant: { type: "string" },
    routes: { type: "string" },
    rate: { type: "string" },
    label: { type: "string" },
    "choose-tier": { type: "boolean" },
    expires: { type: "string" },
  },
});
const [command, target] = positionals;
const NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const url = process.env[DATABASE_URL_ENV] ?? fail(`${DATABASE_URL_ENV} is not set (docker compose up -d, then see .env.example)`);
const store = createPostgresKeyStore({ url });

const describe = (key: TenantKey): string =>
  [
    key.prefix,
    `tenant=${key.tenant}`,
    `routes=${key.routes === null ? "all" : key.routes.join(",")}`,
    `rate=${key.ratePerMinute === null ? "none" : `${key.ratePerMinute}/min`}`,
    key.label === null ? undefined : `label="${key.label}"`,
    key.mayChooseTier ? "may pick the tier" : undefined,
    `created=${key.createdAt.toISOString()}`,
    key.expiresAt === null ? undefined : `expires=${key.expiresAt.toISOString()}`,
    key.revokedAt === null ? undefined : `REVOKED=${key.revokedAt.toISOString()}`,
  ]
    .filter((part) => part !== undefined)
    .join("  ");

try {
  await store.migrate();
  if (command === "create") {
    const tenant = values.tenant ?? fail("create needs --tenant <name>");
    if (!NAME.test(tenant)) fail("tenant names: lower-case letters, digits, _ and -");
    const routes = values.routes === undefined ? null : values.routes.split(",").map((route) => route.trim()).filter((route) => route !== "");
    const rate = values.rate === undefined ? null : Number(values.rate);
    if (rate !== null && (!Number.isInteger(rate) || rate < 1)) fail("--rate is requests a minute: a whole number, 1 or more");
    const expiresAt = values.expires === undefined ? null : new Date(values.expires);
    if (expiresAt !== null && Number.isNaN(expiresAt.getTime())) fail("--expires takes a date, e.g. 2027-03-31");
    const { key, record } = await store.create({ tenant, routes, ratePerMinute: rate, label: values.label ?? null, expiresAt, mayChooseTier: values["choose-tier"] === true });
    console.log(describe(record));
    console.log(`\nThe key (shown once, only its hash is kept):\n\n  ${key}\n`);
  } else if (command === "list") {
    const keys = await store.list(values.tenant);
    console.log(keys.length === 0 ? "No keys." : keys.map(describe).join("\n"));
  } else if (command === "revoke") {
    const key = await store.revoke(target ?? fail("revoke needs a key's prefix (flm_live_xxxxxxxx) or id"));
    if (key === undefined) fail(`No key ${target ?? ""}.`);
    else console.log(`${describe(key)}\nRevoked. Gateways stop accepting it within their key cache time (5 s by default).`);
  } else {
    fail("Usage: npm run keys -- create --tenant <name> [--routes a,b] [--rate N] [--label text] [--expires date] [--choose-tier] | list [--tenant name] | revoke <prefix or id>");
  }
} catch (error) {
  console.error(`Keys: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
} finally {
  await store.close();
}
