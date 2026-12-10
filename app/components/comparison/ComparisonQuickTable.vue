<script setup lang="ts">
import { LoaderCircle } from '@lucide/vue';
import { HashSet, String as Str } from 'effect';

import type { PackageDeclarationsResponse, PackageMeasurementsResponse } from '#shared/comparison/comparison.defs';
import type { PackagePublicationTimesResponse } from '#shared/comparison/package/publicationTimes.defs';
import RowHelp from '~/components/comparison/RowHelp.vue';
import UiLoadingMessage from '~/components/ui/UiLoadingMessage.vue';
import { MEASURING_VALUE } from '~/pages/[packageName]/comparisonView';

import { publicationDateLabel, type SummaryRow } from './comparisonDetailPresentation';
import { hasAdvisoryMatches } from './comparisonEvidencePresentation';

defineProps<{
  declarations: PackageDeclarationsResponse;
  rows: readonly SummaryRow[];
  measurements: PackageMeasurementsResponse | undefined;
  measurementsPending: boolean;
  measurementsUnavailable: boolean;
  fromVersion: string;
  toVersion: string;
  publicationTimes: PackagePublicationTimesResponse | undefined;
  publicationState: 'idle' | 'loading' | 'ready' | 'unavailable';
  changedCount: number;
  measurementsRateLimitMessage: string | undefined;
}>();

const emit = defineEmits<{ retryMeasurements: [] }>();

const publicationSides = ['from', 'to'] as const;

const detailedAnchors = HashSet.make(
  'comparison-dependencies',
  'comparison-peers',
  'comparison-exports',
  'comparison-module-format',
  'comparison-types',
  'comparison-install-scripts',
  'comparison-advisories',
);
</script>

