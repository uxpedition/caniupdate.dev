import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { Boolean, flow, Match, Option, Predicate } from 'effect';
import { constFalse } from 'effect/Function';
import { computed, ref, toValue, watch } from 'vue';
import type { ComputedRef, MaybeRefOrGetter } from 'vue';

import { useNuxtApp, useRequestFetch } from '#imports';
import type { AvailablePackageBriefing, PackageBriefing } from '#shared/comparison/briefing/briefing.defs';
import type { TraceContext } from '#shared/telemetry/traceContext.defs';
import type { BriefingStatus } from '~/composables/briefingSubscription';
import {
  type PackageBriefingQueryKey,
  packageBriefingQueryOptions,
  type PackageBriefingResponse,
} from '~/composables/packageBriefingQueryOptions';

const responseBriefing = flow(
  Option.fromNullishOr<PackageBriefingResponse | undefined>,
  Option.map((response) => response.briefing),
  Option.getOrUndefined,
);

const hasAvailableBriefing = (
  briefing: ComputedRef<PackageBriefing | undefined>,
): briefing is ComputedRef<AvailablePackageBriefing> => briefing.value?.status === 'available';

const selectBriefingSources = Match.type<ComputedRef<PackageBriefing | undefined>>().pipe(
  // Refine the live ref, then preserve its second read and the available briefing's original array.
  Match.when(hasAvailableBriefing, (briefing) => briefing.value.sources),
  Match.orElse(() => []),
);

const useBriefingSources = (briefing: ComputedRef<PackageBriefing | undefined>) =>
  computed(() => selectBriefingSources(briefing));

/** Vue Query's SSR observer is not subscribed to later request-cache writes. */
const useServerSeededBriefing = (
  queryKey: () => PackageBriefingQueryKey,
  queryData: () => PackageBriefingResponse | undefined,
) => {
  const queryClient = useQueryClient();
  const serverBriefingSeeded = ref(false);

  const readBriefing = Boolean.match({
    onTrue: () => queryClient.getQueryData<PackageBriefingResponse>(queryKey()),
    onFalse: queryData,
  });

  // Computed owns dependency tracking; client reads must not touch the SSR marker or cache.
  const briefing = computed(() => responseBriefing(readBriefing(import.meta.server && serverBriefingSeeded.value)));

  return {
    briefing,
    markServerBriefingSeeded: () => {
      serverBriefingSeeded.value = Predicate.isNotUndefined(queryClient.getQueryData(queryKey()));
    },
  };
};

export const useComparisonBriefing = (
  packageName: MaybeRefOrGetter<string>,
  resolvedFrom: MaybeRefOrGetter<string>,
  resolvedTo: MaybeRefOrGetter<string>,
  pageContext?: TraceContext,
) => {
  const requestFetch = useRequestFetch();
  const telemetryRuntime = import.meta.client ? useNuxtApp().$telemetry : undefined;
  // The generation state the submitted job reports, published by the briefing query as it submits and follows its
  // socket. A comparison change is a different job, so the previous pair's state must not describe the new one.
  const briefingStatus = ref<BriefingStatus | undefined>(undefined);
  // The query invokes onStatus synchronously; its callback must publish directly to Vue's ref.

  const briefingOptions = packageBriefingQueryOptions(
    requestFetch,
    packageName,
    resolvedFrom,
    resolvedTo,
    (state) => (briefingStatus.value = state),
    pageContext,
    telemetryRuntime,
  );

  const briefingQuery = useQuery(briefingOptions);

  // Vue's native watch queue must reset status after a key change, not inside an Effect scheduler.
  watch(briefingOptions.queryKey, () => {
    briefingStatus.value = undefined;
  });

  const { briefing, markServerBriefingSeeded } = useServerSeededBriefing(
    () => toValue(briefingOptions.queryKey),
    () => briefingQuery.data.value,
  );

  const pendingIfAbsent = flow(
    Option.fromUndefinedOr,
    Option.match({ onNone: () => briefingQuery.isPending.value, onSome: constFalse }),
  );

  return {
    markServerBriefingSeeded,
    briefing,
    isBriefingPending: computed(() => pendingIfAbsent(briefing.value)),
    briefingStatus,
    briefingError: computed(() => briefingQuery.error.value),
    retryBriefing: () => briefingQuery.refetch(),
    sources: useBriefingSources(briefing),
  };
};
