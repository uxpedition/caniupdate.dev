<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { definePageMeta, useNuxtApp, useRoute, useSeoMeta } from '#imports';
import type { TraceContext } from '#shared/telemetry/traceContext.defs';
import ComparisonDetails from '~/components/comparison/ComparisonDetails.vue';
import ComparisonIdentity from '~/components/comparison/ComparisonIdentity.vue';
import UiLoadingMessage from '~/components/ui/UiLoadingMessage.vue';
import { openComparisonPage } from '~/composables/comparisonPageTelemetry';
import { isComparisonPage, validateComparisonRouteParams } from '~/composables/comparisonRouteShell';
import { useComparisonRoute } from '~/composables/useComparisonRoute';

import { comparisonDescription, comparisonPageTitle } from './comparisonPageCopy';

definePageMeta({
  layout: 'site',
  validate: (route) => validateComparisonRouteParams(route.params),
});

const route = useRoute();

const telemetry = useNuxtApp().$telemetry;

const pageTraceContext = ref<TraceContext>();

// Route identity supplies metadata synchronously; the async comparison body resolves before buffered HTML is sent.
const { packageName, fromVersion, toVersion } = useComparisonRoute();

useSeoMeta({
  title: computed(() => comparisonPageTitle(packageName.value, fromVersion.value, toVersion.value)),
  description: computed(() => comparisonDescription(packageName.value, fromVersion.value, toVersion.value)),
});

// Vue owns client-only registration, path observation and the synchronous callback/error phase.
if (import.meta.client) {
  watch(
    () => route.path,
    () => {
      if (isComparisonPage(route.name)) {
        pageTraceContext.value = openComparisonPage(telemetry);
      }
    },
    { immediate: true },
  );
}
</script>

<template>
  <Transition appear name="comparison-content">
    <div
      :key="route.path"
      class="comparison-shell mx-auto max-w-[1280px] px-10 pt-8 pb-10 max-[700px]:px-5 max-[700px]:py-[30px]"
    >
      <Suspense>
        <ComparisonDetails :page-trace-context="pageTraceContext" />
        <template #fallback>
          <ComparisonIdentity :package-name="packageName" :from-version="fromVersion" :to-version="toVersion" />
        </template>
      </Suspense>

      <!-- The loader stays until streamed or client-fetched comparison content is present. -->
      <UiLoadingMessage
        data-comparison-loading
        as="p"
        label="Reading package declarations…"
        class="mt-11 py-[30px] leading-[1.8] max-[700px]:mt-8"
      />
    </div>
  </Transition>
</template>
