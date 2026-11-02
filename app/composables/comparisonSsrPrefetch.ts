import type { QueryClient } from '@tanstack/vue-query';
import { Effect, flow, String } from 'effect';
import type { H3Event } from 'h3';
import type { $Fetch, H3Event$Fetch } from 'nitropack/types';

import { decodeStoredBriefingResult } from '#shared/comparison/briefing/storedBriefing.defs';
import type { StoredBriefingResult } from '#shared/comparison/briefing/storedBriefing.defs';
import { packageBriefingQueryKey, type PackageBriefingResponse } from '~/composables/packageBriefingQueryOptions';

type NuxtRequestFetch = H3Event$Fetch | $Fetch;

type StoredComparisonPrefetch = {
  readonly readStoredBriefing: () => Promise<StoredBriefingResult>;
  readonly prefetchMeasurements: () => Promise<boolean>;
  readonly queryClient: QueryClient;
  readonly event: Pick<H3Event, 'context'>;
  readonly packageName: string;
  readonly from: string;
  readonly to: string;
};

const isBlankSelector = flow(String.trim, String.isEmpty);

const measurementRejected = (): false => false;

const startReviewedMeasurements = Effect.fnUntraced(function* (
  event: StoredComparisonPrefetch['event'],
  prefetchMeasurements: StoredComparisonPrefetch['prefetchMeasurements'],
) {
  if (event.context.comparisonIndexable === true) {
    // Invocation throws stay outside the stored-read recovery region; only Promise rejections become false.
    return yield* Effect.sync(() => prefetchMeasurements().catch(measurementRejected));
  }

  return undefined;
});

const hydrateStoredComparison = Effect.fnUntraced(function* (
  stored: StoredBriefingResult,
  queryClient: QueryClient,
  packageName: string,
  from: string,
  to: string,
) {
  if (stored.status !== 'available' || stored.packageName !== packageName || stored.from !== from || stored.to !== to) {
    return false;
  }

  yield* Effect.sync(() =>
    queryClient.setQueryData<PackageBriefingResponse>(packageBriefingQueryKey(packageName, from, to), {
      packageName: stored.packageName,
      from: stored.from,
      to: stored.to,
      briefing: stored.briefing,
    }),
  );

  return true;
});

const selectMeasurements = Effect.fnUntraced(function* (
  prefetchMeasurements: StoredComparisonPrefetch['prefetchMeasurements'],
  reviewed: Promise<boolean> | undefined,
) {
  if (reviewed !== undefined) return reviewed;

  return yield* Effect.sync(() => prefetchMeasurements());
});

const markCompleteComparison = Effect.fnUntraced(function* (
  event: StoredComparisonPrefetch['event'],
  measurementsSucceeded: boolean,
) {
  if (measurementsSucceeded) {
    yield* Effect.sync(() => {
      event.context.comparisonHtmlCacheable = true;
    });
  }
});

// Encode the package once as one native URI segment, including the native malformed-surrogate failure.
/** Fetch and strictly decode the stored result for the exact server-resolved comparison. */
export const readStoredComparisonBriefing = async (
  requestFetch: NuxtRequestFetch,
  packageName: string,
  from: string,
  to: string,
): Promise<StoredBriefingResult> =>
  decodeStoredBriefingResult(
    await requestFetch<unknown>(`/api/package/${encodeURIComponent(packageName)}/compare/briefing`, {
      query: { from, to },
      retry: false,
    }),
  );

/** Hydrate a public stored success; only a complete SSR comparison becomes edge-cacheable. */
export const prefetchStoredComparison = async ({
  readStoredBriefing,
  prefetchMeasurements,
  queryClient,
  event,
  packageName,
  from,
  to,
}: StoredComparisonPrefetch): Promise<void> => {
  if (isBlankSelector(packageName) || isBlankSelector(from) || isBlankSelector(to)) return;

  const reviewedMeasurements = Effect.runSync(startReviewedMeasurements(event, prefetchMeasurements));

  // Native awaits preserve the library callback turns, including the finally await on a miss.
  // Effect.promise adds a .then/resume boundary; runPromise adds another exit continuation.
  try {
    const stored = await readStoredBriefing();

    if (!Effect.runSync(hydrateStoredComparison(stored, queryClient, packageName, from, to))) return;

    const measurementsSucceeded = await Effect.runSync(selectMeasurements(prefetchMeasurements, reviewedMeasurements));
    Effect.runSync(markCompleteComparison(event, measurementsSucceeded));
  } catch {
    // Evidence, storage, or protocol failures opt out of caching and preserve the browser's existing POST path.
  } finally {
    await reviewedMeasurements;
  }
};
