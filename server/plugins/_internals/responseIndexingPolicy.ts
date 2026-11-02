import { Array, Match, Predicate, String, flow } from 'effect';
import { constVoid } from 'effect/Function';
import { getRequestURL, getResponseHeader, getResponseStatus, setResponseHeader } from 'h3';
import type { H3Event } from 'h3';

import { INDEXABLE_STATIC_PATHS } from '#shared/site/discovery';

const isHtmlContentType = Match.type<string | undefined>().pipe(
  Match.when(Predicate.isNotNullish, flow(String.toLowerCase, String.startsWith('text/html'))),
  Match.orElse(() => false),
);

const isSuccessfulHtml = Predicate.and(
  (event: H3Event) => getResponseStatus(event) === 200,
  (event: H3Event) => isHtmlContentType(getResponseHeader(event, 'content-type')) === true,
);

const isIndexable = Predicate.or(
  (event: H3Event) => Array.contains(INDEXABLE_STATIC_PATHS, getRequestURL(event).pathname),
  (event: H3Event) => event.context.comparisonIndexable === true,
);

/** A deployment opt-in and useful SSR facts are independent requirements; headers survive all page head owners. */
export const applyResponseIndexingPolicy = Match.fn((event: H3Event, indexingEnabled: boolean) => {
  // Read status/HTML before deployment opt-in, preserving H3 getter and exception phases.
  const successfulHtml = isSuccessfulHtml(event);

  return indexingEnabled && successfulHtml && isIndexable(event);
}).pipe(
  // Native synchronous writes preserve H3's thrown identity; eligible responses leave route-owned headers alone.
  Match.when(false, (_eligible, event): void => setResponseHeader(event, 'X-Robots-Tag', 'noindex, follow')),
  Match.orElse(constVoid),
);
