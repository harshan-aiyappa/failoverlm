/**
 * Exercise 4: crash-safe holds, in src/money/lua/reserve.lua and settle.lua.
 * This file is the spec. The tests marked EXERCISE fail with the placeholder
 * scripts; when they all pass, set EXERCISE to {} and the run counts them.
 *
 * Time is passed in (`nowMs`), so expiry is tested without waiting. Runs
 * against a real Valkey (docker compose up -d), each test under its own keys.
 *
 * The last group holds the calls made on 11 Dec 2026 (docs/learn/05, "Holds
 * must expire"): the day's expiry on every key, settled markers that outlive
 * the sweep, the stored amount released, the boundary, and a full sweep.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Valkey } from "iovalkey";
import { createValkeyBudgetStore } from "../src/money/budget-store.ts";
import type { BudgetStore, Scope } from "../src/money/budget-store.ts";
import { TEST_VALKEY_URL, skipUnlessReachable } from "./helpers/stores.ts";

const EXERCISE = {};
const skip = await skipUnlessReachable(TEST_VALKEY_URL, "Valkey");

describe("budget holds in Valkey", { skip }, () => {
  let store: BudgetStore;
  /** For looking at the keys the scripts leave, never for writing. */
  let raw: Valkey;
  before(async () => {
    store = createValkeyBudgetStore({ url: TEST_VALKEY_URL });
    await store.ping();
    raw = new Valkey(TEST_VALKEY_URL);
  });
  after(async () => {
    await store.close();
    raw.disconnect();
  });

  /** Fresh keys for each test, gone an hour after the run. */
  const scope = (capMicros: number, label = "tenant t"): Scope => ({
    key: `fl:test:${randomUUID()}`,
    capMicros,
    label,
    keyExpiresAtMs: Date.now() + 3_600_000,
  });
  const T0 = 1_000_000;
  const hold = (micros: number, nowMs = T0, expiresAtMs = T0 + 1_000) => ({ id: randomUUID(), micros, nowMs, expiresAtMs });

  describe("the reserve", () => {
    it("holds when spent + held + the hold fits under the cap, and refuses when it doesn't", async () => {
      const tenant = scope(100);
      assert.deepEqual(await store.reserve([tenant], hold(60)), { ok: true });
      assert.deepEqual(await store.reserve([tenant], hold(50)), { ok: false, refusedBy: tenant });
      assert.deepEqual(await store.reserve([tenant], hold(40)), { ok: true }); // exactly the cap
      assert.deepEqual(await store.read(tenant.key), { spent: 0, held: 100 });
    });

    it("holds in every scope or in none, and names the scope that refused", async () => {
      const tenant = scope(1_000);
      const feature = scope(50, "feature t/search");
      assert.deepEqual(await store.reserve([tenant, feature], hold(60)), { ok: false, refusedBy: feature });
      assert.deepEqual(await store.read(tenant.key), { spent: 0, held: 0 });
      assert.deepEqual(await store.reserve([tenant, feature], hold(50)), { ok: true });
      assert.deepEqual(await store.read(tenant.key), { spent: 0, held: 50 });
      assert.deepEqual(await store.read(feature.key), { spent: 0, held: 50 });
    });

    it("is atomic: 50 reserves at once against room for 10 hold exactly 10", async () => {
      const tenant = scope(100);
      const results = await Promise.all(Array.from({ length: 50 }, () => store.reserve([tenant], hold(10))));
      assert.equal(results.filter((result) => result.ok).length, 10);
      assert.deepEqual(await store.read(tenant.key), { spent: 0, held: 100 });
    });
  });

  describe("the settle", () => {
    it("releases the hold and adds what was really spent", async () => {
      const tenant = scope(100);
      const reserved = hold(60);
      await store.reserve([tenant], reserved);
      assert.equal(await store.settle([tenant], reserved, 25, T0 + 10), true);
      assert.deepEqual(await store.read(tenant.key), { spent: 25, held: 0 });
      assert.deepEqual(await store.reserve([tenant], hold(75, T0 + 20)), { ok: true });
    });

    it("settling the same hold twice counts once", EXERCISE, async () => {
      const tenant = scope(100);
      const reserved = hold(60);
      await store.reserve([tenant], reserved);
      assert.equal(await store.settle([tenant], reserved, 25, T0 + 10), true);
      assert.equal(await store.settle([tenant], reserved, 25, T0 + 20), false, "a repeat reports that it didn't count");
      assert.deepEqual(await store.read(tenant.key), { spent: 25, held: 0 });
    });

    it("settling a hold the store never saw (lost when Valkey restarted) adds the spend, and held never goes below 0", EXERCISE, async () => {
      const tenant = scope(100);
      assert.equal(await store.settle([tenant], { id: randomUUID(), micros: 60 }, 25, T0), true);
      assert.deepEqual(await store.read(tenant.key), { spent: 25, held: 0 });
    });
  });

  describe("crash safety: holds expire", () => {
    it("a hold that is never settled stops counting once its expiry has passed", EXERCISE, async () => {
      const tenant = scope(100);
      await store.reserve([tenant], hold(60, T0, T0 + 1_000)); // the request crashes: never settled
      assert.deepEqual(await store.reserve([tenant], hold(50, T0 + 500)), { ok: false, refusedBy: tenant }, "still counts before expiry");
      assert.deepEqual(await store.reserve([tenant], hold(50, T0 + 1_001)), { ok: true }, "not after");
      assert.deepEqual(await store.read(tenant.key), { spent: 0, held: 50 });
    });

    it("with 10% of requests crashing, nothing is stuck in holds once their expiry has passed", EXERCISE, async () => {
      const tenant = scope(1_000_000);
      const feature = scope(1_000_000, "feature t/f");
      let spent = 0;
      for (let i = 0; i < 100; i++) {
        const reserved = hold(1_000, T0 + i, T0 + i + 5_000);
        assert.deepEqual(await store.reserve([tenant, feature], reserved), { ok: true });
        if (i % 10 === 3) continue; // crashed: never settled
        await store.settle([tenant, feature], reserved, 400, T0 + i + 1);
        spent += 400;
      }
      // Later than every expiry: the next reserve is the only hold left.
      assert.deepEqual(await store.reserve([tenant, feature], hold(1, T0 + 10_000, T0 + 20_000)), { ok: true });
      assert.deepEqual(await store.read(tenant.key), { spent, held: 1 });
      assert.deepEqual(await store.read(feature.key), { spent, held: 1 });
    });

    it("a settle after the expiry adds the spend exactly once, and doesn't release the hold a second time", EXERCISE, async () => {
      const tenant = scope(100);
      const slow = hold(60, T0, T0 + 1_000);
      await store.reserve([tenant], slow);
      await store.reserve([tenant], hold(30, T0 + 1_500, T0 + 2_500)); // sweeps the expired hold: held 30
      assert.equal(await store.settle([tenant], slow, 25, T0 + 1_600), true);
      assert.deepEqual(await store.read(tenant.key), { spent: 25, held: 30 });
      assert.equal(await store.settle([tenant], slow, 25, T0 + 1_700), false);
      assert.deepEqual(await store.read(tenant.key), { spent: 25, held: 30 });
    });

    it("an expired hold settled before any sweep is still released only once", async () => {
      const tenant = scope(100);
      const slow = hold(60, T0, T0 + 1_000);
      await store.reserve([tenant], slow);
      assert.equal(await store.settle([tenant], slow, 25, T0 + 1_500), true);
      assert.deepEqual(await store.read(tenant.key), { spent: 25, held: 0 });
      assert.deepEqual(await store.reserve([tenant], hold(75, T0 + 1_600)), { ok: true });
      assert.deepEqual(await store.read(tenant.key), { spent: 25, held: 75 });
    });
  });

  describe("decided 11 Dec 2026", () => {
    it("every key the scripts write expires with the day: the counters, ':exp' and ':amt'", EXERCISE, async () => {
      const tenant = scope(100);
      const reserved = hold(60);
      await store.reserve([tenant], reserved);
      for (const key of [tenant.key, `${tenant.key}:exp`, `${tenant.key}:amt`]) {
        assert.equal(Number(await raw.call("PEXPIRETIME", key)), tenant.keyExpiresAtMs, `${key} after the reserve`);
      }
      await store.settle([tenant], reserved, 25, T0 + 10);
      assert.equal(Number(await raw.call("PEXPIRETIME", `${tenant.key}:amt`)), tenant.keyExpiresAtMs, "':amt' after the settle (it holds the marker)");
    });

    it("a settled marker outlives the sweep: settled, then every hold expired and swept, a repeat still counts nothing", EXERCISE, async () => {
      const tenant = scope(100);
      const reserved = hold(60, T0, T0 + 1_000);
      await store.reserve([tenant], reserved);
      assert.equal(await store.settle([tenant], reserved, 25, T0 + 10), true);
      assert.deepEqual(await store.reserve([tenant], hold(10, T0 + 5_000, T0 + 6_000)), { ok: true }); // a sweep, long after the expiry
      assert.equal(await store.settle([tenant], reserved, 25, T0 + 5_500), false);
      assert.deepEqual(await store.read(tenant.key), { spent: 25, held: 10 });
    });

    it("settle releases the amount the store holds, never the one the caller passes", EXERCISE, async () => {
      const tenant = scope(100);
      const reserved = hold(60);
      await store.reserve([tenant], reserved);
      assert.equal(await store.settle([tenant], { id: reserved.id, micros: 999 }, 25, T0 + 10), true);
      assert.deepEqual(await store.read(tenant.key), { spent: 25, held: 0 });
    });

    it("a hold still counts at the very moment of its expiry: it's expired once that moment has passed", EXERCISE, async () => {
      const tenant = scope(100);
      await store.reserve([tenant], hold(60, T0, T0 + 1_000));
      assert.deepEqual(await store.reserve([tenant], hold(50, T0 + 1_000)), { ok: false, refusedBy: tenant });
      assert.deepEqual(await store.reserve([tenant], hold(50, T0 + 1_001)), { ok: true });
    });

    it("compares times exactly at any size a double holds exactly (a Lua number written into a command string loses digits)", async () => {
      const tenant = scope(100);
      const t = 1_234_567_890_123_456; // 16 digits: '(' .. t in Lua gives '(1.2345678901235e+15'
      await store.reserve([tenant], hold(60, t, t + 1_000));
      assert.deepEqual(await store.reserve([tenant], hold(50, t + 1_000)), { ok: false, refusedBy: tenant }, "still counts at its expiry");
      assert.deepEqual(await store.reserve([tenant], hold(50, t + 1_001)), { ok: true }, "expired once that has passed");
    });

    it("one reserve sweeps every expired hold, however many", EXERCISE, async () => {
      const tenant = scope(1_000);
      for (let i = 0; i < 1_000; i++) await store.reserve([tenant], hold(1, T0, T0 + 1_000)); // the cap is full, and every one crashes
      assert.deepEqual(await store.reserve([tenant], hold(1_000, T0 + 1_001)), { ok: true });
      assert.deepEqual(await store.read(tenant.key), { spent: 0, held: 1_000 });
      assert.equal(await raw.zcard(`${tenant.key}:exp`), 1);
    });

    it("a reserve the second scope refuses leaves no hold in either scope (a guard: check every scope, then write)", async () => {
      const tenant = scope(1_000);
      const feature = scope(50, "feature t/search");
      const refused = hold(60);
      assert.deepEqual(await store.reserve([tenant, feature], refused), { ok: false, refusedBy: feature });
      for (const key of [tenant.key, feature.key]) {
        assert.equal(await raw.zscore(`${key}:exp`, refused.id), null, `${key}:exp`);
        assert.equal(await raw.hget(`${key}:amt`, refused.id), null, `${key}:amt`);
      }
      assert.deepEqual(await store.read(tenant.key), { spent: 0, held: 0 });
    });
  });
});
