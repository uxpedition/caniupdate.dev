<script setup lang="ts">
import { ArrowDown } from '@lucide/vue';
import { Number as Num, Option, Predicate } from 'effect';
import { computed } from 'vue';

import type { PackageDeclarationsResponse, PackageMeasurementsResponse } from '#shared/comparison/comparison.defs';
import UiLoadingMessage from '~/components/ui/UiLoadingMessage.vue';
import { comparisonOverviewHeading } from '~/pages/[packageName]/comparisonPageCopy';
import { sizeChange } from '~/pages/[packageName]/comparisonSummary';

import {
  dependencyChangeCount,
  detailOverview,
  securityOverview,
  type SummaryRow,
} from './comparisonDetailPresentation';
import { reviewedComparisonHighlight } from './comparisonEvidencePresentation';
import { nodeRequirementNotice } from './nodeRequirementNotice';

const props = defineProps<{
  declarations: PackageDeclarationsResponse;
  rows: readonly SummaryRow[];
  measurements: PackageMeasurementsResponse | undefined;
  measurementsPending: boolean;
  measurementsUnavailable: boolean;
}>();

const heading = computed(() => {
  const { packageName, from, to } = props.declarations;

  return comparisonOverviewHeading(packageName, from.version, to.version);
});

const nodeNotice = computed(() => {
  const { packageName, from, to, comparison } = props.declarations;

  return nodeRequirementNotice(packageName, from.version, to.version, comparison.node);
});

const reviewedChange = computed(() => reviewedComparisonHighlight(props.declarations));

const overview = computed(() => detailOverview(props.rows));

const dependencyCount = computed(() => dependencyChangeCount(props.declarations));

const security = computed(() =>
  securityOverview({
    measurements: () => props.measurements,
    unavailable: () => props.measurementsUnavailable,
  }),
);

const positive = (count: number | null | undefined) => Option.exists(Option.fromNullishOr(count), Num.isGreaterThan(0));
</script>

<template>
  <section data-comparison-ready aria-labelledby="overview-heading" class="mt-8">
    <h2 id="overview-heading" class="mb-4 text-xl font-medium tracking-tight wrap-anywhere">{{ heading }}</h2>
    <div v-if="reviewedChange" id="reviewed-change" class="mb-5 max-w-2xl leading-relaxed wrap-anywhere">
      <p class="text-base">{{ reviewedChange.rationale }}</p>
      <p class="mt-1 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
        <span>npm manifests:</span>
        <a
          v-for="source in reviewedChange.sources"
          :key="source.version"
          :href="source.url"
          class="text-primary underline underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span class="sr-only">npm manifest for </span>{{ source.version }}
        </a>
      </p>
    </div>
    <div v-if="nodeNotice" class="mb-5 leading-relaxed wrap-anywhere">
      <h3 id="node-requirement-heading" class="inline text-base font-medium">{{ nodeNotice.heading }}</h3>
      <a
        href="#comparison-node"
        class="ms-3 inline-flex min-h-6 items-center gap-1 text-sm whitespace-nowrap text-primary underline underline-offset-4"
      >
        <ArrowDown aria-hidden="true" class="size-3.5" />
        Node ranges
      </a>
      <p class="mt-1 text-sm text-muted-foreground">{{ nodeNotice.detail }}</p>
    </div>
    <div class="grid gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-3">
      <div class="min-w-0 bg-card p-4 sm:p-5">
        <span class="text-xs text-muted-foreground">Dependencies</span>
        <strong class="mt-2 block text-lg font-medium tracking-tight sm:text-xl">
          {{
            Num.Equivalence(dependencyCount, 0) ? 'No declaration changes' : `${dependencyCount} declaration changes`
          }}
        </strong>
        <span class="mt-2 block text-xs leading-relaxed text-muted-foreground wrap-anywhere">
          From: {{ overview.dependencies?.from }} · To: {{ overview.dependencies?.to }}
        </span>
      </div>
      <div class="min-w-0 bg-card p-4 sm:p-5">
        <span class="text-xs text-muted-foreground">Gzip estimate · Bundlephobia</span>
        <strong
          class="mt-2 block text-lg font-medium tracking-tight sm:text-xl"
          :class="{
            'text-change':
              measurements &&
              Predicate.isNotNull(measurements.comparison.sizes.bundle.gzip.delta) &&
              !Num.Equivalence(measurements.comparison.sizes.bundle.gzip.delta, 0),
          }"
        >
          <UiLoadingMessage
            v-if="measurementsPending && !measurementsUnavailable && !measurements"
            as="span"
            label="Measuring…"
          />
          <template v-else>{{
            measurements ? sizeChange(measurements.comparison.sizes.bundle.gzip) : 'Unavailable'
          }}</template>
        </strong>
        <span class="mt-2 block text-xs leading-relaxed text-muted-foreground wrap-anywhere">
          From: {{ overview.gzip?.from
          }}<template v-if="overview.gzip?.fromNote"> ({{ overview.gzip.fromNote }})</template> · To:
          {{ overview.gzip?.to }}<template v-if="overview.gzip?.toNote"> ({{ overview.gzip.toNote }})</template>
        </span>
      </div>
      <div class="min-w-0 bg-card p-4 sm:p-5">
        <span class="text-xs text-muted-foreground">Security</span>
        <strong
          class="mt-2 block text-lg font-medium tracking-tight sm:text-xl"
          :class="{ 'text-warning': positive(measurements?.to.vulnerabilities.count) }"
        >
          <UiLoadingMessage
            v-if="measurementsPending && !measurementsUnavailable && !measurements"
            as="span"
            label="Checking…"
          />
          <template v-else>{{ security.value }}</template>
        </strong>
        <span
          v-if="
            !measurements ||
            measurements.to.vulnerabilities.status !== 'available' ||
            measurements.to.vulnerabilities.count === null
          "
          class="mt-2 block text-xs leading-5 text-muted-foreground"
          >{{ security.detail || 'OSV advisory matches · package versions only' }}</span
        >
        <span
          v-if="
            measurements &&
            measurements.to.vulnerabilities.status !== 'available' &&
            measurements.to.vulnerabilities.count !== null
          "
          class="mt-2 block text-xs leading-relaxed text-muted-foreground"
        >
          To: {{ overview.advisories?.to }}
        </span>
        <span class="mt-2 block text-xs leading-relaxed text-muted-foreground wrap-anywhere">
          From:
          <span :class="{ 'text-warning': positive(measurements?.from.vulnerabilities.count) }">{{
            overview.advisories?.from
          }}</span>
        </span>
      </div>
    </div>
    <p v-if="!measurements" class="mt-5 text-xs leading-[1.7] text-muted-foreground">
      Bundle estimates and advisory coverage are {{ measurementsUnavailable ? 'unavailable' : 'not yet available' }}.
      Package declarations alone do not establish that nothing else changed or that an update is safe.
    </p>
  </section>
</template>
