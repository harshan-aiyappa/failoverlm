/**
 * Tenant API keys (docs/learn/07, ADR 0006).
 *
 * A key is `flm_live_` + 32 random bytes (base64url, 43 characters). It is
 * shown once, when it's made; the gateway stores only its SHA-256 hash. A fast
 * hash is right here because the key is long and random: there's nothing to
 * guess. (Passwords are short and chosen by people, so they need a slow hash.)
 * The first 8 random characters stay readable as the key's prefix, to tell
 * keys apart in logs and listings.
 *
 * A key decides who pays (its tenant: the tenant header can't change it),
 * which routes it may use, and how many requests a minute it may send.
 * Rotating is making a second key and revoking the first: both work in
 * between. A revoked key stops working within the lookup cache's lifetime
 * (5 s by default), on every instance.
 *
 * Made-up keys cost a store lookup each (checkpoint 2, Stop 14). So refused
 * keys are counted per client address, and an address over its limit gets a
 * 429 for any key that isn't already cached as good, without a lookup. A good
 * key in use stays cached (the cache drops its least recently used entries
 * when full, never all at once), so a neighbour behind the same address can't
 * lock it out. Behind a load balancer every caller shares its address: set
 * the limit to 0 there and limit at the balancer instead.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { createRateLimiter } from "./rate-limit.ts";
import type { RateLimiter } from "./rate-limit.ts";

export const KEY_PREFIX = "flm_live_";
const KEY_PATTERN = /^flm_live_[A-Za-z0-9_-]{43}$/;
const PREFIX_CHARS = KEY_PREFIX.length + 8;

export interface TenantKey {
  id: string;
  /** `flm_live_` and the key's first 8 random characters: safe to log. */
  prefix: string;
  tenant: string;
  /** Routes it may use; null for every route. */
  routes: string[] | null;
  /** Requests a minute it may send (per gateway instance); null for no limit. */
  ratePerMinute: number | null;
  label: string | null;
  /** May pick the tier on a tiered route that allows it, with x-failoverlm-tier (ADR 0010, decision 6). */
  mayChooseTier: boolean;
  /** MCP tools it may see and call (ADR 0011, decision 4); null for every tool the config serves. */
  tools: string[] | null;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

export interface NewKey {
  tenant: string;
  routes?: string[] | null;
  ratePerMinute?: number | null;
  label?: string | null;
  /** Default false. */
  mayChooseTier?: boolean;
  tools?: string[] | null;
  expiresAt?: Date | null;
}

