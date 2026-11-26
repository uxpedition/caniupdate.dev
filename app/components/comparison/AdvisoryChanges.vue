<script setup lang="ts">
import { ArrowUpRight } from '@lucide/vue';
import { Array as Arr, Equal, Match, String as Str } from 'effect';
import { computed, ref } from 'vue';

import type { AdvisoryComparison } from '#shared/comparison/comparison.defs';
import {
  advisoryChangeGroups,
  advisoryEntryKey,
  advisoryUrl,
  nextAdvisoryGroup,
  uncertainAdvisoryLabel,
} from '~/components/comparison/comparisonEvidencePresentation';
import RowViewport from '~/components/comparison/RowViewport.vue';
import UiBadge from '~/components/ui/UiBadge.vue';
import UiPopover from '~/components/ui/UiPopover.vue';

const props = defineProps<{ comparison: AdvisoryComparison; fromVersion: string; toVersion: string }>();

const openGroup = ref<string | null>(null);

const groups = computed(() =>
  Arr.map(advisoryChangeGroups(props.comparison), (group) => ({
    ...group,
    label: Match.value(group.kind).pipe(
      Match.when('previous', () => `only in ${props.fromVersion}`),
      Match.when('new', () => `only in ${props.toVersion}`),
      Match.orElse(() => group.label),
    ),
  })),
);

// Vue owns disclosure state; the helper only computes the next value for the native update event.
const updateOpenGroup = (kind: string, open: boolean) => {
  openGroup.value = nextAdvisoryGroup(openGroup.value, kind, open);
};
</script>

<template>
  <div class="mb-4 rounded-lg border border-border bg-card p-4 text-xs leading-[1.7] text-foreground">
    <div class="flex flex-wrap items-center gap-2">
      <template v-for="group in groups" :key="group.kind">
        <UiPopover
          v-if="group.entries.length"
          :open="Equal.equals(openGroup, group.kind)"
          :label="`Advisory matches ${group.label}`"
          @update:open="updateOpenGroup(group.kind, $event)"
        >
          <template #trigger
            ><UiBadge color="warning">{{ group.entries.length }} {{ group.label }}</UiBadge></template
          >
          <RowViewport :count="group.entries.length" rows="li" :label="`Advisory matches ${group.label}`">
            <ul class="space-y-2">
              <li v-for="entry in group.entries" :key="advisoryEntryKey(entry)" class="wrap-anywhere">
                <div class="flex flex-wrap gap-x-3 gap-y-1">
                  <a
                    v-for="id in entry.ids"
                    :key="id"
                    :href="advisoryUrl(id)"
                    target="_blank"
                    rel="noreferrer"
                    class="underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {{ id }}
                    <ArrowUpRight :size="12" class="inline-block" aria-hidden="true" />
                    <span class="sr-only"> (OSV advisory, opens in a new tab)</span>
                  </a>
                </div>
                <span v-if="Str.Equivalence(group.kind, 'uncertain')" class="block">
                  {{ uncertainAdvisoryLabel(entry) }}
                </span>
              </li>
            </ul>
          </RowViewport>
        </UiPopover>
        <UiBadge v-else-if="Str.Equivalence(comparison.status, 'available')">0 {{ group.label }}</UiBadge>
        <UiBadge v-else-if="Str.Equivalence(group.kind, 'both')">No shared matches confirmed</UiBadge>
        <UiBadge v-else>Advisory differences unavailable</UiBadge>
      </template>
    </div>
    <p class="mt-1 text-muted-foreground">
      <template v-if="!Str.Equivalence(comparison.status, 'available')">
        Coverage is incomplete; one-sided matches cannot be confirmed as exclusive.
      </template>
      <template v-else>Match differences do not establish fixes or newly introduced issues.</template>
      Counts group advisory records for the same issue.
    </p>
  </div>
</template>
