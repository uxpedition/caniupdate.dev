<script setup lang="ts">
import { ArrowUpRight } from '@lucide/vue';
import { Equal, Number as Num, String as Str } from 'effect';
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
import HoverPopover from '~/components/element/HoverPopover.vue';

const props = defineProps<{ comparison: AdvisoryComparison }>();

const openGroup = ref<string | null>(null);

const groups = computed(() => advisoryChangeGroups(props.comparison));

// Vue owns disclosure state; the helper only computes the next value for the native update event.
const updateOpenGroup = (kind: string, open: boolean) => {
  openGroup.value = nextAdvisoryGroup(openGroup.value, kind, open);
};
</script>

<template>
  <div class="mb-4 rounded-[6px] bg-muted p-4.5 text-xs leading-[1.7] text-foreground">
    <template v-for="(group, index) in groups" :key="group.kind">
      <span v-if="Num.isGreaterThan(index, 0)">, </span>
      <HoverPopover
        v-if="group.entries.length"
        :open="Equal.equals(openGroup, group.kind)"
        :label="`Advisory matches ${group.label}`"
        @update:open="updateOpenGroup(group.kind, $event)"
      >
        <template #trigger>{{ group.entries.length }} {{ group.label }}</template>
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
      </HoverPopover>
      <span v-else-if="Str.Equivalence(comparison.status, 'available')">0 {{ group.label }}</span>
      <span v-else-if="Str.Equivalence(group.kind, 'both')">No shared matches confirmed</span>
      <span v-else>Advisory differences unavailable</span>
    </template>
    <p class="mt-1 text-muted-foreground">
      <template v-if="!Str.Equivalence(comparison.status, 'available')">
        Coverage is incomplete; one-sided matches cannot be confirmed as exclusive.
      </template>
      <template v-else>Match differences do not establish fixes or newly introduced issues.</template>
      Counts group advisory records for the same issue.
    </p>
  </div>
</template>