export interface KeyStore {
  /** Creates the table if it doesn't exist. Safe to run on every start. */
  migrate(): Promise<void>;
  /** The key with this hash, revoked or not; undefined if there's none. */
  findByHash(hash: string): Promise<TenantKey | undefined>;
  /** Makes a key. The returned `key` is the only time the full key exists outside the caller. */
  create(spec: NewKey): Promise<{ key: string; record: TenantKey }>;
  list(tenant?: string): Promise<TenantKey[]>;
  /** Revokes by id or prefix. Undefined if there's no such key. Revoking twice keeps the first time. */
  revoke(idOrPrefix: string): Promise<TenantKey | undefined>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

/** A new key: the key itself (show it once), its prefix and its hash (store those). */
export function generateKey(): { key: string; prefix: string; hash: string } {
  const key = KEY_PREFIX + randomBytes(32).toString("base64url");
  return { key, prefix: key.slice(0, PREFIX_CHARS), hash: hashKey(key) };
}

export function hashKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function looksLikeKey(value: string): boolean {
  return KEY_PATTERN.test(value);
}

export function keyPrefix(key: string): string {
  return key.slice(0, PREFIX_CHARS);
}

// ---- Checking a request's key ----

export type KeyCheck =
  | { ok: true; key: TenantKey }
  | { ok: false; status: 401; code: "missing_api_key" | "invalid_api_key"; message: string }
  | { ok: false; status: 429; code: "too_many_failed_keys"; message: string; retryAfterSeconds: number }
  | { ok: false; status: 503; code: "key_store_unavailable"; message: string };

export interface KeyAuth {
  /** Checks an Authorization header value. `client` is the caller's address, for the limit on refused keys. */
  check(authorization: string | undefined, client?: string): Promise<KeyCheck>;
}

export interface KeyAuthOptions {
  store: Pick<KeyStore, "findByHash">;
  /** How long a lookup (found or not) is remembered: a revoked key works at most this much longer. Default 5 s. */
  cacheMs?: number;
  /** Lookups remembered at most; when full, the least recently used goes. Default 10,000. */
  maxCached?: number;
  /** Refused keys a client address may send a minute before it's refused without a lookup. 0: no limit. Default 30. */
  failuresPerMinute?: number;
  now?: () => number;
}

export function createKeyAuth({ store, cacheMs = 5_000, maxCached = 10_000, failuresPerMinute = 30, now = Date.now }: KeyAuthOptions): KeyAuth {
  /** Map order is use order: a hit moves its entry to the end, so the first entry is the least recently used. */
  const cache = new Map<string, { key: TenantKey | undefined; until: number }>();
  const failures: RateLimiter = createRateLimiter(now);
  const invalid: KeyCheck = { ok: false, status: 401, code: "invalid_api_key", message: "invalid, revoked or expired API key" };
  const limited = failuresPerMinute > 0;

  const remember = (hash: string, entry: { key: TenantKey | undefined; until: number }) => {
    cache.delete(hash);
    if (cache.size >= maxCached) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(hash, entry);
  };
  /** A refused key: it counts against the client's address. */
  const refuse = (client: string | undefined): KeyCheck => {
    if (limited && client !== undefined) failures.take(client, failuresPerMinute);
    return invalid;
  };

  return {
    async check(authorization, client) {
      if (authorization === undefined || authorization === "") {
        return { ok: false, status: 401, code: "missing_api_key", message: "send a tenant key: Authorization: Bearer flm_live_…" };
      }
      // The scheme is case-insensitive (RFC 9110), so "bearer" works too.
      const match = /^bearer +(\S+)$/i.exec(authorization);
      // Anything that isn't a well-formed key is refused without a lookup.
      if (match === null || !looksLikeKey(match[1] ?? "")) return refuse(client);
      const hash = hashKey(match[1] ?? "");
      const at = now();
      let entry = cache.get(hash);
      if (entry === undefined || entry.until <= at) {
        if (limited && client !== undefined) {
          const left = failures.peek(client, failuresPerMinute);
          if (!left.ok) {
            return {
              ok: false,
              status: 429,
              code: "too_many_failed_keys",
              message: `too many refused keys from this address; try again in ${left.retryAfterSeconds} s`,
              retryAfterSeconds: left.retryAfterSeconds,
            };
          }
        }
        let key: TenantKey | undefined;
        try {
          key = await store.findByHash(hash);
        } catch {
          // Fail closed: without the store, a revoked key can't be told from a good one.
          return { ok: false, status: 503, code: "key_store_unavailable", message: "the key store is unreachable; try again shortly" };
        }
        entry = { key, until: at + cacheMs };
      }
      remember(hash, entry);
      const { key } = entry;
      if (key === undefined || key.revokedAt !== null || (key.expiresAt !== null && key.expiresAt.getTime() <= at)) return refuse(client);
      return { ok: true, key };
    },
  };
}

// ---- Postgres ----

const SCHEMA = `
create table if not exists tenant_keys (
  key_id          uuid primary key,
  prefix          text not null unique,
  key_hash        text not null unique,
  tenant_id       text not null,
  routes          text[],
  rate_per_minute int check (rate_per_minute > 0),
  label           text,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz,
  revoked_at      timestamptz
);
create index if not exists tenant_keys_tenant on tenant_keys (tenant_id);
alter table tenant_keys add column if not exists may_choose_tier boolean not null default false;
alter table tenant_keys add column if not exists tools text[];
`;

const COLUMNS = "key_id, prefix, tenant_id, routes, rate_per_minute, label, may_choose_tier, tools, created_at, expires_at, revoked_at";

interface KeyRow {
  key_id: string;
  prefix: string;
  tenant_id: string;
  routes: string[] | null;
  rate_per_minute: number | null;
  label: string | null;
  may_choose_tier: boolean;
  tools: string[] | null;
  created_at: Date;
  expires_at: Date | null;
  revoked_at: Date | null;
}

const fromRow = (row: KeyRow): TenantKey => ({
  id: row.key_id,
  prefix: row.prefix,
  tenant: row.tenant_id,
  routes: row.routes,
  ratePerMinute: row.rate_per_minute,
  label: row.label,
  mayChooseTier: row.may_choose_tier,
  tools: row.tools,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at,
});

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createPostgresKeyStore({ url, schema = "public", statementTimeoutMs = 2_000 }: { url: string; schema?: string; statementTimeoutMs?: number }): KeyStore {
  if (!SCHEMA_NAME.test(schema)) throw new Error(`schema names: lower-case letters, digits and _ (got "${schema}")`);
  const pool = new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 2_000, statement_timeout: statementTimeoutMs, options: `-c search_path=${schema}` });
  pool.on("error", () => {});

  return {
    async migrate() {
      await pool.query(`create schema if not exists ${schema}`);
      await pool.query(SCHEMA);
    },
    async findByHash(hash) {
      const result = await pool.query<KeyRow>(`select ${COLUMNS} from tenant_keys where key_hash = $1`, [hash]);
      const row = result.rows[0];
      return row === undefined ? undefined : fromRow(row);
    },
    async create(spec) {
      const { key, prefix, hash } = generateKey();
      const result = await pool.query<KeyRow>(
        `insert into tenant_keys (key_id, prefix, key_hash, tenant_id, routes, rate_per_minute, label, expires_at, may_choose_tier, tools)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning ${COLUMNS}`,
        [randomUUID(), prefix, hash, spec.tenant, spec.routes ?? null, spec.ratePerMinute ?? null, spec.label ?? null, spec.expiresAt ?? null, spec.mayChooseTier ?? false, spec.tools ?? null],
      );
      return { key, record: fromRow(result.rows[0] as KeyRow) };
    },
    async list(tenant) {
      const result =
        tenant === undefined
          ? await pool.query<KeyRow>(`select ${COLUMNS} from tenant_keys order by created_at`)
          : await pool.query<KeyRow>(`select ${COLUMNS} from tenant_keys where tenant_id = $1 order by created_at`, [tenant]);
      return result.rows.map(fromRow);
    },
    async revoke(idOrPrefix) {
      const byId = UUID.test(idOrPrefix);
      const result = await pool.query<KeyRow>(
        `update tenant_keys set revoked_at = coalesce(revoked_at, now()) where ${byId ? "key_id = $1::uuid" : "prefix = $1"} returning ${COLUMNS}`,
        [idOrPrefix],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : fromRow(row);
    },
    async ping() {
      await pool.query("select 1");
    },
    async close() {
      await pool.end();
    },
  };
}
