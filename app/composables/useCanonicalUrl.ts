import { computed, useRoute, useRuntimeConfig } from '#imports';
import { canonicalUrl } from '~/utils/sitePresentation';

/**
 * The absolute address of the current route under the configured public origin, or `undefined` when this session has
 * no configured origin — a local run without `NUXT_PUBLIC_SITE_URL` emits no canonical link rather than a guessed one.
 * Known tracking parameters are omitted; unknown query parameters retain their identity. The origin comes from
 * configuration, never from the request's `Host` or forwarded headers.
 */
export const useCanonicalUrl = () => {
  const route = useRoute();
  const siteUrl = useRuntimeConfig().public.siteUrl;

  // Vue computed must synchronously read the reactive route to track navigation dependencies.
  return computed(() => canonicalUrl(siteUrl, route));
};
