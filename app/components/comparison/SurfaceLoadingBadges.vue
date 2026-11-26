<script setup lang="ts">
import { Check, CircleHelp, TriangleAlert } from '@lucide/vue';
import { computed, ref } from 'vue';

import UiBadge from '~/components/ui/UiBadge.vue';
import UiTooltip from '~/components/ui/UiTooltip.vue';

import type { SurfaceBadge } from './packageSurfaceBadges';
import { externalTypesBadge, nextOpenSurfaceBadge } from './surfacePresentation';

const props = defineProps<{ badges: readonly SurfaceBadge[] }>();

const open = ref<string | null>(null);

const externalTypes = computed(() => externalTypesBadge(props.badges));

function updateOpen(name: string, isOpen: boolean) {
  open.value = nextOpenSurfaceBadge({ current: open.value, name, isOpen });
}
</script>

<template>
  <div v-if="badges.length">
    <span class="inline-flex flex-wrap gap-1.5">
      <UiTooltip
        v-for="badge in badges"
        :key="badge.name"
        :open="open === badge.name"
        :label="`${badge.name}: ${badge.warning ? 'latest external @types release deprecated; check this version' : badge.confidence === 'strong' ? 'strong metadata evidence' : 'possible; check further'}`"
        class="rounded"
        @update:open="updateOpen(badge.name, $event)"
      >
        <template #trigger>
          <UiBadge :color="badge.warning ? 'warning' : 'neutral'" variant="outline">
            <template #icon>
              <TriangleAlert v-if="badge.warning" />
              <Check v-else-if="badge.confidence === 'strong'" />
              <CircleHelp v-else />
            </template>
            {{ badge.name }}
          </UiBadge>
        </template>
        {{ badge.detail }}
      </UiTooltip>
    </span>
    <a
      v-if="externalTypes"
      :href="externalTypes.href"
      target="_blank"
      rel="noopener noreferrer"
      :aria-label="`${externalTypes.packageName} on npmx; version compatibility unverified (opens in a new tab)`"
      class="mt-1 block w-fit rounded font-mono text-[11px] text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >{{ externalTypes.packageName }}</a
    >
  </div>
</template>
