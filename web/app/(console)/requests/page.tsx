import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import type { Metadata } from "next";
import { createLoader, type SearchParams } from "nuqs/server";
import { Suspense } from "react";
import { keys } from "@/lib/query-keys";
import { requestParams, requestQuery } from "@/lib/request-params";
import { requestQuerySchema, requestsEnvelope } from "@/lib/server/envelopes";
import { RequestsView } from "./requests-view";

export const metadata: Metadata = { title: "Request logs" };

const loadParams = createLoader(requestParams);

export default async function RequestsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  // Local (fixtures, or the gap notice): the page the URL asks for is seeded under the key the
  // view will ask for, so the table is on the first paint. A query the API would refuse isn't seeded.
  const seed = new QueryClient();
  const query = requestQuery(loadParams(await searchParams));
  const parsed = requestQuerySchema.safeParse(query);
  if (parsed.success) seed.setQueryData(keys.requests(query), await requestsEnvelope(parsed.data));
  return (
    <HydrationBoundary state={dehydrate(seed)}>
      <Suspense>
        <RequestsView />
      </Suspense>
    </HydrationBoundary>
  );
}
