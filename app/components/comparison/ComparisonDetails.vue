<script lang="ts">
// DOM lookup, receiver-bound methods and layout scrolling have no Effect data equivalent.
const scrollToCitation = (id: string) => {
  const target = document.getElementById(id);
  target?.closest('details')?.setAttribute('open', '');
  target?.scrollIntoView({ block: 'center' });
};
</script>

<script setup lang="ts">
import { ChevronDown, LoaderCircle, Minus, Plus } from '@lucide/vue';
import { Array as Arr, HashSet, Number as Num, Option, Predicate, String as Str } from 'effect';
import { computed, nextTick, ref, shallowRef } from 'vue';

import type { PackageDeclarationsResponse } from '#shared/comparison/comparison.defs';
import type { TraceContext } from '#shared/telemetry/traceContext.defs';
import AdvisoryChanges from '~/components/comparison/AdvisoryChanges.vue';
import AdvisoryTable from '~/components/comparison/AdvisoryTable.vue';
import BriefingPanel from '~/components/comparison/BriefingPanel.vue';
import ComparisonFactSources from '~/components/comparison/ComparisonFactSources.vue';
import DependencyChanges from '~/components/comparison/DependencyChanges.vue';
import DependencyTable from '~/components/comparison/DependencyTable.vue';
import EvidencePanel from '~/components/comparison/EvidencePanel.vue';
import InstallScripts from '~/components/comparison/InstallScripts.vue';
import { buildPackageSurface } from '~/components/comparison/packageSurface';
import PackageSurface from '~/components/comparison/PackageSurface.vue';
import RowHelp from '~/components/comparison/RowHelp.vue';
import LoadingMessage from '~/components/element/LoadingMessage.vue';
import { useComparisonPage } from '~/composables/useComparisonPage';
import { sizeChange } from '~/pages/[packageName]/comparisonSummary';
import { MEASURING_VALUE } from '~/pages/[packageName]/comparisonView';

import {
  changedDetailCount,
  citationFragment,
  dependencyChangeCount,
  descriptionValue,
  detailBriefingState,
  detailGroups,
  detailOverview,
  detailRows,
  expandCitationRow,
  isEvidenceCitation,
  preventPendingBriefingToggle,
  securityOverview,
  toggleDetailRow,
  type SummaryRow,
} from './comparisonDetailPresentation';

const props = defineProps<{ pageTraceContext?: TraceContext | undefined }>();

const {
  packageName,
  displayFromVersion,
  displayToVersion,
  declarations,
  measurements,
  isDeclarationsError,
  declarationsRateLimitMessage,
  retryDeclarations,
  isMeasurementsPending,
  isMeasurementsUnavailable,
  measurementsRateLimitMessage,
  retryMeasurements,
  briefing,
  isBriefingPending,
  briefingStatus,
  briefingError,
  retryBriefing,
  sources,
} = await useComparisonPage(props.pageTraceContext);

const expanded = shallowRef(HashSet.empty<string>());

const showBrief = ref(false);

const showSources = ref(false);

// Render here so the description arrives in the same SSR branch as the declaration rows, before hydration.
const description = computed(() => descriptionValue(declarations.value));

// These projectors close over this instance's refs once. Vue tracks their synchronous reads.
const rowsForDeclarations = (value: PackageDeclarationsResponse) =>
  detailRows(value, measurements.value, isMeasurementsUnavailable.value);

const rowOptions = { onNone: Arr.empty<SummaryRow>, onSome: rowsForDeclarations };

const surfaceForDeclarations = (value: PackageDeclarationsResponse) =>
  buildPackageSurface(value.from, value.to, measurements.value);

const surfaceValue = Option.map(surfaceForDeclarations);

const rows = computed(() => Option.match(Option.fromUndefinedOr(declarations.value), rowOptions));

const surface = computed(() => Option.getOrUndefined(surfaceValue(Option.fromUndefinedOr(declarations.value))));

const readers = {
  declarations: () => declarations.value,
  measurements: () => measurements.value,
  rows: () => rows.value,
  unavailable: () => isMeasurementsUnavailable.value,
  declarationsError: () => isDeclarationsError.value,
  hasError: () => Predicate.isTruthy(briefingError.value),
  briefing: () => briefing.value,
};

