/**
 * Builds the `npm run keys` commands an operator runs on the gateway host. In v1.0.0 that CLI is the
 * only way to make or revoke a key (gap: key-admin), so the console writes the command; it never
 * holds a key, a hash or a database connection itself.
 */
import { z } from "zod";
import { PAYER_NAME } from "./contracts";

/** A key's readable prefix: flm_live_ and its first 8 random characters (src/security/keys.ts). */
export const KEY_PREFIX_PATTERN = /^flm_live_[A-Za-z0-9_-]{8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Today as YYYY-MM-DD in UTC, the gateway's clock. */
export const todayUtc = (now = new Date()) => now.toISOString().slice(0, 10);

export function createKeySchema(routeNames: string[], now = new Date()) {
  return z.object({
    tenant: z.string().trim().regex(PAYER_NAME, "Lower-case letters, digits, _ and - (up to 63)"),
    /** Empty means every route. */
    routes: z.array(z.string().refine((route) => routeNames.includes(route), "Not a route in the config")),
    rate: z
      .string()
      .trim()
      .refine((value) => value === "" || (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 100_000), "A whole number of requests a minute, 1 to 100,000"),
    label: z
      .string()
      .trim()
      .max(80, "Keep it under 80 characters")
      // eslint-disable-next-line no-control-regex
      .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "No line breaks or control characters"),
    expires: z
      .string()
      .refine((value) => value === "" || (DAY.test(value) && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())), "A date, like 2027-03-31")
      .refine((value) => value === "" || value > todayUtc(now), "Pick a day after today"),
  });
}
export type CreateKeyInput = z.infer<ReturnType<typeof createKeySchema>>;

/**
 * One argument, quoted for a POSIX shell. Plain words stay bare; anything else goes in single quotes,
 * with each ' written as '\'' — so a label can't end the quote and run something.
 */
export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_.,:/=@%+-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function createKeyCommand(input: CreateKeyInput): string {
  const args = ["npm", "run", "keys", "--", "create", "--tenant", input.tenant.trim()];
  if (input.routes.length > 0) args.push("--routes", input.routes.join(","));
  if (input.rate.trim() !== "") args.push("--rate", input.rate.trim());
  if (input.label.trim() !== "") args.push("--label", input.label.trim());
  if (input.expires !== "") args.push("--expires", input.expires);
  return args.map(shellQuote).join(" ");
}

export const revokeTargetSchema = z
  .string()
  .trim()
  .refine((value) => KEY_PREFIX_PATTERN.test(value) || UUID.test(value), "A key's prefix (flm_live_ and 8 characters) or its id");

export function revokeKeyCommand(prefixOrId: string): string {
  return ["npm", "run", "keys", "--", "revoke", prefixOrId.trim()].map(shellQuote).join(" ");
}

export function listKeysCommand(tenant?: string): string {
  const args = ["npm", "run", "keys", "--", "list"];
  if (tenant !== undefined && tenant !== "") args.push("--tenant", tenant);
  return args.map(shellQuote).join(" ");
}

export type KeyStatus = "active" | "revoked" | "expired";
export function keyStatus(key: { revokedAt: string | null; expiresAt: string | null }, now = Date.now()): KeyStatus {
  if (key.revokedAt !== null) return "revoked";
  if (key.expiresAt !== null && new Date(key.expiresAt).getTime() <= now) return "expired";
  return "active";
}
