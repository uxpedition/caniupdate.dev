import { Array, Match, Option, Schema, String } from 'effect';
import { computed } from 'vue';
import type { RouteParamsGeneric } from 'vue-router';

import { useRoute } from '#imports';

type ComparisonRouteSource = { readonly params: RouteParamsGeneric };

const isString = Schema.is(Schema.String);

const emptyString = () => '';

const splitPair = String.split('...');

const versionOrEmpty = Option.getOrElse(emptyString);

// Refine the live owner so a successful branch keeps the router's conditional second getter read.
const hasPackageName = (
  route: ComparisonRouteSource,
): route is ComparisonRouteSource & { readonly params: { readonly packageName: string } } =>
  isString(route.params.packageName);

const hasVersionPair = (
  route: ComparisonRouteSource,
): route is ComparisonRouteSource & { readonly params: { readonly versionPair: string } } =>
  isString(route.params.versionPair);

const readPackageName = Match.type<ComparisonRouteSource>().pipe(
  Match.when(hasPackageName, (route) => route.params.packageName),
  Match.orElse(emptyString),
);

const readVersionPair = Match.type<ComparisonRouteSource>().pipe(
  Match.when(hasVersionPair, (route) => route.params.versionPair),
  Match.orElse(emptyString),
);

// The route names the comparison: a shell that only reads these params can paint without waiting for any fetch.
export const useComparisonRoute = () => {
  const route = useRoute();

  const packageName = computed(() => readPackageName(route));

  const versions = computed(() => {
    const parts = splitPair(readVersionPair(route));

    return { from: Array.headNonEmpty(parts), to: versionOrEmpty(Array.get(parts, 1)) };
  });

  const fromVersion = computed(() => versions.value.from);
  const toVersion = computed(() => versions.value.to);

  return { packageName, fromVersion, toVersion };
};
