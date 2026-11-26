import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { Boolean, flow, Match, Option, Predicate } from 'effect';
import { constFalse } from 'effect/Function';
import type { $Fetch, H3Event$Fetch } from 'nitropack/types';
import { computed, onMounted, ref, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue';

import { useNuxtApp, useRequestEvent, useRequestFetch } from '#imports';
import type { PackageDeclarationsResponse, PackageMeasurementsResponse } from '#shared/comparison/comparison.defs';
import { isExactRelease } from '#shared/comparison/package/publicationTimes.defs';
import { rateLimitMessage } from '#shared/request/rateLimit.defs';
import type { TraceContext } from '#shared/telemetry/traceContext.defs';
import { prefetchComparisonForSsr, prefetchPageDeclarations } from '~/composables/comparisonPagePrefetch';
import { comparisonTierTelemetry } from '~/composables/comparisonPageTelemetry';
import type { ComparisonTierTelemetry } from '~/composables/comparisonPageTelemetry';
import { packageComparisonQueryOptions } from '~/composables/packageComparisonQueryOptions';
import { packageMeasurementsQueryOptions } from '~/composables/packageMeasurementsQueryOptions';
import { packagePublicationTimesQueryOptions } from '~/composables/packagePublicationTimesQueryOptions';
import { useComparisonBriefing } from '~/composables/useComparisonBriefing';
import { useComparisonIdentity } from '~/composables/useComparisonIdentity';
import { useComparisonRoute } from '~/composables/useComparisonRoute';
import { resolvedBriefingVersions } from '~/pages/[packageName]/comparisonView';

type NuxtRequestFetch = H3Event$Fetch | $Fetch;

const declaredFrom = Option.flatMapNullishOr(
  (declarations: { readonly from: { readonly version: string } }) => declarations.from.version,
);

const declaredTo = Option.flatMapNullishOr(
  (declarations: { readonly to: { readonly version: string } }) => declarations.to.version,
);

const displayVersion = (
  declarations: ComputedRef<PackageDeclarationsResponse | undefined>,
  select: (value: Option.Option<PackageDeclarationsResponse>) => Option.Option<string>,
  fallback: ComputedRef<string>,
): ComputedRef<string> => {
  const versionOrFallback = Option.getOrElse(() => fallback.value);

  return computed(() => versionOrFallback(select(Option.fromNullishOr(declarations.value))));
};

const pendingWithoutData = (readPending: () => boolean) =>
  flow(Option.fromUndefinedOr, Option.match({ onNone: readPending, onSome: constFalse }));

const unavailableWithoutData = (readData: () => PackageMeasurementsResponse | undefined) =>
  Boolean.match({ onFalse: constFalse, onTrue: () => Predicate.isUndefined(readData()) });

const useComparisonMeasurementsQuery = (
  requestFetch: NuxtRequestFetch,
  packageName: MaybeRefOrGetter<string>,
  fromVersion: MaybeRefOrGetter<string>,
  toVersion: MaybeRefOrGetter<string>,
  tierTelemetry?: ComparisonTierTelemetry,
) => {
  const queryClient = useQueryClient();

  const serverPrefetched = ref(false);

  const options = packageMeasurementsQueryOptions(requestFetch, packageName, fromVersion, toVersion, tierTelemetry);

  const query = useQuery(options);

  const readQueryMeasurements = () => query.data.value;

  // Captured readers stay with this observer; Option/Boolean branches retain lazy reactive dependencies.
  const readMeasurements = Boolean.match({
    onFalse: readQueryMeasurements,
    onTrue: () =>
      Option.getOrElse(
        Option.fromNullishOr(queryClient.getQueryData<PackageMeasurementsResponse>(toValue(options.queryKey))),
        readQueryMeasurements,
      ),
  });

  // SSR observers keep their initial snapshot after the request cache is populated.
  const measurements = computed(() => readMeasurements(import.meta.server && serverPrefetched.value));

  const pendingIfAbsent = pendingWithoutData(() => query.isPending.value);

  const unavailableIfError = unavailableWithoutData(() => measurements.value);

  const isPending = computed(() => pendingIfAbsent(measurements.value));

  const isUnavailable = computed(() => unavailableIfError(query.isError.value));

  const markServerPrefetched = () => {
    serverPrefetched.value = import.meta.server;
  };

  return {
    markServerPrefetched,
    state: {
      measurements,
      isMeasurementsPending: isPending,
      isMeasurementsUnavailable: isUnavailable,
      measurementsRateLimitMessage: computed(() => rateLimitMessage(query.error.value)),
      retryMeasurements: () => query.refetch(),
    },
  };
};

const useComparisonDeclarationsQuery = (
  requestFetch: NuxtRequestFetch,
  packageName: MaybeRefOrGetter<string>,
  fromVersion: MaybeRefOrGetter<string>,
  toVersion: MaybeRefOrGetter<string>,
  tierTelemetry: ComparisonTierTelemetry | undefined,
) => {
  const declarationsOptions = packageComparisonQueryOptions(
    requestFetch,
    packageName,
    fromVersion,
    toVersion,
    tierTelemetry,
  );

  const declarationsQuery = useQuery(declarationsOptions);

  const declarations = computed(() => declarationsQuery.data.value);

  const pendingIfAbsent = pendingWithoutData(() => declarationsQuery.isPending.value);

  const isDeclarationsPending = computed(() => pendingIfAbsent(declarations.value));

  const resolved = computed(() => resolvedBriefingVersions(declarations.value));

  return {
    declarationsOptions,
    declarations,
    resolvedFrom: computed(() => resolved.value.from),
    resolvedTo: computed(() => resolved.value.to),
    declarationState: {
      declarations,
      isDeclarationsPending,
      isDeclarationsError: computed(() => declarationsQuery.isError.value),
      declarationsRateLimitMessage: computed(() => rateLimitMessage(declarationsQuery.error.value)),
      retryDeclarations: () => declarationsQuery.refetch(),
    },
  };
};

const publicationStateFor = Match.type<{
  ready: boolean;
  declarationsPending: boolean;
  exact: boolean;
  fetching: boolean;
  hasData: boolean;
}>().pipe(
  Match.when({ ready: false }, () => 'idle' as const),
  Match.when({ declarationsPending: true }, () => 'loading' as const),
  Match.when({ exact: false }, () => 'unavailable' as const),
  Match.when({ hasData: true }, () => 'ready' as const),
  Match.when({ fetching: true }, () => 'loading' as const),
  Match.orElse(() => 'unavailable' as const),
);

interface PublicationDeclarations {
  readonly resolvedFrom: ComputedRef<string>;
  readonly resolvedTo: ComputedRef<string>;
  readonly declarationState: {
    readonly isDeclarationsPending: ComputedRef<boolean>;
  };
}

const useComparisonPublicationQuery = (
  requestFetch: NuxtRequestFetch,
  packageName: MaybeRefOrGetter<string>,
  declarations: PublicationDeclarations,
) => {
  // Vue lifecycle and observer registration stay synchronous, before the page's first await.
  const ready = ref(false);

  onMounted(() => {
    ready.value = true;
  });

  const query = useQuery(
    packagePublicationTimesQueryOptions(
      requestFetch,
      packageName,
      declarations.resolvedFrom,
      declarations.resolvedTo,
      ready,
    ),
  );

  const state = computed(() =>
    publicationStateFor({
      ready: ready.value,
      declarationsPending: declarations.declarationState.isDeclarationsPending.value,
      exact: Boolean.and(
        isExactRelease(declarations.resolvedFrom.value),
        isExactRelease(declarations.resolvedTo.value),
      ),
      fetching: query.isFetching.value,
      hasData: Predicate.isNotUndefined(query.data.value),
    }),
  );

  return {
    publicationTimes: query.data,
    publicationState: state,
  };
};

/** Create every reactive query synchronously before the page composable awaits server work. */
const useComparisonPageQueries = (
  requestFetch: NuxtRequestFetch,
  packageName: MaybeRefOrGetter<string>,
  fromVersion: MaybeRefOrGetter<string>,
  toVersion: MaybeRefOrGetter<string>,
  pageTraceContext?: TraceContext,
) => {
  const runtime = import.meta.client ? useNuxtApp().$telemetry : undefined;

  const tierTelemetry = comparisonTierTelemetry(runtime, pageTraceContext);

  const declarations = useComparisonDeclarationsQuery(requestFetch, packageName, fromVersion, toVersion, tierTelemetry);

  const publication = useComparisonPublicationQuery(requestFetch, packageName, declarations);

  const measurements = useComparisonMeasurementsQuery(
    requestFetch,
    packageName,
    declarations.resolvedFrom,
    declarations.resolvedTo,
    tierTelemetry,
  );

  const { markServerBriefingSeeded, ...briefing } = useComparisonBriefing(
    packageName,
    declarations.resolvedFrom,
    declarations.resolvedTo,
    pageTraceContext,
  );

  return {
    ...declarations,
    measurements: measurements.state,
    markServerMeasurementsPrefetched: measurements.markServerPrefetched,
    briefing,
    publication,
    markServerBriefingSeeded,
  };
};

export const useComparisonPage = async (pageTraceContext?: TraceContext) => {
  const { packageName, fromVersion, toVersion } = useComparisonRoute();

  const requestFetch = useRequestFetch();

  const requestEvent = import.meta.server ? useRequestEvent() : undefined;

  const queryClient = useQueryClient();

  const queries = useComparisonPageQueries(requestFetch, packageName, fromVersion, toVersion, pageTraceContext);

  // Vue/Nuxt hooks require the synchronous setup scope, before any native await or Effect scheduling.
  const convergeIdentity = useComparisonIdentity(queries.declarations, queries.declarationsOptions);

  if (import.meta.server) {
    await prefetchPageDeclarations(
      queryClient,
      queries.declarationsOptions,
      requestEvent,
      () => queries.declarations.value,
      convergeIdentity,
    );
  }

  await prefetchComparisonForSsr({
    requestEvent,
    requestFetch,
    queryClient,
    packageName: packageName.value,
    from: queries.resolvedFrom.value,
    to: queries.resolvedTo.value,
  });

  queries.markServerMeasurementsPrefetched();

  if (import.meta.server) {
    queries.markServerBriefingSeeded();
  }

  return {
    packageName,
    displayFromVersion: displayVersion(queries.declarations, declaredFrom, fromVersion),
    displayToVersion: displayVersion(queries.declarations, declaredTo, toVersion),
    ...queries.declarationState,
    ...queries.measurements,
    ...queries.publication,
    ...queries.briefing,
  };
};
