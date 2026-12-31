import { parseAsInteger, parseAsString, parseAsStringLiteral, type inferParserType } from "nuqs/server";
import { OUTCOMES } from "./contracts";

/**
 * The request log's filters in the URL. One definition for the page (nuqs, in the browser) and for
 * the server, which seeds the first page into the cache under the same key.
 */
export const requestParams = {
  q: parseAsString.withDefault(""),
  route: parseAsString,
  outcome: parseAsStringLiteral(OUTCOMES),
  page: parseAsInteger.withDefault(0),
  size: parseAsInteger.withDefault(25),
};

export const PAGE_SIZES = [10, 25, 50, 100] as const;

/** URL state → the request log query (and its cache key). An unknown page size falls back to 25. */
export function requestQuery(params: inferParserType<typeof requestParams>) {
  const pageSize = (PAGE_SIZES as readonly number[]).includes(params.size) ? params.size : 25;
  return { q: params.q, route: params.route, outcome: params.outcome, page: params.page, pageSize };
}
