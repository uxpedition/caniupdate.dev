<script setup lang="ts">
import { computed } from 'vue';

import RowViewport from '~/components/comparison/RowViewport.vue';

import type { SurfaceComparison } from './packageSurface.defs';
import SurfacePathPreview from './SurfacePathPreview.vue';
import { surfaceVersionNodes } from './surfaceVersionPresentation';

const props = defineProps<{ surface: SurfaceComparison; side: 'from' | 'to' }>();

const version = computed(() => props.surface[props.side]);

const nodes = computed(() => surfaceVersionNodes(props.surface, props.side));
</script>

<template>
  <div class="min-w-0 overflow-hidden rounded-lg border border-border bg-card" :data-surface-version="side">
    <RowViewport :count="nodes.length" rows=".surface-path" :label="`Import paths for ${version.version}`">
      <h4
        class="sticky top-0 z-10 flex flex-wrap items-baseline justify-between gap-2 border-b border-border bg-card px-3 py-3 text-xs leading-relaxed font-normal"
      >
        <span class="min-w-0 wrap-anywhere">
          <span class="text-muted-foreground">{{ side === 'from' ? 'From version' : 'To version' }}</span>
          <span class="ml-2 font-mono text-foreground">{{ version.version }}</span>
        </span>
        <span class="text-muted-foreground tabular-nums"
          >{{
            version.exportCount === null
              ? 'Paths not listed'
              : `${version.exportCount} ${version.exportCount === 1 ? 'path' : 'paths'} exported`
          }}<template v-if="version.patternCount">
            · {{ version.patternCount }} {{ version.patternCount === 1 ? 'pattern' : 'patterns' }}</template
          ></span
        >
        <slot name="badges" />
      </h4>
      <ul v-if="nodes.length" :aria-label="`Import paths for ${version.version}`">
        <li v-for="node in nodes" :key="node.entry.key" class="surface-path relative px-3 py-3 text-xs leading-relaxed">
          <span
            v-for="branch in node.branches"
            :key="branch.level"
            aria-hidden="true"
            class="pointer-events-none absolute top-0 bottom-0 w-3"
            :style="{ insetInlineStart: `${20 + (branch.level - 1) * 20}px` }"
          >
            <span
              v-if="!branch.last || branch.level === node.entry.depth"
              class="absolute top-0 border-l border-muted-foreground/45"
              :class="branch.last ? 'h-1/2' : 'h-full'"
            />
            <span
              v-if="branch.level === node.entry.depth"
              class="absolute top-1/2 w-3 border-t border-muted-foreground/45"
            />
          </span>
          <span
            v-if="node.hasChildren"
            aria-hidden="true"
            class="pointer-events-none absolute top-[calc(50%+10px)] bottom-0 border-l border-muted-foreground/45"
            :style="{ insetInlineStart: `${20 + node.entry.depth * 20}px` }"
          />
          <div class="flex items-baseline gap-2" :style="{ paddingInlineStart: `${node.entry.depth * 20}px` }">
            <span v-if="node.group" class="font-mono text-muted-foreground wrap-anywhere"
              >{{ node.entry.path }}/ <span class="font-body text-[10px]">folder</span></span
            >
            <SurfacePathPreview v-else :entry="node.entry" :side="side" :version="version.version" />
            <span v-if="node.change" class="ml-auto shrink-0 text-[10px] text-change">{{ node.change }}</span>
            <span
              v-else-if="node.entry[side].label === 'Blocked'"
              class="ml-auto shrink-0 text-[10px] text-muted-foreground"
              >Blocked</span
            >
          </div>
        </li>
      </ul>
      <p v-else class="px-3 py-3 text-xs text-muted-foreground">No exported paths declared.</p>
    </RowViewport>
    <p
      v-if="version.exportCount === null"
      class="border-t border-border px-3 py-3 text-xs leading-relaxed text-muted-foreground"
    >
      The export list is absent or incomplete. The package entry is shown where known; other import paths may still
      work.
    </p>
  </div>
</template>
