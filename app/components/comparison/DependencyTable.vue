<script setup lang="ts">
import { computed } from 'vue';

import type { DeclaredPackageVersion } from '#shared/comparison/comparison.defs';
import RowViewport from '~/components/comparison/RowViewport.vue';
import UiBadge from '~/components/ui/UiBadge.vue';

import { dependencyRows } from './dependencyPresentation';

const props = defineProps<{
  version: DeclaredPackageVersion;
  peers: boolean;
  side: 'from' | 'to';
}>();

const entries = computed(() => dependencyRows(props.version, props.peers));
</script>

<template>
  <div class="min-w-0 overflow-hidden rounded-lg border border-border bg-card">
    <RowViewport
      :count="entries.length"
      rows=".dependency-row"
      :label="`${side === 'from' ? 'From' : 'To'} version ${version.version} ${peers ? 'peer dependencies' : 'dependencies'}`"
    >
      <table class="w-full table-fixed border-collapse text-left text-xs leading-[1.6]">
        <caption class="sticky top-0 z-10 border-b border-border bg-card px-3 py-3 text-left">
          <span class="flex flex-wrap items-baseline justify-between gap-2">
            <span class="min-w-0 wrap-anywhere">
              <span class="text-muted-foreground">{{ side === 'from' ? 'From version' : 'To version' }}</span>
              <span class="ml-2 font-mono text-foreground">{{ version.version }}</span>
            </span>
            <span class="text-muted-foreground tabular-nums">
              {{ entries.length }} {{ entries.length === 1 ? 'dependency' : 'dependencies' }}
            </span>
          </span>
          <span class="sr-only">{{ peers ? 'Peer dependencies' : 'Runtime and optional dependencies' }}</span>
        </caption>
        <colgroup>
          <col class="w-2/5" />
          <col />
          <col class="w-24" />
        </colgroup>
        <thead class="sr-only">
          <tr>
            <th scope="col">Package</th>
            <th scope="col">Version range</th>
            <th scope="col">Optional</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in entries" :key="entry.name" class="dependency-row border-b border-border last:border-b-0">
            <th scope="row" class="px-3 py-3 align-top font-normal text-foreground wrap-anywhere">{{ entry.name }}</th>
            <td class="px-3 py-3 align-top font-mono text-foreground wrap-anywhere">{{ entry.range }}</td>
            <td class="py-3 pr-3 align-top text-right">
              <UiBadge v-if="entry.optional" class="whitespace-nowrap">Optional</UiBadge>
            </td>
          </tr>
          <tr v-if="entries.length === 0">
            <td colspan="3" class="px-3 py-3 text-muted-foreground">None declared</td>
          </tr>
        </tbody>
      </table>
    </RowViewport>
  </div>
</template>
