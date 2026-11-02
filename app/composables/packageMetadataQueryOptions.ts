import { queryOptions } from '@tanstack/vue-query';
import type { QueryFunctionContext } from '@tanstack/vue-query';
import { Effect, Option, Schema, String, Tuple } from 'effect';
import type { $Fetch, H3Event$Fetch } from 'nitropack/types';
import { computed, toValue, type MaybeRefOrGetter } from 'vue';

import { ParsedPackageMetadataSchema, type ParsedPackageMetadata } from '#shared/comparison/package/package.defs';
import type { TelemetryRuntime } from '#shared/telemetry/telemetry';

import { PACKAGE_METADATA_FLOW, reportPackageRequest } from './flowTelemetry';

export const PACKAGE_METADATA_QUERY_KEY_PREFIX = ['npm', 'packages', 'metadata'] as const;

export const PACKAGE_METADATA_STALE_TIME = 60_000;

type NuxtRequestFetch = H3Event$Fetch | $Fetch;

type PackageMetadataQueryKey = readonly [...typeof PACKAGE_METADATA_QUERY_KEY_PREFIX, string];

type PackageMetadataQueryContext = QueryFunctionContext<PackageMetadataQueryKey>;

const decodePackageMetadata = Schema.decodeUnknownEffect(ParsedPackageMetadataSchema);

const sanitizeMetadataSchemaError = Effect.mapError(() => new Error('Invalid package metadata response'));

const packageNameOrEmpty = Option.getOrElse(() => '');

const fetchPackageMetadata = Effect.fnUntraced(function* (
  requestFetch: NuxtRequestFetch,
  packageName: string,
  signal: AbortSignal,
) {
  // Keep one native URI segment, including exact scoped-name escaping and malformed-surrogate URIError.
  const response = yield* Effect.tryPromise({
    try: () => requestFetch<unknown>(`/api/package/${encodeURIComponent(packageName)}`, { retry: false, signal }),
    catch: (error) => error,
  });

  return yield* decodePackageMetadata(response).pipe(sanitizeMetadataSchemaError);
});

export const packageMetadataQueryOptions = (
  requestFetch: NuxtRequestFetch,
  packageName: MaybeRefOrGetter<string | null>,
  telemetryRuntime?: TelemetryRuntime,
) => {
  const normalizedPackageName = computed(() =>
    String.trim(packageNameOrEmpty(Option.fromNullishOr(toValue(packageName)))),
  );

  const options = queryOptions({
    queryKey: computed<PackageMetadataQueryKey>(() =>
      Tuple.make(...PACKAGE_METADATA_QUERY_KEY_PREFIX, normalizedPackageName.value),
    ),
    queryFn: async ({ queryKey, signal }: PackageMetadataQueryContext): Promise<ParsedPackageMetadata> => {
      const packageName = queryKey[3];

      return reportPackageRequest(
        telemetryRuntime,
        PACKAGE_METADATA_FLOW,
        signal,
        // Vue Query and the telemetry reporter require a Promise of a plain value, not an Effect.
        () => Effect.runPromise(fetchPackageMetadata(requestFetch, packageName, signal)),
        (metadata) => metadata.versions.length,
      );
    },
    enabled: computed(() => String.isNonEmpty(normalizedPackageName.value)),
    staleTime: PACKAGE_METADATA_STALE_TIME,
    retry: false,
    retryOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  // Client-only: SSR leaves gcTime unset so the Query client default applies on the server.
  if (import.meta.client) {
    options.gcTime = 5 * 60_000;
  }

  return options;
};
