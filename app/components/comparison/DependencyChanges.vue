<script setup lang="ts">
import { Equal, Number as Num, String as Str } from 'effect';
import { computed, ref } from 'vue';

import type { DeclarationChange } from '#shared/comparison/comparison.defs';
import DependencyComparisonLink from '~/components/comparison/DependencyComparisonLink.vue';
import RowViewport from '~/components/comparison/RowViewport.vue';
import HoverPopover from '~/components/element/HoverPopover.vue';

import { dependencyChangeGroups, dependencyDisclosure } from './dependencyPresentation';

const props = defineProps<{ changes: readonly DeclarationChange<{ range: string }>[] }>();

const openGroup = ref<string | null>(null);

const groups = computed(() => dependencyChangeGroups(props.changes));
</script>

<template>
  <div class="mb-4 rounded-[6px] bg-muted p-4.5 text-xs leading-[1.7] text-foreground">
    <template v-if="changes.length">
      <template v-for="(group, index) in groups" :key="group.kind">
        <span v-if="Num.isGreaterThan(index, 0)">, </span>
        <HoverPopover
          v-if="group.entries.length"
          :open="Equal.equals(openGroup, group.kind)"
          :label="`${group.label} dependencies`"
          @update:open="openGroup = dependencyDisclosure({ current: openGroup, group: group.kind, open: $event })"
        >
          <template #trigger>
            {{
              `${group.entries.length}${Num.Equivalence(index, 0) ? (Num.Equivalence(group.entries.length, 1) ? ' dependency' : ' dependencies') : ''} ${group.label}`
            }}
          </template>
          <RowViewport :count="group.entries.length" rows="li" :label="`${group.label} dependencies`">
            <ul class="space-y-1">
              <li v-for="change in group.entries" :key="change.name" class="wrap-anywhere">
                <DependencyComparisonLink
                  v-if="Str.Equivalence(group.kind, 'changed') && change.from && change.to"
                  :name="change.name"
                  :from="change.from.range"
                  :to="change.to.range"
                  @navigate="openGroup = null"
                />
                <template v-else>
                  <span class="font-medium">{{ change.name }}</span>
                  <span class="font-mono">{{
                    ` ${Str.Equivalence(group.kind, 'removed') ? change.from?.range : change.to?.range}`
                  }}</span>
                </template>
              </li>
            </ul>
          </RowViewport>
        </HoverPopover>
        <span v-else> 0<template v-if="Num.Equivalence(index, 0)"> dependencies</template> {{ group.label }} </span>
      </template>
    </template>
    <template v-else>No dependency declaration changes</template>
  </div>
</template>
