import type { QueryClient } from '@tanstack/vue-query';
import { Effect, flow, String } from 'effect';
import type { H3Event } from 'h3';
import type { $Fetch, H3Event$Fetch } from 'nitropack/types';

import { decodeStoredBriefingResult } from '#shared/comparison/briefing/storedBriefing.defs';
import type { StoredBriefingResult } from '#shared/comparison/briefing/storedBriefing.defs';
import {
  EVIDENCE_CACHE_ONLY_HEADER,
  EVIDENCE_CACHE_ONLY_VALUE,
} from '#shared/comparison/evidence/packageEvidence.defs';
import { packageBriefingQueryKey, type PackageBriefingResponse } from '~/composables/packageBriefingQueryOptions';

type NuxtRequestFetch = H3Event$Fetch | $Fetch;

type StoredComparisonPrefetch = {
  readonly readStoredBriefing: (signal: AbortSignal, deadlineAt: number) => Promise<StoredBriefingResult | undefined>;
  readonly prefetchMeasurements: () => Promise<boolean>;
  readonly hydrateMeasurements?: () => void;
  readonly queryClient: QueryClient;
  readonly event: Pick<H3Event, 'context'>;
  readonly packageName: string;
  readonly from: string;
  readonly to: string;
};

const OPTIONAL_SSR_BUDGET_MS = 100;

const isBlankSelector = flow(String.trim, String.isEmpty);

const measurementRejected = (): false => false;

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

// Encode the package once as one native URI segment, including the native malformed-surrogate failure.
/** Fetch and strictly decode the stored result for the exact server-resolved comparison. */
export const readStoredComparisonBriefing = async (
  requestFetch: NuxtRequestFetch,
  packageName: string,
  from: string,
  to: string,
  signal: AbortSignal,
  deadlineAt: number,
): Promise<StoredBriefingResult | undefined> => {
  const result = await requestFetch<unknown>(`/api/package/${encodeURIComponent(packageName)}/compare/briefing`, {
    query: { from, to },
    headers: {
      'x-comparison-ssr-deadline': `${deadlineAt}`,
      [EVIDENCE_CACHE_ONLY_HEADER]: EVIDENCE_CACHE_ONLY_VALUE,
    },
    retry: false,
    signal,
  });

  return result === undefined ? undefined : decodeStoredBriefingResult(result);
};

const hydrateOptionalComparison = Effect.fnUntraced(function* (
  input: StoredComparisonPrefetch,
  reviewedMeasurements: Promise<boolean> | undefined,
  signal: AbortSignal,
  deadlineAt: number,
  deadline: Promise<undefined>,
) {
  const stored = yield* Effect.tryPromise({
    try: () => Promise.race([input.readStoredBriefing(signal, deadlineAt), deadline]),
    catch: (cause) => cause,
  }).pipe(Effect.catch(() => Effect.succeed(undefined)));

  const storedAvailable =
    stored !== undefined &&
    (yield* hydrateStoredComparison(stored, input.queryClient, input.packageName, input.from, input.to));

  const measurements =
    reviewedMeasurements ??
    (storedAvailable ? yield* Effect.sync(() => input.prefetchMeasurements().catch(measurementRejected)) : undefined);

  if (measurements !== undefined) {
    const succeeded = yield* Effect.promise(() => Promise.race([measurements, deadline]));

    if (succeeded === true) {
      yield* Effect.sync(() => {
        input.hydrateMeasurements?.();

        if (storedAvailable) input.event.context.comparisonHtmlCacheable = true;
      });
    }
  }
});

const storedComparisonPrefetch = Effect.fnUntraced(function* (input: StoredComparisonPrefetch) {
  if (isBlankSelector(input.packageName) || isBlankSelector(input.from) || isBlankSelector(input.to)) return;

  const reviewedMeasurements =
    input.event.context.comparisonIndexable === true
      ? yield* Effect.sync(() => input.prefetchMeasurements().catch(measurementRejected))
      : undefined;

  const controller = new AbortController();
  const deadline = Promise.withResolvers<undefined>();
  const deadlineAt = Date.now() + OPTIONAL_SSR_BUDGET_MS;
  const timer = setTimeout(() => deadline.resolve(undefined), OPTIONAL_SSR_BUDGET_MS);

  yield* hydrateOptionalComparison(input, reviewedMeasurements, controller.signal, deadlineAt, deadline.promise).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        clearTimeout(timer);
        controller.abort();
      }),
    ),
  );
});

/** Hydrate timely optional results; only a complete SSR comparison becomes edge-cacheable. */
export const prefetchStoredComparison = (input: StoredComparisonPrefetch): Promise<void> =>
  Effect.runPromise(storedComparisonPrefetch(input));
