import { queryOptions } from '@tanstack/vue-query';
import type { QueryClient, QueryFunctionContext } from '@tanstack/vue-query';
import { Effect, flow, Match, pipe, Predicate, Schema, Tuple } from 'effect';
import type { $Fetch, H3Event$Fetch, NitroFetchOptions } from 'nitropack/types';
import type { MaybeRefOrGetter } from 'vue';

import { PackageMeasurementsResponseSchema } from '#shared/comparison/comparison.defs';
import type { PackageMeasurementsResponse } from '#shared/comparison/comparison.defs';
import {
  EVIDENCE_CACHE_ONLY_HEADER,
  EVIDENCE_CACHE_ONLY_VALUE,
} from '#shared/comparison/evidence/packageEvidence.defs';
import { formatTraceparent } from '#shared/telemetry/traceContext.defs';

import { runComparisonTier } from './comparisonPageTelemetry';
import type { ComparisonTierTelemetry } from './comparisonPageTelemetry';
import { comparisonQueryGcTime, comparisonQueryIdentity, type ComparisonQueryInputs } from './comparisonQueryPolicy';
import { PACKAGE_COMPARISON_STALE_TIME } from './packageComparisonQueryOptions';

export const PACKAGE_MEASUREMENTS_QUERY_KEY_PREFIX = ['npm', 'packages', 'measurements'] as const;

type NuxtRequestFetch = H3Event$Fetch | $Fetch;

type PackageMeasurementsQueryKey = readonly [...typeof PACKAGE_MEASUREMENTS_QUERY_KEY_PREFIX, string, string, string];

type PackageMeasurementsQueryContext = QueryFunctionContext<PackageMeasurementsQueryKey>;

const measurementsQueryKey = (inputs: ComparisonQueryInputs): PackageMeasurementsQueryKey =>
  Tuple.make(...PACKAGE_MEASUREMENTS_QUERY_KEY_PREFIX, inputs.packageName.value, inputs.from.value, inputs.to.value);

const decodeMeasurements = flow(
  Schema.decodeUnknownEffect(PackageMeasurementsResponseSchema, { onExcessProperty: 'error' }),
  Effect.mapError(() => new Error('Invalid package measurements response')),
);

const decodeFetchedMeasurements = Effect.flatMap(decodeMeasurements);

const isPartialMeasurement = pipe(
  (result: PackageMeasurementsResponse) => result.comparison.advisories.status !== 'available',
  Predicate.or((result: PackageMeasurementsResponse) => result.from.tarball.status !== 'available'),
  Predicate.or((result: PackageMeasurementsResponse) => result.to.tarball.status !== 'available'),
  Predicate.or((result: PackageMeasurementsResponse) => result.from.bundleSize.status !== 'available'),
  Predicate.or((result: PackageMeasurementsResponse) => result.to.bundleSize.status !== 'available'),
);

const measurementsOutcome = Match.type<PackageMeasurementsResponse>().pipe(
  Match.when(isPartialMeasurement, () => 'partial' as const),
  Match.orElse(() => 'success' as const),
);

const isSuccessfulQuery = Match.type<{ status: string } | undefined>().pipe(
  Match.when({ status: 'success' }, () => true),
  Match.orElse(() => false),
);

const loadMeasurements = (
  { queryKey, signal, client }: PackageMeasurementsQueryContext,
  requestFetch: NuxtRequestFetch,
  diagnostics: ComparisonTierTelemetry | undefined,
  cacheOnly = false,
): Promise<PackageMeasurementsResponse> => {
  const [, , , packageName, from, to] = queryKey;

  return runComparisonTier(
    'measurements',
    diagnostics,
    signal,
    Predicate.isNotUndefined(client.getQueryData(queryKey)),
    (context) => {
      const options: NitroFetchOptions<string> = { query: { from, to }, retry: false, signal };

      if (context !== undefined || cacheOnly) {
        const headers: Record<string, string> = {};

        if (context !== undefined) headers.traceparent = formatTraceparent(context);

        if (cacheOnly) headers[EVIDENCE_CACHE_ONLY_HEADER] = EVIDENCE_CACHE_ONLY_VALUE;

        options.headers = headers;
      }

      // Vue Query requires a Promise and owns cancellation; keep its exact signal and native fetch failures.
      // Native URI encoding keeps the package in one segment and retains malformed-surrogate URIError.
      return Effect.runPromise(
        Effect.tryPromise({
          try: () =>
            requestFetch<unknown>(`/api/package/${encodeURIComponent(packageName)}/compare/measurements`, options),
          catch: (cause) => cause,
        }).pipe(decodeFetchedMeasurements),
      );
    },
    measurementsOutcome,
  );
};

export const packageMeasurementsQueryOptions = (
  requestFetch: NuxtRequestFetch,
  packageName: MaybeRefOrGetter<string>,
  fromVersion: MaybeRefOrGetter<string>,
  toVersion: MaybeRefOrGetter<string>,
  diagnostics?: ComparisonTierTelemetry,
) => {
  const identity = comparisonQueryIdentity(
    measurementsQueryKey,
    packageName,
    fromVersion,
    toVersion,
    import.meta.client === true,
  );

  const options = queryOptions({
    queryKey: identity.queryKey,
    queryFn: (context: PackageMeasurementsQueryContext) => loadMeasurements(context, requestFetch, diagnostics),
    // Automatic collection is client-only. SSR explicitly prefetches eligible reviewed comparisons
    // and stored briefing hits rather than collecting expensive evidence for every route.
    enabled: identity.enabled,
    staleTime: PACKAGE_COMPARISON_STALE_TIME,
    retry: false,
    retryOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const gcTime = comparisonQueryGcTime(import.meta.client);

  // Assign only a present gcTime: SSR must retain the Query client's default.
  if (Predicate.isNotUndefined(gcTime)) options.gcTime = gcTime;

  return options;
};

/** Prefetch measurements during SSR and remove failures so the browser can start from a pending query state. */
export const prefetchPackageMeasurements = async (
  requestFetch: NuxtRequestFetch,
  queryClient: QueryClient,
  packageName: string,
  fromVersion: string,
  toVersion: string,
): Promise<boolean> => {
  const options = packageMeasurementsQueryOptions(requestFetch, packageName, fromVersion, toVersion);
  options.queryFn = (context: PackageMeasurementsQueryContext) =>
    loadMeasurements(context, requestFetch, undefined, true);
  // Preserve the native call/catch/await phase: a synchronous query throw is not a removable rejection.
  await queryClient.query(options).catch(() => undefined);

  if (isSuccessfulQuery(queryClient.getQueryState(options.queryKey))) return true;

  queryClient.removeQueries({ queryKey: options.queryKey });

  return false;
};
