<script setup lang="ts">
import { ArrowUpRight } from '@lucide/vue';
import { Number as Num, Predicate, String as Str } from 'effect';

import type { PackageAdvisory, PackageVulnerabilities } from '#shared/comparison/evidence/osv.defs';
import {
  advisorySummaryLabel,
  advisoryUrl,
  hasAdvisoryMatches,
} from '~/components/comparison/comparisonEvidencePresentation';
import RowViewport from '~/components/comparison/RowViewport.vue';
import UiBadge from '~/components/ui/UiBadge.vue';

const isUnavailableAdvisory = (
  advisory: PackageAdvisory,
): advisory is Extract<PackageAdvisory, { detailsStatus: 'unavailable' }> =>
  Str.Equivalence(advisory.detailsStatus, 'unavailable');

defineProps<{
  version: string;
  side: 'from' | 'to';
  vulnerabilities: PackageVulnerabilities;
}>();
</script>

<template>
  <div class="min-w-0 overflow-hidden rounded-lg border border-border bg-card">
    <RowViewport
      :count="vulnerabilities.advisories.length"
      rows=".advisory-row"
      :label="`${side === 'from' ? 'From' : 'To'} version ${version} security advisories`"
    >
      <table class="w-full table-fixed border-collapse text-left text-xs leading-[1.6]">
        <caption class="sticky top-0 z-10 border-b border-border bg-card px-3 py-3 text-left">
          <span class="flex flex-wrap items-baseline justify-between gap-2">
            <span class="min-w-0 wrap-anywhere">
              <span class="text-muted-foreground">{{ side === 'from' ? 'From' : 'To' }} version </span>
              <span class="font-mono text-foreground">{{ version }}</span>
            </span>
            <UiBadge :color="hasAdvisoryMatches(vulnerabilities.count) ? 'warning' : 'neutral'" class="tabular-nums">
              {{ Predicate.isNull(vulnerabilities.count) ? 'Count unavailable' : `${vulnerabilities.count} matched` }}
            </UiBadge>
          </span>
          <span class="mt-1 block text-muted-foreground">
            <template v-if="Str.Equivalence(vulnerabilities.status, 'available')">Coverage available</template>
            <template v-else-if="Str.Equivalence(vulnerabilities.status, 'partial')"
              >Partial coverage · list may be incomplete</template
            >
            <template v-else>Coverage unavailable · matches cannot be determined</template>
          </span>
          <span class="sr-only">Security advisories</span>
        </caption>
        <colgroup>
          <col class="w-2/5" />
          <col />
        </colgroup>
        <thead class="sr-only">
          <tr>
            <th scope="col">Advisory</th>
            <th scope="col">Summary</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="advisory in vulnerabilities.advisories"
            :key="advisory.id"
            class="advisory-row border-b border-border last:border-b-0"
          >
            <th scope="row" class="px-3 py-3 align-top font-normal wrap-anywhere text-warning">
              <a
                :href="advisoryUrl(advisory.id)"
                target="_blank"
                rel="noreferrer"
                class="underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {{ advisory.id }}
                <ArrowUpRight :size="12" class="inline-block" aria-hidden="true" />
                <span class="sr-only"> (OSV advisory, opens in a new tab)</span>
              </a>
            </th>
            <td class="px-3 py-3 align-top wrap-anywhere text-foreground">
              <template v-if="isUnavailableAdvisory(advisory)">Details unavailable</template>
              <template v-else>{{ advisorySummaryLabel(advisory.summary) }}</template>
            </td>
          </tr>
          <tr v-if="Num.Equivalence(vulnerabilities.advisories.length, 0)">
            <td colspan="2" class="px-3 py-3 text-muted-foreground">
              {{
                Str.Equivalence(vulnerabilities.status, 'available')
                  ? 'No known advisories matched'
                  : 'No advisory records available'
              }}
            </td>
          </tr>
        </tbody>
      </table>
    </RowViewport>
  </div>
</template>
