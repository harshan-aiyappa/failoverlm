/**
 * An in-memory tenant key store, so the gateway's key checks can be tested
 * without Postgres. The Postgres store is tested against a real database in
 * test/keys-store.test.ts.
 */
import { randomUUID } from "node:crypto";
import { generateKey } from "../security/keys.ts";
import type { KeyStore, TenantKey } from "../security/keys.ts";

export interface MemoryKeyStore extends KeyStore {
  /** Lookups so far (to test caching). */
  lookups: number;
  /** While true, every call rejects as if Postgres were unreachable. */
  down: boolean;
}

export function createMemoryKeyStore(): MemoryKeyStore {
  const byHash = new Map<string, TenantKey>();
  const unreachable = () => {
    if (store.down) throw new Error("key store unreachable");
  };
  const store: MemoryKeyStore = {
    lookups: 0,
    down: false,
    async migrate() {},
    async findByHash(hash) {
      store.lookups += 1;
      unreachable();
      const key = byHash.get(hash);
      return key === undefined ? undefined : { ...key };
    },
    async create(spec) {
      unreachable();
      const { key, prefix, hash } = generateKey();
      const record: TenantKey = {
        id: randomUUID(),
        prefix,
        tenant: spec.tenant,
        routes: spec.routes ?? null,
        ratePerMinute: spec.ratePerMinute ?? null,
        label: spec.label ?? null,
        mayChooseTier: spec.mayChooseTier ?? false,
        tools: spec.tools ?? null,
        createdAt: new Date(),
        expiresAt: spec.expiresAt ?? null,
        revokedAt: null,
      };
      byHash.set(hash, record);
      return { key, record: { ...record } };
    },
    async list(tenant) {
      unreachable();
      return [...byHash.values()].filter((key) => tenant === undefined || key.tenant === tenant).map((key) => ({ ...key }));
    },
    async revoke(idOrPrefix) {
      unreachable();
      const key = [...byHash.values()].find((candidate) => candidate.id === idOrPrefix || candidate.prefix === idOrPrefix);
      if (key === undefined) return undefined;
      key.revokedAt ??= new Date();
      return { ...key };
    },
    async ping() {
      unreachable();
    },
    async close() {},
  };
  return store;
}
