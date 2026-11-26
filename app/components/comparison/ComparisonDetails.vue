<script lang="ts">
// Receiver-bound DOM traversal and scrolling must run after Vue has opened the target's disclosures.
const scrollToCitation = (id: string): boolean => {
  const target = document.getElementById(id);

  if (!target) return false;

  let disclosure = target.closest('details');

  while (disclosure) {
    disclosure.open = true;
    disclosure = disclosure.parentElement?.closest('details') ?? null;
  }

  target.querySelector<HTMLDetailsElement>(':scope > details')?.setAttribute('open', '');
  target.scrollIntoView({ block: 'center' });

  return true;
};
</script>

<script setup lang="ts">
import { LoaderCircle, Minus, Plus } from '@lucide/vue';
import { Array as Arr, HashSet, Match, Option, Predicate, String as Str } from 'effect';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';

import { useRoute } from '#imports';
import type { PackageDeclarationsResponse } from '#shared/comparison/comparison.defs';
import type { TraceContext } from '#shared/telemetry/traceContext.defs';
import AdvisoryChanges from '~/components/comparison/AdvisoryChanges.vue';
import AdvisoryTable from '~/components/comparison/AdvisoryTable.vue';
import BriefingPanel from '~/components/comparison/BriefingPanel.vue';
import ComparisonAtAGlance from '~/components/comparison/ComparisonAtAGlance.vue';
import ComparisonEvidenceSection from '~/components/comparison/ComparisonEvidenceSection.vue';
import ComparisonFactSources from '~/components/comparison/ComparisonFactSources.vue';
import ComparisonIdentity from '~/components/comparison/ComparisonIdentity.vue';
import ComparisonQuickTable from '~/components/comparison/ComparisonQuickTable.vue';
import DependencyChanges from '~/components/comparison/DependencyChanges.vue';
import DependencyTable from '~/components/comparison/DependencyTable.vue';
import EvidencePanel from '~/components/comparison/EvidencePanel.vue';
import InstallScripts from '~/components/comparison/InstallScripts.vue';
import { buildPackageSurface } from '~/components/comparison/packageSurface';
import PackageSurface from '~/components/comparison/PackageSurface.vue';
import UiAlert from '~/components/ui/UiAlert.vue';
import UiButton from '~/components/ui/UiButton.vue';
import UiLoadingMessage from '~/components/ui/UiLoadingMessage.vue';
import { useComparisonPage } from '~/composables/useComparisonPage';

import { pendingBriefingMessage } from './briefingPresentation';
import {
  changedDetailCount,
  citationFragment,
  descriptionValue,
  detailBriefingState,
  detailRows,
  expandCitationRow,
  isEvidenceCitation,
  preventPendingBriefingToggle,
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
  publicationTimes,
  publicationState,
} = await useComparisonPage(props.pageTraceContext);

const expanded = shallowRef(HashSet.empty<string>());

const route = useRoute();

let pendingFragment: string | undefined;

const disclosureAnchors = HashSet.make(
  'comparison-dependencies',
  'comparison-peers',
  'comparison-exports',
  'comparison-install-scripts',
  'comparison-advisories',
);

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
  declarationsError: () => isDeclarationsError.value,
  hasError: () => Predicate.isTruthy(briefingError.value),
  briefing: () => briefing.value,
};

const dependencyRows = computed(() =>
  Arr.filter(
    rows.value,
    ({ row }) =>
      Str.Equivalence(row.sourceId, 'comparison.dependencies') || Str.Equivalence(row.sourceId, 'comparison.peers'),
  ),
);

const advisoryRow = computed(() =>
  Option.getOrUndefined(Arr.findFirst(rows.value, ({ row }) => Str.Equivalence(row.sourceId, 'comparison.advisories'))),
);

const changedCount = computed(() => changedDetailCount(readers));

const briefingState = computed(() => detailBriefingState(readers));

const pendingBriefingState = computed(() => pendingBriefingMessage(briefingStatus.value));

const isExpanded = (id: string) => HashSet.has(expanded.value, id);

const toggleRow = (id: string) => {
  expanded.value = toggleDetailRow(expanded.value, id);
};

const preventBriefingToggle = (event: MouseEvent) => {
  preventPendingBriefingToggle(isBriefingPending.value, event);
};

