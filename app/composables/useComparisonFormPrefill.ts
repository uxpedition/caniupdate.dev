import { useQueryClient, type QueryClient } from '@tanstack/vue-query';
import { Array, Boolean, Equivalence, Match, Option, String, Tuple } from 'effect';
import { onMounted, ref, watch, type Ref } from 'vue';
import type { RouteLocationNormalizedLoaded } from 'vue-router';

import { useRouter, useState } from '#imports';
import type { PackageDeclarationsResponse } from '#shared/comparison/comparison.defs';
import { isExactSemver } from '#shared/comparison/package/compareSemver';

import {
  TAG_OPTION_PREFIX,
  VERSION_OPTION_PREFIX,
  type ComparisonFormDraft,
  type ComparisonRouteIdentity,
} from './comparisonFormState';
import { isComparisonRouteParams } from './comparisonRouteParams';
import { PACKAGE_COMPARISON_QUERY_KEY_PREFIX } from './packageComparisonQueryOptions';

interface PrefillHistory {
  path: string;
  requested: ComparisonRouteIdentity | null;
  edited: boolean;
}

interface PrefillContext {
  readonly draft: Ref<ComparisonFormDraft>;
  readonly history: Ref<PrefillHistory>;
  readonly client: QueryClient;
  readonly ready: Ref<boolean>;
}

const identityEquivalence = Equivalence.Struct({
  packageName: String.Equivalence,
  fromVersion: String.Equivalence,
  toVersion: String.Equivalence,
});

const selectionFor = Match.type<string>().pipe(
  Match.when(isExactSemver, (version) => String.concat(VERSION_OPTION_PREFIX, version)),
  Match.orElse((selector) => String.concat(TAG_OPTION_PREFIX, selector)),
);

const routeIdentity = (route: RouteLocationNormalizedLoaded) => {
  if (!isComparisonRouteParams(route.params)) return Option.none<ComparisonRouteIdentity>();

  const { packageName, versionPair } = route.params;
  const parts = String.split(versionPair, '...');

  return Option.gen(function* () {
    const from = yield* Array.get(parts, 0);
    const to = yield* Array.get(parts, 1);

    return { packageName: String.trim(packageName), fromVersion: String.trim(from), toVersion: String.trim(to) };
  });
};

const resolvedIdentity = (client: QueryClient, identity: ComparisonRouteIdentity) => {
  const key = Tuple.make(
    ...PACKAGE_COMPARISON_QUERY_KEY_PREFIX,
    identity.packageName,
    identity.fromVersion,
    identity.toVersion,
  );

  // Read the existing declaration cache; no observer, request, or mirrored remote state.
  return Option.fromUndefinedOr(client.getQueryData<PackageDeclarationsResponse>(key)).pipe(
    Option.map((data) => ({
      packageName: identity.packageName,
      fromVersion: data.from.version,
      toVersion: data.to.version,
    })),
    Option.getOrElse(() => identity),
  );
};

const applyIdentity = (context: PrefillContext, identity: ComparisonRouteIdentity) => {
  // Vue owns these synchronous proxy writes. Only explicit user callbacks invalidate selections.
  context.draft.value.searchTerm = identity.packageName;
  context.draft.value.selectedPackage = identity.packageName;
  context.draft.value.fromVersionSelection = selectionFor(identity.fromVersion);
  context.draft.value.toVersionSelection = selectionFor(identity.toVersion);
  context.history.value.edited = false;
};

const synchronizePrefill = (context: PrefillContext, route: RouteLocationNormalizedLoaded) => {
  if (Boolean.or(Boolean.not(context.ready.value), String.Equivalence(context.history.value.path, route.path))) return;

  const requested = routeIdentity(route);
  const incoming = Option.map(requested, (identity) => resolvedIdentity(context.client, identity));

  const preserve = Boolean.and(
    context.history.value.edited,
    Option.exists(incoming, (next) =>
      Option.exists(Option.fromNullOr(context.history.value.requested), (previous) =>
        identityEquivalence(resolvedIdentity(context.client, previous), next),
      ),
    ),
  );

  // Remember non-comparison navigation too, so Back to the same pair seeds it again.
  context.history.value.path = route.path;
  context.history.value.requested = Option.getOrNull(requested);

  if (preserve) return;

  Option.match(incoming, { onNone: () => undefined, onSome: (identity) => applyIdentity(context, identity) });
};

export const useComparisonFormPrefill = (draft: Ref<ComparisonFormDraft>) => {
  const router = useRouter();

  const context: PrefillContext = {
    draft,
    client: useQueryClient(),
    history: useState<PrefillHistory>('comparison-form:prefill', () => ({ path: '', requested: null, edited: false })),
    ready: ref(false),
  };

  const synchronize = () => synchronizePrefill(context, router.currentRoute.value);

  // Synchronous Vue hooks preserve event order. Mount-only seeding keeps SSR/hydration
  // identical and does not enable selection metadata or search during server rendering.
  watch(() => router.currentRoute.value.path, synchronize, { flush: 'sync' });
  onMounted(() => {
    context.ready.value = true;
    synchronize();
  });

  return () => {
    context.history.value.edited = true;
  };
};
