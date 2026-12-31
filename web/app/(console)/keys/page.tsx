import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import type { Metadata } from "next";
import { keys } from "@/lib/query-keys";
import { keysEnvelope } from "@/lib/server/envelopes";
import { KeysView } from "./keys-view";

export const metadata: Metadata = { title: "API keys" };

export default async function KeysPage() {
  // Local (fixtures, or the gap notice): seeded so the table is on the first paint.
  const seed = new QueryClient();
  seed.setQueryData(keys.apiKeys, await keysEnvelope());
  return (
    <HydrationBoundary state={dehydrate(seed)}>
      <KeysView />
    </HydrationBoundary>
  );
}