const revealFragment = async (id: string | undefined) => {
  pendingFragment = id;

  if (Predicate.isUndefined(id)) return;

  const anchor = Str.replace(/^details-/, '')(id);
  expanded.value = expandCitationRow(expanded.value, rows.value, anchor);

  if (HashSet.has(disclosureAnchors, anchor)) expanded.value = HashSet.add(expanded.value, anchor);

  if (isEvidenceCitation(id)) showSources.value = true;

  // Disclosure writes and nextTick stay in Vue's native scheduling phase.
  await nextTick();

  if (pendingFragment !== id) return;

  if (scrollToCitation(id)) pendingFragment = undefined;
};

const revealLocationFragment = () => {
  const id = citationFragment(route.hash);

  if (id === pendingFragment) return;

  if (Predicate.isUndefined(id)) {
    pendingFragment = undefined;

    return;
  }

  void revealFragment(id);
};

const isNativeFragmentActivation = Match.type<MouseEvent>().pipe(
  Match.when(
    { defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false },
    () => true,
  ),
  Match.orElse(() => false),
);

const revealCitation = async (event: MouseEvent) => {
  // Modifier activation keeps its native destination without moving this page.
  if (!isNativeFragmentActivation(event)) return;

  const target = event.target;

  if (!(target instanceof Element)) return;

  const id = citationFragment(target.closest('a')?.getAttribute('href'));

  // Open in this native activation turn. The route watcher only retries still-hidden or not-yet-rendered targets.
  await revealFragment(id);
};

onMounted(revealLocationFragment);

watch(() => route.hash, revealLocationFragment, { flush: 'post' });

watch(
  [rows, sources],
  () => {
    if (Predicate.isNotUndefined(pendingFragment)) void revealFragment(pendingFragment);
  },
  { flush: 'post' },
);

onBeforeUnmount(() => {
  pendingFragment = undefined;
});
</script>