const overviewRows = computed(() => detailOverview(rows.value));

const groups = computed(() => detailGroups(rows.value));

const changedCount = computed(() => changedDetailCount(readers));

const dependencyCount = computed(() => dependencyChangeCount(declarations.value));

const security = computed(() => securityOverview(readers));

const briefingState = computed(() => detailBriefingState(readers));

const isExpanded = (id: string) => HashSet.has(expanded.value, id);

const toggleRow = (id: string) => {
  expanded.value = toggleDetailRow(expanded.value, id);
};

const preventBriefingToggle = (event: MouseEvent) => {
  preventPendingBriefingToggle(isBriefingPending.value, event);
};

const revealCitation = async (event: MouseEvent) => {
  // EventTarget/Element checks and href reads stay native, before any Vue state update or flush.
  const target = event.target;

  if (!(target instanceof Element)) return;

  const id = citationFragment(target.closest('a')?.getAttribute('href'));

  if (Predicate.isUndefined(id)) return;

  expanded.value = expandCitationRow(expanded.value, rows.value, id);

  if (isEvidenceCitation(id)) showSources.value = true;

  // Vue must register this exact nextTick after the synchronous disclosure writes; no extra async runner.
  await nextTick();
  scrollToCitation(id);
};
</script>

<template>
  <div @click="revealCitation">
    <div
      v-if="isDeclarationsError"
      data-comparison-ready
      class="mt-11 py-[30px] text-sm leading-[1.8] text-destructive max-[700px]:mt-8"
      role="alert"
    >
      <h2 class="text-base font-semibold tracking-[-0.02em]">This comparison couldn’t be loaded.</h2>
      <p v-if="declarationsRateLimitMessage" role="status">
        {{ declarationsRateLimitMessage }}
        <button type="button" class="underline underline-offset-4" @click="retryDeclarations()">
          Retry comparison
        </button>
      </p>
      <p v-else>
        Check the package and versions, then
        <NuxtLink
          to="/"
          class="underline hover:underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-ring"
          >try again from package search</NuxtLink
        >.
      </p>
    </div>
    <template v-else-if="declarations">
      <p v-if="description" class="mt-4 text-sm leading-[1.6] text-muted-foreground">{{ description }}</p>
      <section data-comparison-ready aria-labelledby="overview-heading" class="mt-11 max-[700px]:mt-8">
        <h2 id="overview-heading" class="text-base font-semibold tracking-[-0.02em]">At a glance</h2>
        <p v-if="declarations.comparison.node.changed" class="mt-4 text-sm leading-[1.7]">
          Node requirement changed:
          <code class="font-mono text-change">{{ declarations.from.engines.node ?? 'Not declared' }}</code> →
          <code class="font-mono text-change">{{ declarations.to.engines.node ?? 'Not declared' }}</code
          >.
        </p>
        <div class="mt-5.5 grid grid-cols-3 gap-8 max-[700px]:grid-cols-1 max-[700px]:gap-5">
          <a
            href="#comparison-dependencies"
            class="group flex min-w-0 flex-col items-start gap-[7px] hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-ring max-[700px]:grid max-[700px]:grid-cols-[110px_minmax(0,1fr)] max-[700px]:items-baseline max-[700px]:gap-x-3 max-[700px]:gap-y-1"
          >
            <span class="text-xs leading-normal text-muted-foreground">Dependencies</span>
            <strong
              class="text-[19px] leading-[1.4] font-[550] tracking-[-0.03em] tabular-nums max-[700px]:text-base group-hover:underline group-hover:underline-offset-4"
              >{{
                Num.Equivalence(dependencyCount, 0)
                  ? 'No declaration changes'
                  : `${dependencyCount} declaration changes`
              }}</strong
            >
            <span class="text-[11px] leading-[1.6] text-muted-foreground max-[700px]:col-start-2"
              >Runtime and optional dependencies</span
            >
            <span class="text-xs leading-[1.7] text-muted-foreground max-[700px]:col-start-2">
              Before: {{ overviewRows.dependencies?.from }} · After: {{ overviewRows.dependencies?.to }}
            </span>
          </a>
          <a
            href="#comparison-sizes-gzip"
            class="group flex min-w-0 flex-col items-start gap-[7px] hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-ring max-[700px]:grid max-[700px]:grid-cols-[110px_minmax(0,1fr)] max-[700px]:items-baseline max-[700px]:gap-x-3 max-[700px]:gap-y-1"
          >
            <span class="text-xs leading-normal text-muted-foreground">Gzip estimate</span>
            <strong
              class="text-[19px] leading-[1.4] font-[550] tracking-[-0.03em] tabular-nums max-[700px]:text-base group-hover:underline group-hover:underline-offset-4"
              :class="{
                'text-change':
                  Predicate.isNotUndefined(measurements) &&
                  !Predicate.isNull(measurements.comparison.sizes.bundle.gzip.delta) &&
                  !Num.Equivalence(measurements.comparison.sizes.bundle.gzip.delta, 0),
              }"
              ><LoadingMessage
                v-if="isMeasurementsPending"
                as="span"
                class="inline-flex text-[19px] text-foreground"
                loading-text="Measuring…"
              /><template v-else>{{
                Predicate.isUndefined(measurements)
                  ? 'Unavailable'
                  : sizeChange(measurements.comparison.sizes.bundle.gzip)
              }}</template></strong
            >
            <span class="text-[11px] leading-[1.6] text-muted-foreground max-[700px]:col-start-2"
              >Bundlephobia estimate, not your app bundle</span
            >
            <span class="text-xs leading-[1.7] text-muted-foreground max-[700px]:col-start-2">
              Before: {{ overviewRows.gzip?.from }}
              <template v-if="overviewRows.gzip?.fromNote"> ({{ overviewRows.gzip.fromNote }})</template>
              · After: {{ overviewRows.gzip?.to }}
              <template v-if="overviewRows.gzip?.toNote"> ({{ overviewRows.gzip.toNote }})</template>
            </span>
          </a>
          <a
            href="#comparison-advisories"
            class="group flex min-w-0 flex-col items-start gap-[7px] hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-ring max-[700px]:grid max-[700px]:grid-cols-[110px_minmax(0,1fr)] max-[700px]:items-baseline max-[700px]:gap-x-3 max-[700px]:gap-y-1"
          >
            <span class="text-xs leading-normal text-muted-foreground">Security</span>
            <strong
              class="text-[19px] leading-[1.4] font-[550] tracking-[-0.03em] tabular-nums max-[700px]:text-base group-hover:underline group-hover:underline-offset-4"
              :class="{ 'text-destructive': Num.isGreaterThan(measurements?.to.vulnerabilities.count ?? 0, 0) }"
              ><LoadingMessage
                v-if="isMeasurementsPending && !isMeasurementsUnavailable"
                as="span"
                class="inline-flex text-[19px] text-foreground"
                loading-text="Checking…"
              /><template v-else>{{ security.value }}</template></strong
            >
            <span class="text-[11px] leading-[1.6] text-muted-foreground max-[700px]:col-start-2">{{
              security.detail
            }}</span>
            <span class="text-xs leading-[1.7] text-muted-foreground max-[700px]:col-start-2">
              Before: {{ overviewRows.advisories?.from }} · After: {{ overviewRows.advisories?.to }}
            </span>
          </a>
        </div>
        <p v-if="!measurements" class="mt-5 text-xs leading-[1.7] text-muted-foreground">
          Bundle estimates and advisory coverage are
          {{ isMeasurementsUnavailable ? 'unavailable' : 'not yet available' }}. Package declarations alone do not
          establish that nothing else changed or that an update is safe.
        </p>
        <ComparisonFactSources :declarations="declarations" :measurements="measurements" />
      </section>

      <details
        class="mt-8 rounded-[6px] bg-muted px-4.5 py-3.5 max-[700px]:p-3.5"
        :inert="isBriefingPending"
        :open="showBrief && !isBriefingPending"
        @toggle="showBrief = !isBriefingPending && ($event.target as HTMLDetailsElement).open"
      >
        <summary
          :aria-disabled="isBriefingPending"
          :class="[
            'flex list-none flex-wrap items-baseline gap-x-4.5 gap-y-2 text-[13px] leading-normal focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-ring [&::-webkit-details-marker]:hidden',
            isBriefingPending ? 'cursor-not-allowed' : 'cursor-pointer',
          ]"
          @click="preventBriefingToggle"
        >
          <span aria-hidden="true" class="inline-flex shrink-0 self-center text-muted-foreground">
            <LoaderCircle
              v-if="isBriefingPending"
              aria-hidden="true"
              :size="16"
              class="shrink-0 motion-safe:animate-spin"
            />
            <Minus v-else-if="showBrief" :size="14" />
            <Plus v-else :size="14" />
          </span>
          <span>AI migration notes</span
          ><span class="ml-auto text-xs leading-normal text-muted-foreground max-[700px]:ml-6">{{
            briefingState
          }}</span>
        </summary>
        <BriefingPanel
          :briefing="briefing"
          :pending="isBriefingPending"
          :status="briefingStatus"
          @retry="retryBriefing()"
          :error="briefingError"
        />
      </details>

      <section class="mt-11" aria-labelledby="comparison-heading">
        <div class="mb-5 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="comparison-heading" class="text-base font-semibold tracking-[-0.02em]">Compare releases</h2>
          <LoadingMessage
            v-if="isMeasurementsPending && !isMeasurementsUnavailable"
            as="p"
            class="text-xs"
            loading-text="Measuring remaining categories…"
          />
          <p v-else class="text-xs leading-normal text-muted-foreground">
            {{
              isMeasurementsUnavailable
                ? 'Measurement categories unavailable'
                : `${changedCount} of ${rows.length} categories changed`
            }}
          </p>
        </div>
        <p v-if="measurementsRateLimitMessage" class="py-4 text-xs text-muted-foreground" role="status">
          {{ measurementsRateLimitMessage }}
          <button type="button" class="text-primary underline underline-offset-4" @click="retryMeasurements()">
            Retry measurements
          </button>
        </p>
        <div
          class="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-ring"
          tabindex="0"
          role="region"
          aria-label="Release comparison table"
        >
          <table
            class="w-full table-fixed border-collapse text-left text-sm leading-normal max-[700px]:text-xs max-[700px]:leading-normal"
          >
            <caption class="sr-only">
              Package declarations for
              {{
                packageName
              }},
              {{
                displayFromVersion
              }}
              compared with
              {{
                displayToVersion
              }}. Expand category names for full evidence.
            </caption>
            <colgroup>
              <col class="w-[38%] max-[700px]:w-[36%]" />
              <col />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th
                  scope="col"
                  class="border-b border-border pt-0 pr-4 pb-5 pl-0 align-bottom font-body text-xs leading-[normal] font-normal text-muted-foreground wrap-anywhere max-[700px]:pr-2"
                >
                  Package facts
                </th>
                <th
                  scope="col"
                  class="border-b border-border px-4 pt-0 pb-5 align-bottom font-mono text-sm leading-[1.6] font-medium wrap-anywhere max-[700px]:px-2 max-[700px]:text-xs"
                >
                  <span class="mb-[5px] block font-body text-[11px] leading-[normal] font-normal text-muted-foreground"
                    >Current</span
                  ><span>{{ displayFromVersion }}</span>
                </th>
                <th
                  scope="col"
                  class="border-b border-border px-4 pt-0 pb-5 align-bottom font-mono text-sm leading-[1.6] font-medium wrap-anywhere max-[700px]:px-2 max-[700px]:text-xs"
                >
                  <span class="mb-[5px] block font-body text-[11px] leading-[normal] font-normal text-muted-foreground"
                    >Updating to</span
                  ><span>{{ displayToVersion }}</span>
                </th>
              </tr>
            </thead>
            <tbody v-for="group in groups" :key="group.title">
              <tr>
                <th
                  colspan="3"
                  scope="rowgroup"
                  class="px-0 pt-[30px] pb-3 text-[11px] leading-normal font-medium tracking-[0.04em] text-muted-foreground"
                >
                  {{ group.title }}
                </th>
              </tr>
              <PackageSurface
                v-if="Str.Equivalence(group.title, 'Package surface') && surface"
                :surface="surface"
                :open="isExpanded('comparison-exports')"
                @toggle="toggleRow('comparison-exports')"
              />
              <template v-for="item in group.rows" :key="item.anchor">
                <InstallScripts
                  v-if="Str.Equivalence(item.row.sourceId, 'comparison.installScripts')"
                  :declarations="declarations"
                  :measurements="measurements"
                  :unavailable="isMeasurementsUnavailable"
                  :open="isExpanded(item.anchor)"
                  @toggle="toggleRow(item.anchor)"
                />
                <template v-else>
                  <tr :id="item.anchor" class="scroll-mt-6">
                    <th
                      scope="row"
                      class="border-b border-b-border/55 py-[15px] pr-4 pl-0 align-top font-normal wrap-anywhere max-[700px]:py-3.5 max-[700px]:pr-2"
                    >
                      <div class="flex items-start">
                        <button
                          v-if="item.expandable"
                          type="button"
                          :aria-expanded="isExpanded(item.anchor)"
                          :aria-controls="`details-${item.anchor}`"
                          class="inline-flex cursor-pointer items-baseline gap-2 text-left [font:inherit] text-inherit focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-ring max-[700px]:underline max-[700px]:decoration-border max-[700px]:underline-offset-4"
                          @click="toggleRow(item.anchor)"
                        >
                          {{ item.row.label
                          }}<span
                            aria-hidden="true"
                            class="inline-flex shrink-0 self-center text-muted-foreground transition-transform duration-150 motion-reduce:transition-none max-[700px]:hidden"
                            :class="{ 'rotate-180': isExpanded(item.anchor) }"
                          >
                            <ChevronDown :size="14" />
                          </span>
                        </button>
                        <span v-else>{{ item.row.label }}</span>
                        <RowHelp :label="item.row.label" :explanation="item.row.explanation" />
                      </div>
                    </th>
                    <td
                      class="border-b border-b-border/55 px-4 py-[15px] align-top text-muted-foreground wrap-anywhere max-[700px]:px-2 max-[700px]:py-3.5"
                    >
                      <LoadingMessage
                        v-if="Str.Equivalence(item.from, MEASURING_VALUE)"
                        as="span"
                        class="inline-flex"
                        loading-text="Measuring…"
                      />
                      <template v-else>{{ item.from }}</template>
                      <span
                        v-if="item.fromNote"
                        class="mt-[5px] block text-[11px] leading-[1.6] text-muted-foreground"
                        >{{ item.fromNote }}</span
                      >
                    </td>
                    <td
                      class="border-b border-b-border/55 px-4 py-[15px] align-top wrap-anywhere max-[700px]:px-2 max-[700px]:py-3.5"
                    >
                      <span class="font-medium" :class="{ 'text-change': item.changed }"
                        ><LoadingMessage
                          v-if="Str.Equivalence(item.from, MEASURING_VALUE)"
                          as="span"
                          class="inline-flex text-foreground"
                          loading-text="Measuring…"
                        /><template v-else>{{ item.to }}</template></span
                      ><span
                        v-if="item.toNote"
                        class="mt-[5px] block text-[11px] leading-[1.6] text-muted-foreground"
                        >{{ item.toNote }}</span
                      ><span
                        v-if="item.note && item.showNote"
                        class="mt-[5px] block text-[11px] leading-[1.6] text-muted-foreground"
                        >{{ item.note }}</span
                      >
                    </td>
                  </tr>
                  <tr v-if="item.expandable" v-show="isExpanded(item.anchor)" :id="`details-${item.anchor}`">
                    <td
                      colspan="3"
                      :class="
                        Str.Equivalence(item.row.sourceId, 'comparison.dependencies') ||
                        Str.Equivalence(item.row.sourceId, 'comparison.peers') ||
                        Str.Equivalence(item.row.sourceId, 'comparison.advisories')
                          ? 'p-0'
                          : 'rounded-[6px] bg-muted p-4.5'
                      "
                    >
                      <DependencyChanges
                        v-if="
                          Str.Equivalence(item.row.sourceId, 'comparison.dependencies') ||
                          Str.Equivalence(item.row.sourceId, 'comparison.peers')
                        "
                        :changes="
                          Str.Equivalence(item.row.sourceId, 'comparison.peers')
                            ? declarations.comparison.peers
                            : declarations.comparison.dependencies
                        "
                      />
                      <AdvisoryChanges
                        v-if="Str.Equivalence(item.row.sourceId, 'comparison.advisories') && measurements"
                        :comparison="measurements.comparison.advisories"
                      />
                      <div
                        v-if="
                          Str.Equivalence(item.row.sourceId, 'comparison.dependencies') ||
                          Str.Equivalence(item.row.sourceId, 'comparison.peers')
                        "
                        class="grid grid-cols-2 items-start gap-5 max-[700px]:grid-cols-1"
                      >
                        <DependencyTable
                          :version="declarations.from"
                          :peers="Str.Equivalence(item.row.sourceId, 'comparison.peers')"
                        />
                        <DependencyTable
                          :version="declarations.to"
                          :peers="Str.Equivalence(item.row.sourceId, 'comparison.peers')"
                        />
                      </div>
                      <div
                        v-else-if="Str.Equivalence(item.row.sourceId, 'comparison.advisories') && measurements"
                        class="grid grid-cols-2 items-start gap-5 max-[700px]:grid-cols-1"
                      >
                        <AdvisoryTable
                          :version="displayFromVersion"
                          :vulnerabilities="measurements.from.vulnerabilities"
                        />
                        <AdvisoryTable :version="displayToVersion" :vulnerabilities="measurements.to.vulnerabilities" />
                      </div>
                      <div
                        v-else
                        class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-7 max-[700px]:grid-cols-[minmax(0,1fr)] max-[700px]:gap-5"
                      >
                        <div>
                          <h3 class="mb-3 font-mono text-xs leading-[normal] text-muted-foreground">
                            {{ displayFromVersion }}
                          </h3>
                          <pre
                            class="max-h-104 overflow-auto font-mono text-xs leading-[1.8] whitespace-pre-wrap wrap-anywhere"
                            >{{ item.row.from }}</pre>
                        </div>
                        <div>
                          <h3 class="mb-3 font-mono text-xs leading-[normal] text-muted-foreground">
                            {{ displayToVersion }}
                          </h3>
                          <pre
                            class="max-h-104 overflow-auto font-mono text-xs leading-[1.8] whitespace-pre-wrap wrap-anywhere"
                            >{{ item.row.to }}</pre>
                        </div>
                      </div>
                      <p
                        v-if="
                          item.row.detail &&
                          !Str.Equivalence(item.row.sourceId, 'comparison.dependencies') &&
                          !Str.Equivalence(item.row.sourceId, 'comparison.peers') &&
                          !Str.Equivalence(item.row.sourceId, 'comparison.advisories')
                        "
                        class="mt-4 text-xs leading-[1.7] text-muted-foreground"
                      >
                        {{ item.row.detail }}
                      </p>
                    </td>
                  </tr>
                </template>
              </template>
            </tbody>
          </table>
        </div>
        <p class="mt-4 text-xs leading-[1.7] text-muted-foreground">
          Blue values indicate a change, not a risk rating. Expand a category for complete declarations and measurement
          notes.
        </p>
      </section>

      <details
        v-if="sources.length"
        class="mt-9 border-t border-border pt-5.5"
        :open="showSources"
        @toggle="showSources = ($event.target as HTMLDetailsElement).open"
      >
        <summary
          class="flex cursor-pointer list-none flex-wrap items-baseline gap-x-4.5 gap-y-2 text-[13px] leading-normal focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
        >
          <span aria-hidden="true" class="inline-flex shrink-0 self-center text-muted-foreground">
            <Minus v-if="showSources" :size="14" />
            <Plus v-else :size="14" />
          </span>
          <span>Sources & evidence</span
          ><span class="ml-auto text-xs leading-normal text-muted-foreground max-[700px]:ml-6"
            >{{ sources.length }} sources</span
          >
        </summary>
        <EvidencePanel :sources="sources" />
      </details>
      <footer class="mt-8 text-[11px] leading-[1.7] text-muted-foreground">
        Published declarations, not a compatibility guarantee. Test the update in your application.
      </footer>
    </template>
  </div>
</template>
