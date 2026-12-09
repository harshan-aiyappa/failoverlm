/**
 * Tests that need Valkey or Postgres run against `docker compose up -d`
 * locally and service containers in CI. Without them, those tests are skipped
 * with a reason, unless FAILOVERLM_REQUIRE_STORES is set (CI sets it), where a
 * missing store is a failure: a skipped money test must never pass for a run.
 */
import { createConnection } from "node:net";

export const TEST_VALKEY_URL = process.env.FAILOVERLM_TEST_VALKEY_URL ?? "redis://127.0.0.1:6390";
export const TEST_DATABASE_URL = process.env.FAILOVERLM_TEST_DATABASE_URL ?? "postgres://failoverlm@127.0.0.1:5442/failoverlm";

/** False when the store's port answers; otherwise the reason to skip. Throws instead when stores are required. */
export async function skipUnlessReachable(url: string, name: string): Promise<string | false> {
  const { hostname, port } = new URL(url);
  const reachable = await new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: hostname, port: Number(port), timeout: 500 });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(false));
  });
  if (reachable) return false;
  const reason = `${name} isn't reachable at ${hostname}:${port}: run docker compose up -d`;
  if (process.env.FAILOVERLM_REQUIRE_STORES) throw new Error(reason);
  return reason;
}