<template>
  <div @click="revealCitation">
    <ComparisonIdentity
      :package-name="packageName"
      :from-version="displayFromVersion"
      :to-version="displayToVersion"
      :description="description"
      :publication-times="publicationTimes"
      :publication-state="publicationState"
    />
    <UiAlert v-if="isDeclarationsError" color="error" role="alert" data-comparison-ready class="mt-8 sm:mt-12">
      <template #title="{ class: titleClass }">
        <h2 :class="titleClass">This comparison couldn’t be loaded.</h2>
      </template>
      <p v-if="declarationsRateLimitMessage">{{ declarationsRateLimitMessage }}</p>
      <p v-else>Check the package and versions, then try again from package search.</p>
      <template #actions>
        <UiButton
          v-if="declarationsRateLimitMessage"
          variant="link"
          size="sm"
          class="px-0"
          @click="retryDeclarations()"
        >
          Retry comparison
        </UiButton>
        <UiButton v-else to="/" variant="link" size="sm" class="px-0">Try again from package search</UiButton>
      </template>
    </UiAlert>
    <template v-else-if="declarations">
      <ComparisonAtAGlance
        :declarations="declarations"
        :rows="rows"
        :measurements="measurements"
        :measurements-pending="isMeasurementsPending"
        :measurements-unavailable="isMeasurementsUnavailable"
      />

      <details
        class="mt-8 rounded-lg border border-border bg-card px-4 py-4 sm:px-6"
        :open="showBrief && !isBriefingPending"
        @toggle="showBrief = !isBriefingPending && ($event.target as HTMLDetailsElement).open"
      >
        <summary
          :aria-disabled="isBriefingPending"
          :class="[
            'flex list-none flex-wrap items-center gap-x-3 gap-y-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-ring [&::-webkit-details-marker]:hidden',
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
          <span>AI migration notes</span>
          <span aria-live="polite" class="ml-auto text-xs font-normal leading-normal text-muted-foreground">{{
            isBriefingPending ? pendingBriefingState : briefingState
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

      <ComparisonQuickTable
        :declarations="declarations"
        :rows="rows"
        :measurements="measurements"
        :measurements-pending="isMeasurementsPending"
        :measurements-unavailable="isMeasurementsUnavailable"
        :from-version="displayFromVersion"
        :to-version="displayToVersion"
        :changed-count="changedCount"
        :measurements-rate-limit-message="measurementsRateLimitMessage"
        @retry-measurements="retryMeasurements()"
      />

      <section class="mt-10 sm:mt-12" aria-labelledby="details-heading">
        <h2 id="details-heading" class="mb-6 text-xl font-medium tracking-tight">Evidence &amp; details</h2>
        <ComparisonEvidenceSection
          v-for="item in dependencyRows"
          :id="item.anchor"
          :key="item.anchor"
          :title="item.row.label"
          :open="isExpanded(item.anchor)"
          @toggle="toggleRow(item.anchor)"
        >
          <template #summary>
            <template v-if="item.note">{{ item.note }}</template>
            <template v-else-if="Str.Equivalence(item.from, item.to)">{{ item.to }}</template>
            <template v-else>{{ item.from }} → {{ item.to }}</template>
          </template>
          <div class="mb-6">
            <h4 class="text-base font-medium">
              {{
                Str.Equivalence(item.row.sourceId, 'comparison.peers')
                  ? 'Peer dependency declarations'
                  : 'Runtime & optional dependencies'
              }}
            </h4>
            <p class="mt-2 text-sm text-muted-foreground">{{ item.row.explanation }}</p>
          </div>
          <DependencyChanges
            :changes="
              Str.Equivalence(item.row.sourceId, 'comparison.peers')
                ? declarations.comparison.peers
                : declarations.comparison.dependencies
            "
          />
          <div class="grid grid-cols-2 items-start gap-5 max-[700px]:grid-cols-1">
            <DependencyTable
              side="from"
              :version="declarations.from"
              :peers="Str.Equivalence(item.row.sourceId, 'comparison.peers')"
            />
            <DependencyTable
              side="to"
              :version="declarations.to"
              :peers="Str.Equivalence(item.row.sourceId, 'comparison.peers')"
            />
          </div>
        </ComparisonEvidenceSection>
        <PackageSurface
          v-if="surface"
          :surface="surface"
          :open="isExpanded('comparison-exports')"
          @toggle="toggleRow('comparison-exports')"
        />
        <InstallScripts
          :declarations="declarations"
          :measurements="measurements"
          :unavailable="isMeasurementsUnavailable"
          :open="isExpanded('comparison-install-scripts')"
          @toggle="toggleRow('comparison-install-scripts')"
        />
        <ComparisonEvidenceSection
          v-if="advisoryRow"
          id="comparison-advisories"
          title="Security advisories"
          :open="isExpanded('comparison-advisories')"
          @toggle="toggleRow('comparison-advisories')"
        >
          <template #summary>
            <UiLoadingMessage v-if="isMeasurementsPending" as="span" label="Checking advisories…" />
            <template v-else-if="Str.Equivalence(advisoryRow.from, advisoryRow.to)">{{ advisoryRow.to }}</template>
            <template v-else>{{ advisoryRow.from }} → {{ advisoryRow.to }}</template>
          </template>
          <div class="mb-6">
            <h4 class="text-base font-medium">Advisory matches</h4>
            <p class="mt-2 text-sm text-muted-foreground">{{ advisoryRow.row.explanation }}</p>
          </div>
          <template v-if="measurements">
            <AdvisoryChanges
              :comparison="measurements.comparison.advisories"
              :from-version="displayFromVersion"
              :to-version="displayToVersion"
            />
            <div class="grid grid-cols-2 items-start gap-5 max-[700px]:grid-cols-1">
              <AdvisoryTable
                side="from"
                :version="displayFromVersion"
                :vulnerabilities="measurements.from.vulnerabilities"
              />
              <AdvisoryTable side="to" :version="displayToVersion" :vulnerabilities="measurements.to.vulnerabilities" />
            </div>
          </template>
          <UiLoadingMessage v-else-if="isMeasurementsPending" label="Checking advisory evidence…" />
          <div v-else class="text-sm text-muted-foreground">
            <p>
              {{
                measurementsRateLimitMessage ||
                'Advisory evidence is unavailable. Package declarations remain available.'
              }}
            </p>
            <UiButton variant="link" size="sm" class="mt-2 px-0" @click="retryMeasurements()"
              >Retry measurements</UiButton
            >
          </div>
        </ComparisonEvidenceSection>
        <ComparisonFactSources :declarations="declarations" :measurements="measurements" />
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
