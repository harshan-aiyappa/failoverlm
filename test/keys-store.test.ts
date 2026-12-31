/**
 * Tenant keys in a real Postgres (docker compose up -d), in a schema of their
 * own that is dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { createKeyAuth, createPostgresKeyStore, hashKey } from "../src/security/keys.ts";
import type { KeyStore } from "../src/security/keys.ts";
import { TEST_DATABASE_URL, skipUnlessReachable } from "./helpers/stores.ts";

const skip = await skipUnlessReachable(TEST_DATABASE_URL, "Postgres");
const SCHEMA = `test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

describe("tenant keys in Postgres", { skip }, () => {
  let store: KeyStore;
  let admin: pg.Client;
  before(async () => {
    store = createPostgresKeyStore({ url: TEST_DATABASE_URL, schema: SCHEMA });
    await store.migrate();
    await store.migrate(); // safe to run twice
    admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await admin.connect();
  });
  after(async () => {
    await admin.query(`drop schema if exists ${SCHEMA} cascade`);
    await admin.end();
    await store.close();
  });

  it("stores the hash and the prefix, never the key", async () => {
    const { key, record } = await store.create({ tenant: "acme", routes: ["support"], ratePerMinute: 120, label: "support app" });
    const { rows } = await admin.query(`select * from ${SCHEMA}.tenant_keys where key_id = $1`, [record.id]);
    const row = rows[0] as Record<string, unknown>;
    assert.equal(row.key_hash, hashKey(key));
    assert.equal(row.prefix, key.slice(0, 17));
    assert.ok(!JSON.stringify(rows).includes(key.slice(17)), "the secret part is nowhere in the row");
    const found = await store.findByHash(hashKey(key));
    assert.deepEqual({ ...found, createdAt: undefined }, { ...record, createdAt: undefined });
    assert.deepEqual(found?.routes, ["support"]);
    assert.equal(found?.ratePerMinute, 120);
  });

  it("stores whether a key may pick the tier (v1.1), false unless asked", async () => {
    const plain = await store.create({ tenant: "acme" });
    const chooser = await store.create({ tenant: "acme", routes: ["help"], mayChooseTier: true });
    assert.equal(plain.record.mayChooseTier, false);
    assert.equal(chooser.record.mayChooseTier, true);
    assert.equal((await store.findByHash(hashKey(chooser.key)))?.mayChooseTier, true);
    // migrate adds the column to a table made before v1.1, as false for the keys already in it.
    await admin.query(`alter table ${SCHEMA}.tenant_keys drop column may_choose_tier`);
    await store.migrate();
    assert.equal((await store.findByHash(hashKey(chooser.key)))?.mayChooseTier, false);
  });

  it("stores the MCP tools a key may call (v1.1), null meaning every tool the server offers", async () => {
    const plain = await store.create({ tenant: "acme" });
    const lister = await store.create({ tenant: "acme", tools: ["list_routes"] });
    assert.equal(plain.record.tools, null);
    assert.deepEqual(lister.record.tools, ["list_routes"]);
    assert.deepEqual((await store.findByHash(hashKey(lister.key)))?.tools, ["list_routes"]);
    // migrate adds the column to a table made before v1.1, as null for the keys already in it.
    await admin.query(`alter table ${SCHEMA}.tenant_keys drop column tools`);
    await store.migrate();
    assert.equal((await store.findByHash(hashKey(lister.key)))?.tools, null);
  });

  it("revokes by prefix or id; a second revoke keeps the first time", async () => {
    const { key, record } = await store.create({ tenant: "acme" });
    const first = await store.revoke(record.prefix);
    assert.ok(first?.revokedAt instanceof Date);
    const second = await store.revoke(record.id);
    assert.equal(second?.revokedAt?.getTime(), first.revokedAt.getTime());
    assert.equal(await store.revoke("flm_live_nothere"), undefined);
    const check = await createKeyAuth({ store, cacheMs: 0 }).check(`Bearer ${key}`);
    assert.ok(!check.ok && check.code === "invalid_api_key");
  });

  it("lists keys, by tenant if asked", async () => {
    await store.create({ tenant: "globex" });
    const all = await store.list();
    const globex = await store.list("globex");
    assert.ok(all.length >= 3);
    assert.deepEqual(
      globex.map((key) => key.tenant),
      ["globex"],
    );
  });
});
