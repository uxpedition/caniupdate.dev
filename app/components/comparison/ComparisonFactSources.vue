<script setup lang="ts">
import { Boolean as Bool } from 'effect';
import { computed, ref } from 'vue';

import type { PackageDeclarationsResponse, PackageMeasurementsResponse } from '#shared/comparison/comparison.defs';
import { comparisonFactSources } from '~/components/comparison/comparisonEvidencePresentation';
import ComparisonEvidenceSection from '~/components/comparison/ComparisonEvidenceSection.vue';

const props = defineProps<{
  declarations: PackageDeclarationsResponse;
  measurements: PackageMeasurementsResponse | undefined;
}>();

const versions = computed(() => comparisonFactSources(props.declarations, props.measurements));

const open = ref(false);
</script>

<template>
  <ComparisonEvidenceSection
    id="comparison-fact-sources"
    title="Sources & collection times"
    description="Open the source records and see when the data was collected, where dates are available."
    :open="open"
    @toggle="open = Bool.not(open)"
  >
    <ul
      class="max-w-2xl space-y-4 text-[13px] leading-[1.8] text-muted-foreground [&_a]:text-primary [&_a:focus-visible]:outline-2 [&_a:focus-visible]:outline-offset-4 [&_a:focus-visible]:outline-ring"
    >
      <li v-for="item in versions" :key="item.side" class="wrap-anywhere">
        <span class="font-medium text-foreground"
          >{{ item.label }} version <span class="font-mono">{{ item.version }}</span
          >:
        </span>
        <a :href="item.versionUrl" target="_blank" rel="noreferrer" class="underline underline-offset-4"
          >Package version on npmx.dev</a
        >.
        <template v-if="item.bundle?.status === 'available'">
          <a :href="item.bundle.url" target="_blank" rel="noreferrer" class="underline underline-offset-4"
            >Bundlephobia estimate</a
          >, collected <time :datetime="item.bundle.retrievedAt">{{ item.bundle.retrievedAt }}</time
          >.
        </template>
        <template v-for="advisory in item.advisories" :key="advisory.id">
          <a :href="advisory.url" target="_blank" rel="noreferrer" class="underline underline-offset-4">{{
            advisory.id
          }}</a>
          (OSV match).
        </template>
      </li>
    </ul>
    <p class="mt-4 max-w-2xl text-[13px] leading-[1.8] text-muted-foreground">
      Advisory counts are matches reported by
      <a href="https://osv.dev/" target="_blank" rel="noreferrer" class="underline underline-offset-4">OSV</a>, not a
      security audit. Collection times are shown only where supplied; advisory modification dates are not collection
      times. Maintainer statements and AI interpretations appear separately in AI notes and their evidence.
    </p>
  </ComparisonEvidenceSection>
</template>
