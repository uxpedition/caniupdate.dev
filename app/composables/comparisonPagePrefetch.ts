import { QueryClient } from '@tanstack/vue-query';
import { Effect, Option, String } from 'effect';
import { constVoid } from 'effect/Function';
import type { H3Event } from 'h3';
import type { $Fetch, H3Event$Fetch } from 'nitropack/types';
import { toValue } from 'vue';

import { setResponseStatus } from '#imports';
import type { PackageDeclarationsResponse, PackageMeasurementsResponse } from '#shared/comparison/comparison.defs';
import { isReviewedComparisonIndexable } from '#shared/site/reviewedComparisons';
import { prefetchDeclarations } from '~/composables/comparisonDeclarationsPrefetch';
import { prefetchStoredComparison, readStoredComparisonBriefing } from '~/composables/comparisonSsrPrefetch';
import type { PackageComparisonQueryOptions } from '~/composables/packageComparisonQueryOptions';
import {
  packageMeasurementsQueryOptions,
  prefetchPackageMeasurements,
} from '~/composables/packageMeasurementsQueryOptions';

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

// Vue Query owns its request Promise, synchronous cache transfer, and cancellation.
const measurementPrefetch = (input: PageStoredPrefetch, packageName: string, from: string, to: string) => {
  let client: QueryClient | undefined;

  return {
    prefetchMeasurements: () => {
      client = new QueryClient();

      return prefetchPackageMeasurements(input.requestFetch, client, packageName, from, to);
    },
    hydrateMeasurements: () => {
      if (client === undefined) return;
      const options = packageMeasurementsQueryOptions(input.requestFetch, packageName, from, to);
      const key = toValue(options.queryKey);
      const state = client.getQueryState<PackageMeasurementsResponse>(key);

      if (state?.data !== undefined) {
        input.queryClient.setQueryData(key, state.data, { updatedAt: state.dataUpdatedAt });
      }
    },
    clear: () => {
      if (client !== undefined) {
        void client.cancelQueries();
        client.clear();
      }
    },
  };
};

const comparisonForSsr = Effect.fnUntraced(function* (input: PageStoredPrefetch) {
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

  const measurements = measurementPrefetch(input, packageName, from, to);
  yield* Effect.tryPromise({
    try: () =>
      prefetchStoredComparison({
        readStoredBriefing: (signal, deadlineAt) =>
          readStoredComparisonBriefing(input.requestFetch, packageName, from, to, signal, deadlineAt),
        prefetchMeasurements: measurements.prefetchMeasurements,
        hydrateMeasurements: measurements.hydrateMeasurements,
        queryClient: input.queryClient,
        event: request.value,
        packageName,
        from,
        to,
      }),
    catch: (cause) => cause,
  }).pipe(Effect.ensuring(Effect.sync(measurements.clear)));
});

/** Only the stored-tier request is trimmed here; client query identity stays with its query owner. */
export const prefetchComparisonForSsr = (input: PageStoredPrefetch): Promise<void> =>
  Effect.runPromise(comparisonForSsr(input));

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
