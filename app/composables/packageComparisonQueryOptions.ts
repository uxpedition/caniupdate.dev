import { queryOptions } from '@tanstack/vue-query';
import type { QueryFunctionContext, UndefinedInitialQueryOptionsWithDataTag } from '@tanstack/vue-query';
import { Effect, flow, Predicate, Schema, Tuple } from 'effect';
import type { $Fetch, H3Event$Fetch, NitroFetchOptions } from 'nitropack/types';
import type { MaybeRefOrGetter } from 'vue';

import { PackageDeclarationsResponseSchema } from '#shared/comparison/comparison.defs';
import type { PackageDeclarationsResponse } from '#shared/comparison/comparison.defs';
import { formatTraceparent } from '#shared/telemetry/traceContext.defs';

import { runComparisonTier } from './comparisonPageTelemetry';
import type { ComparisonTierTelemetry } from './comparisonPageTelemetry';
import { comparisonQueryGcTime, comparisonQueryIdentity, type ComparisonQueryInputs } from './comparisonQueryPolicy';

export const PACKAGE_COMPARISON_QUERY_KEY_PREFIX = ['npm', 'packages', 'comparison'] as const;

export const PACKAGE_COMPARISON_STALE_TIME = 60_000;

type NuxtRequestFetch = H3Event$Fetch | $Fetch;

type PackageComparisonQueryKey = readonly [...typeof PACKAGE_COMPARISON_QUERY_KEY_PREFIX, string, string, string];

type PackageComparisonQueryContext = QueryFunctionContext<PackageComparisonQueryKey>;

const declarationsQueryKey = (inputs: ComparisonQueryInputs): PackageComparisonQueryKey =>
  Tuple.make(...PACKAGE_COMPARISON_QUERY_KEY_PREFIX, inputs.packageName.value, inputs.from.value, inputs.to.value);

const decodeDeclarations = flow(
  Schema.decodeUnknownEffect(PackageDeclarationsResponseSchema),
  Effect.mapError(() => new Error('Invalid package declarations response')),
);

const decodeFetchedDeclarations = Effect.flatMap(decodeDeclarations);

const loadDeclarations = (
  { queryKey, signal, client }: PackageComparisonQueryContext,
  requestFetch: NuxtRequestFetch,
  diagnostics: ComparisonTierTelemetry | undefined,
): Promise<PackageDeclarationsResponse> => {
  const [, , , packageName, from, to] = queryKey;

  return runComparisonTier(
    'declarations',
    diagnostics,
    signal,
    Predicate.isNotUndefined(client.getQueryData(queryKey)),
    (context) => {
      const options: NitroFetchOptions<string> = { query: { from, to }, retry: false, signal };

      if (context !== undefined) options.headers = { traceparent: formatTraceparent(context) };

      // Vue Query requires a Promise and owns cancellation; keep its exact signal and native fetch failures.
      // Native URI encoding keeps the package in one segment and retains malformed-surrogate URIError.
      return Effect.runPromise(
        Effect.tryPromise({
          try: () => requestFetch<unknown>(`/api/package/${encodeURIComponent(packageName)}/compare`, options),
          catch: (cause) => cause,
        }).pipe(decodeFetchedDeclarations),
      );
    },
  );
};

/** The reactive declaration-query options handle shared by `useQuery`, prefetch, and cache removal. */
export type PackageComparisonQueryOptions = UndefinedInitialQueryOptionsWithDataTag<
  PackageDeclarationsResponse,
  Error,
  PackageDeclarationsResponse,
  PackageComparisonQueryKey
>;

export const packageComparisonQueryOptions = (
  requestFetch: NuxtRequestFetch,
  packageName: MaybeRefOrGetter<string>,
  fromVersion: MaybeRefOrGetter<string>,
  toVersion: MaybeRefOrGetter<string>,
  diagnostics?: ComparisonTierTelemetry,
): PackageComparisonQueryOptions => {
  const identity = comparisonQueryIdentity(declarationsQueryKey, packageName, fromVersion, toVersion, true);

  const options = queryOptions({
    queryKey: identity.queryKey,
    queryFn: (context: PackageComparisonQueryContext) => loadDeclarations(context, requestFetch, diagnostics),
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