<template>
  <section class="mt-12 sm:mt-14" aria-labelledby="comparison-heading">
    <div class="mb-6 flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="comparison-heading" class="text-xl font-medium tracking-tight">Quick comparison</h2>
      <UiLoadingMessage
        v-if="measurementsPending && !measurementsUnavailable"
        as="p"
        class="text-xs"
        label="Measuring remaining categories…"
      />
      <p v-else class="text-xs text-muted-foreground">
        {{
          measurementsUnavailable
            ? 'Measurement categories unavailable'
            : `${changedCount} comparison categories changed (excluding deprecation)`
        }}
      </p>
    </div>
    <p v-if="measurementsRateLimitMessage" class="py-4 text-xs text-muted-foreground" role="status">
      {{ measurementsRateLimitMessage }}
      <button type="button" class="text-primary underline underline-offset-4" @click="emit('retryMeasurements')">
        Retry measurements
      </button>
    </p>
    <table class="w-full table-fixed border-collapse text-left">
      <caption class="sr-only">
        Package facts for
        {{
          declarations.from.name
        }},
        {{
          fromVersion
        }}
        compared with
        {{
          toVersion
        }}. Changed values are not compatibility or safety verdicts.
      </caption>
      <colgroup>
        <col class="w-[40%] sm:w-[36%]" />
        <col class="w-[30%] sm:w-[32%]" />
        <col class="w-[30%] sm:w-[32%]" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col" class="border-b border-border pb-5 text-left"><span class="sr-only">Package fact</span></th>
          <th scope="col" class="border-b border-border px-1 pb-5 text-center align-bottom font-normal sm:px-3">
            <span class="block text-[10px] text-muted-foreground sm:text-xs">From version</span>
            <span class="mt-2 block font-mono text-xs wrap-anywhere sm:text-base">{{ fromVersion }}</span>
          </th>
          <th scope="col" class="border-b border-border px-1 pb-5 text-center align-bottom font-normal sm:px-3">
            <span class="block text-[10px] text-muted-foreground sm:text-xs">To version</span>
            <span class="mt-2 block font-mono text-xs wrap-anywhere sm:text-base">{{ toVersion }}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr class="h-18 border-b border-border">
          <th scope="row" class="py-3 pr-1 align-middle text-left text-xs font-bold uppercase sm:pr-3 sm:text-[13px]">
            Release date
            <span v-if="publicationState === 'loading'" role="status" class="sr-only">Loading release dates…</span>
          </th>
          <td
            v-for="side in publicationSides"
            :key="side"
            class="px-1 py-2 text-center align-middle font-mono text-xs wrap-anywhere sm:px-2 sm:text-sm"
          >
            <time
              v-if="publicationState === 'ready' && publicationTimes?.[side].status === 'available'"
              :datetime="publicationTimes[side].publishedAt"
              >{{ publicationDateLabel(publicationTimes[side].publishedAt) }}</time
            >
            <span
              v-else-if="publicationState === 'loading'"
              class="inline-flex items-center gap-1 text-muted-foreground"
            >
              <LoaderCircle
                aria-hidden="true"
                class="size-3 shrink-0 motion-safe:animate-spin motion-reduce:animate-none"
              />
              Loading…
            </span>
            <span v-else-if="publicationState === 'idle'" class="text-muted-foreground">Pending</span>
            <abbr v-else title="Not available" class="text-muted-foreground no-underline">N/A</abbr>
          </td>
        </tr>
        <tr
          v-for="item in rows"
          :id="HashSet.has(detailedAnchors, item.anchor) ? undefined : item.anchor"
          :key="item.row.sourceId"
          class="h-18 scroll-mt-6 border-b border-border"
        >
          <th scope="row" class="py-3 pr-1 align-middle text-left text-xs font-bold uppercase sm:pr-3 sm:text-[13px]">
            <span class="inline-flex max-w-full flex-wrap items-center gap-y-1">
              <span class="min-w-0 wrap-break-word">{{ item.row.label }}</span>
              <RowHelp :label="item.row.label" :explanation="item.row.explanation" class="top-0 max-[700px]:top-0" />
            </span>
          </th>
          <td
            class="px-0.5 py-2 text-center align-middle font-mono text-xs leading-normal wrap-anywhere sm:px-2 sm:text-sm"
          >
            <span
              class="flex min-h-13 flex-col justify-center rounded-sm px-1 py-1.5 sm:px-2"
              :class="{
                'bg-warning-surface text-warning':
                  item.row.sourceId === 'comparison.advisories' &&
                  hasAdvisoryMatches(measurements?.from.vulnerabilities.count),
              }"
            >
              <UiLoadingMessage
                v-if="Str.Equivalence(item.from, MEASURING_VALUE)"
                as="span"
                class="justify-center"
                label="Measuring…"
              />
              <span v-else class="whitespace-pre-line">{{
                item.row.sourceId === 'comparison.exports' && declarations.from.moduleFormat.exports === null
                  ? 'Declared (null)'
                  : item.from
              }}</span>
              <span v-if="item.fromNote" class="mt-1 block font-body text-[11px] text-muted-foreground">{{
                item.fromNote
              }}</span>
            </span>
          </td>
          <td
            class="px-0.5 py-2 text-center align-middle font-mono text-xs leading-normal wrap-anywhere sm:px-2 sm:text-sm"
          >
            <span
              class="flex min-h-13 flex-col justify-center rounded-sm px-1 py-1.5 sm:px-2"
              :class="
                item.row.sourceId === 'comparison.advisories'
                  ? { 'bg-warning-surface text-warning': hasAdvisoryMatches(measurements?.to.vulnerabilities.count) }
                  : { 'bg-change-surface text-change': item.changed }
              "
            >
              <UiLoadingMessage
                v-if="Str.Equivalence(item.to, MEASURING_VALUE)"
                as="span"
                class="justify-center"
                label="Measuring…"
              />
              <span v-else class="whitespace-pre-line">{{
                item.row.sourceId === 'comparison.exports' && declarations.to.moduleFormat.exports === null
                  ? 'Declared (null)'
                  : item.to
              }}</span>
              <span v-if="item.toNote" class="mt-1 block font-body text-[11px] text-muted-foreground">{{
                item.toNote
              }}</span>
              <span v-if="item.note && item.showNote" class="mt-1 block font-body text-[11px] leading-relaxed">{{
                item.note
              }}</span>
            </span>
          </td>
        </tr>
        <tr class="h-18 border-b border-border">
          <th scope="row" class="py-3 pr-1 align-middle text-left text-xs font-bold uppercase sm:pr-3 sm:text-[13px]">
            <span class="inline-flex max-w-full flex-wrap items-center gap-y-1"
              ><span class="min-w-0 wrap-break-word">Deprecation</span
              ><RowHelp
                class="top-0 max-[700px]:top-0"
                label="Deprecation"
                explanation="A deprecation notice is declared by the package maintainer for this release."
            /></span>
          </th>
          <td class="px-0.5 py-2 text-center align-middle text-xs leading-normal wrap-anywhere sm:px-2 sm:text-sm">
            <span class="flex min-h-13 flex-col justify-center rounded-sm px-1 py-1.5 sm:px-2">
              <template v-if="declarations.from.deprecated"
                >Deprecated<span
                  v-if="declarations.from.deprecationMessage"
                  class="mt-1 block text-[11px] text-muted-foreground"
                  >{{ declarations.from.deprecationMessage }}</span
                ><span v-else class="mt-1 block text-[11px] text-muted-foreground"
                  >No notice text provided</span
                ></template
              >
              <template v-else>No deprecation declared</template>
            </span>
          </td>
          <td class="px-0.5 py-2 text-center align-middle text-xs leading-normal wrap-anywhere sm:px-2 sm:text-sm">
            <span
              class="flex min-h-13 flex-col justify-center rounded-sm px-1 py-1.5 sm:px-2"
              :class="{
                'bg-change-surface text-change':
                  declarations.from.deprecated !== declarations.to.deprecated ||
                  declarations.from.deprecationMessage !== declarations.to.deprecationMessage,
              }"
            >
              <template v-if="declarations.to.deprecated"
                >Deprecated<span v-if="declarations.to.deprecationMessage" class="mt-1 block text-[11px]">{{
                  declarations.to.deprecationMessage
                }}</span
                ><span v-else class="mt-1 block text-[11px]">No notice text provided</span></template
              >
              <template v-else>No deprecation declared</template>
            </span>
          </td>
        </tr>
      </tbody>
    </table>
    <p class="mt-4 text-xs leading-[1.7] text-muted-foreground">
      Changed values are not a risk rating. See Evidence &amp; details for complete declarations and measurement notes.
    </p>
  </section>
</template>
