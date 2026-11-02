import { useQueryClient } from '@tanstack/vue-query';
import { Option } from 'effect';
import { toValue, watch, type ComputedRef } from 'vue';

import { navigateTo, useNuxtApp, useRequestURL, useRoute } from '#imports';
import type { PackageDeclarationsResponse } from '#shared/comparison/comparison.defs';
import { comparisonRedirect } from '#shared/site/comparisonRouteIdentity';
import type { PackageComparisonQueryOptions } from '~/composables/packageComparisonQueryOptions';
import { useComparisonRoute } from '~/composables/useComparisonRoute';

/** Converge only successful data for the active query; late results must not rename a different comparison. */
export const useComparisonIdentity = (
  declarations: ComputedRef<PackageDeclarationsResponse | undefined>,
  options: PackageComparisonQueryOptions,
) => {
  const queryClient = useQueryClient();

  const nuxtApp = useNuxtApp();

  const route = useRoute();

  const { packageName, fromVersion, toVersion } = useComparisonRoute();

  // Nuxt decodes some path characters. Compare the actual request/address-bar bytes to avoid scoped redirect loops.
  const requestPath = import.meta.server ? useRequestURL().pathname : undefined;

  const redirectForActiveData = Option.flatMapNullishOr((data: PackageDeclarationsResponse) =>
    comparisonRedirect(
      requestPath ?? window.location.pathname,
      packageName.value,
      fromVersion.value,
      toVersion.value,
      data.from.version,
      data.to.version,
    ),
  );

  const converge = async () => {
    const redirect = redirectForActiveData(
      Option.fromUndefinedOr(queryClient.getQueryData<PackageDeclarationsResponse>(toValue(options.queryKey))),
    );

    if (Option.isNone(redirect)) return;

    // Native context + await preserve Nuxt's receiver, synchronous navigation start and original rejection.
    await nuxtApp.runWithContext(() =>
      navigateTo(
        { path: redirect.value.path, query: route.query, hash: route.hash, force: true },
        { redirectCode: redirect.value.redirectCode, replace: true },
      ),
    );
  };

  // A cached comparison can keep the same data object across a formatting-only navigation.
  if (import.meta.client) watch([() => route.fullPath, declarations], converge, { immediate: true });

  return converge;
};
