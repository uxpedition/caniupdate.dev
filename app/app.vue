<script setup lang="ts">
import { Number, String } from 'effect';
import { watch } from 'vue';

import { NuxtLayout, NuxtPage, NuxtRouteAnnouncer } from '#components';
import { computed, useHead, useRoute, useSeoMeta, useState } from '#imports';
import { isComparisonPage } from '~/composables/comparisonRouteShell';
import { useCanonicalUrl } from '~/composables/useCanonicalUrl';
import { canonicalLinks } from '~/utils/sitePresentation';

// Every rendered route names one canonical address under the configured origin; a page may still refine its title.
const canonicalUrl = useCanonicalUrl();

useHead({
  // Vue computed tracks the canonical ref synchronously; Unhead consumes the resulting fresh link array.
  link: computed(() => canonicalLinks(canonicalUrl.value)),
});

useSeoMeta({ ogUrl: canonicalUrl });

const route = useRoute();

const homepageHeroEntry = useState('homepage-hero-entry', () => 0);

const comparisonEntry = useState('comparison-entry', () => 0);

// Vue owns path-only tracking and watcher scheduling; update each ref before reading the next route field.
watch(
  () => route.path,
  (path, previousPath) => {
    if (String.Equivalence(path, '/') && !String.Equivalence(previousPath, '/')) {
      homepageHeroEntry.value = Number.increment(homepageHeroEntry.value);
    }

    if (isComparisonPage(route.name) && !String.Equivalence(path, previousPath)) {
      comparisonEntry.value = Number.increment(comparisonEntry.value);
    }
  },
);
</script>

<template>
  <NuxtRouteAnnouncer />
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
</template>
