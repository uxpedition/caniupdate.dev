import { queryOptions } from '@tanstack/vue-query';
import type { QueryFunctionContext, UndefinedInitialQueryOptionsWithDataTag } from '@tanstack/vue-query';
import { Effect, Predicate, Schema, String, Tuple } from 'effect';
import type { $Fetch, H3Event$Fetch } from 'nitropack/types';
import { computed, toValue, type MaybeRefOrGetter } from 'vue';

import {
  PackagePublicationTimesRequestSchema,
  PackagePublicationTimesResponseSchema,
  type PackagePublicationTimesResponse,
} from '#shared/comparison/package/publicationTimes.defs';

import { comparisonQueryGcTime, comparisonQueryIdentity, type ComparisonQueryInputs } from './comparisonQueryPolicy';
import { PACKAGE_COMPARISON_STALE_TIME } from './packageComparisonQueryOptions';

const PUBLICATION_TIMES_KEY_PREFIX = ['npm', 'packages', 'publication-times'] as const;

type NuxtRequestFetch = H3Event$Fetch | $Fetch;

type PublicationTimesKey = readonly [...typeof PUBLICATION_TIMES_KEY_PREFIX, string, string, string];

type PublicationTimesContext = QueryFunctionContext<PublicationTimesKey>;

const publicationTimesKey = (inputs: ComparisonQueryInputs): PublicationTimesKey =>
  Tuple.make(...PUBLICATION_TIMES_KEY_PREFIX, inputs.packageName.value, inputs.from.value, inputs.to.value);

const isPublicationRequest = Schema.is(PackagePublicationTimesRequestSchema);

const hasExactIdentity = (key: PublicationTimesKey): boolean => {
  const [, , , packageName, from, to] = key;

  return isPublicationRequest({ packageName, from, to });
};

const decodePublicationTimes = Schema.decodeUnknownEffect(PackagePublicationTimesResponseSchema, {
  onExcessProperty: 'error',
});

const invalidResponse = () => new Error('Invalid package publication times response');

const loadPublicationTimes = Effect.fnUntraced(function* (
  { queryKey, signal }: PublicationTimesContext,
  requestFetch: NuxtRequestFetch,
) {
  const [, , , packageName, from, to] = queryKey;

  // Vue Query owns the native Promise and AbortSignal; encode the package as one URI segment.
  const raw = yield* Effect.tryPromise({
    try: () =>
      requestFetch<unknown>(`/api/package/${encodeURIComponent(packageName)}/publication-times`, {
        query: { from, to },
        retry: false,
        signal,
      }),
    catch: (cause) => cause,
  });

  const result = yield* decodePublicationTimes(raw).pipe(Effect.mapError(invalidResponse));

  if (
    !String.Equivalence(result.packageName, packageName) ||
    !String.Equivalence(result.from.version, from) ||
    !String.Equivalence(result.to.version, to)
  ) {
    return yield* Effect.fail(invalidResponse());
  }

  return result;
});

export type PackagePublicationTimesQueryOptions = UndefinedInitialQueryOptionsWithDataTag<
  PackagePublicationTimesResponse,
  Error,
  PackagePublicationTimesResponse,
  PublicationTimesKey
>;

/** Client-only exact-release evidence. Construct its observer before the page's first await. */
export const packagePublicationTimesQueryOptions = (
  requestFetch: NuxtRequestFetch,
  packageName: MaybeRefOrGetter<string>,
  fromVersion: MaybeRefOrGetter<string>,
  toVersion: MaybeRefOrGetter<string>,
  ready: MaybeRefOrGetter<boolean> = true,
): PackagePublicationTimesQueryOptions => {
  const identity = comparisonQueryIdentity(
    publicationTimesKey,
    packageName,
    fromVersion,
    toVersion,
    import.meta.client === true,
  );

  const isEnabled = Predicate.and(
    () => identity.enabled.value && toValue(ready),
    () => hasExactIdentity(identity.queryKey.value),
  );

  const options = queryOptions({
    queryKey: identity.queryKey,
    queryFn: (context: PublicationTimesContext) => Effect.runPromise(loadPublicationTimes(context, requestFetch)),
    enabled: computed(isEnabled),
    staleTime: (query) =>
      query.state.status !== 'error' &&
      query.state.data?.from.status === 'available' &&
      query.state.data.to.status === 'available'
        ? PACKAGE_COMPARISON_STALE_TIME
        : 0,
    retry: false,
    retryOnMount: true,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const gcTime = comparisonQueryGcTime(import.meta.client);

  if (Predicate.isNotUndefined(gcTime)) options.gcTime = gcTime;

  return options;
};
