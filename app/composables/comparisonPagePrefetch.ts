import type { QueryClient } from '@tanstack/vue-query';
import { Option, String } from 'effect';
import { constVoid } from 'effect/Function';
import type { H3Event } from 'h3';
import type { $Fetch, H3Event$Fetch } from 'nitropack/types';

import { setResponseStatus } from '#imports';
import type { PackageDeclarationsResponse } from '#shared/comparison/comparison.defs';
import { isReviewedComparisonIndexable } from '#shared/site/reviewedComparisons';
import { prefetchDeclarations } from '~/composables/comparisonDeclarationsPrefetch';
import { prefetchStoredComparison, readStoredComparisonBriefing } from '~/composables/comparisonSsrPrefetch';
import type { PackageComparisonQueryOptions } from '~/composables/packageComparisonQueryOptions';
import { prefetchPackageMeasurements } from '~/composables/packageMeasurementsQueryOptions';

type NuxtRequestFetch = H3Event$Fetch | $Fetch;

const nonempty = Option.liftPredicate(String.isNonEmpty);

type PageStoredPrefetch = {
  readonly requestEvent: H3Event | undefined;
  readonly requestFetch: NuxtRequestFetch;
  readonly queryClient: QueryClient;
  readonly packageName: string;
  readonly from: string;
  readonly to: string;
};

/** Only the stored-tier request is trimmed here; client query identity stays with its query owner. */
export const prefetchComparisonForSsr = async (input: PageStoredPrefetch): Promise<void> => {
  const packageName = String.trim(input.packageName);

  const from = String.trim(input.from);

  const to = String.trim(input.to);

  const request = Option.gen(function* () {
    const event = yield* Option.fromUndefinedOr(input.requestEvent);

    yield* nonempty(packageName);
    yield* nonempty(from);
    yield* nonempty(to);

    return event;
  });

  if (Option.isNone(request)) return;

  // Keep the native Promise boundary: the stored-tier API owns eager starts and completion timing.
  await prefetchStoredComparison({
    readStoredBriefing: () => readStoredComparisonBriefing(input.requestFetch, packageName, from, to),
    prefetchMeasurements: () =>
      prefetchPackageMeasurements(input.requestFetch, input.queryClient, packageName, from, to),
    queryClient: input.queryClient,
    event: request.value,
    packageName,
    from,
    to,
  });
};

/** Complete declaration status and identity work before considering the independent stored tiers. */
export const prefetchPageDeclarations = async (
  queryClient: QueryClient,
  options: PackageComparisonQueryOptions,
  requestEvent: H3Event | undefined,
  declarations: () => PackageDeclarationsResponse | undefined,
  convergeIdentity: () => Promise<void>,
): Promise<void> => {
  // Native await retains the original Promise rejection and runs request writes in Nuxt's existing phase.
  const failureStatus = await prefetchDeclarations(queryClient, options);

  Option.match(Option.fromUndefinedOr(requestEvent), {
    onNone: constVoid,
    onSome: (event) => {
      Option.match(Option.fromUndefinedOr(failureStatus), {
        onNone: constVoid,
        // App-side H3 and Nitro can use different event implementations; keep Nuxt's status bridge.
        onSome: (status) => setResponseStatus(event, status),
      });
      event.context.comparisonIndexable = isReviewedComparisonIndexable(declarations());
    },
  });

  await convergeIdentity();
};
