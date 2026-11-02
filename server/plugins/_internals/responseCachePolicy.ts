import { Array, Match, Predicate, String, flow } from 'effect';
import { getRequestURL, getResponseHeader, getResponseStatus, setResponseHeader } from 'h3';
import type { H3Event } from 'h3';

const ONE_YEAR_EDGE_TTL_SECONDS = 31_536_000;

const LONG_LIVED_PAGE_PATHS: readonly string[] = ['/', '/privacy', '/about'];

const COMPARISON_EDGE_TTL_SECONDS = 43_200;

const isHtmlContentType = Match.type<string | undefined>().pipe(
  Match.when(Predicate.isNotNullish, flow(String.toLowerCase, String.startsWith('text/html'))),
  Match.orElse(() => false),
);

const isSuccessfulGet = Predicate.and(
  (event: H3Event) => event.method === 'GET',
  (event: H3Event) => getResponseStatus(event) === 200,
);

const noStore = (event: H3Event): void => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  setResponseHeader(event, 'Cloudflare-CDN-Cache-Control', 'no-store');
};

const cacheHtmlAtEdge = (event: H3Event, ttlSeconds: number): void => {
  // Browsers must revalidate; Cloudflare's higher-precedence directive owns the edge TTL and forbids stale serving.
  setResponseHeader(event, 'Cache-Control', 'no-cache');
  setResponseHeader(event, 'Cloudflare-CDN-Cache-Control', `public, max-age=${ttlSeconds}, must-revalidate`);
};

const applyComparisonCache = Match.fn((event: H3Event) => event.context.comparisonHtmlCacheable === true).pipe(
  Match.when(true, (_cacheable, event) => cacheHtmlAtEdge(event, COMPARISON_EDGE_TTL_SECONDS)),
  Match.orElse((_cacheable, event) => noStore(event)),
);

const applyHtmlCache = Match.fn((event: H3Event) =>
  Array.contains(LONG_LIVED_PAGE_PATHS, getRequestURL(event).pathname),
).pipe(
  Match.when(true, (_staticPage, event) => cacheHtmlAtEdge(event, ONE_YEAR_EDGE_TTL_SECONDS)),
  Match.orElse((_staticPage, event) => applyComparisonCache(event)),
);

const applyCache = Match.fn(
  (event: H3Event, contentType: string | undefined) =>
    isSuccessfulGet(event) && isHtmlContentType(contentType) === true,
).pipe(
  Match.when(true, (_htmlGet, event) => applyHtmlCache(event)),
  Match.orElse((_htmlGet, event) => noStore(event)),
);

/** Only complete, public HTML gets an edge TTL; every other Nitro response opts out of heuristic caching. */
export const applyResponseCachePolicy = (event: H3Event): void => {
  // H3 reads and writes stay synchronous: its original throws must escape without an Effect runtime wrapper.
  const contentType = getResponseHeader(event, 'content-type');

  applyCache(event, contentType);
};
