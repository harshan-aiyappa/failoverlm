/**
 * Runs the fake provider on its own, for poking at it by hand:
 *
 *   npm run fake
 *   curl -N http://127.0.0.1:8787/v1/chat/completions \
 *     -H 'content-type: application/json' \
 *     -H 'x-fake-scenario: {"tokenDelayMs":200,"failAfterTokens":4,"failMode":"error-event"}' \
 *     -d '{"model":"fake","stream":true,"messages":[{"role":"user","content":"hi"}]}'
 */
import { SCENARIO_HEADER, startFakeProvider } from "../src/testing/fake-provider.ts";

const port = Number(process.env.PORT ?? 8787);
if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  console.error(`PORT must be a port number, got "${process.env.PORT}"`);
  process.exit(1);
}

const fake = await startFakeProvider({ port });
console.log(`Fake provider on ${fake.baseUrl}`);
console.log(`Pick a behaviour per request with the ${SCENARIO_HEADER} header (see src/testing/fake-provider.ts).`);

const stop = async (): Promise<void> => {
  await fake.close();
  process.exit(0);
};
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
