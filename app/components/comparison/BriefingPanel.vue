<script setup lang="ts">
import { computed } from 'vue';

import type { PackageBriefing } from '#shared/comparison/briefing/briefing.defs';
import { rateLimitMessage } from '#shared/request/rateLimit.defs';
import type { BriefingStatus } from '~/composables/briefingSubscription';

import { briefingBullets, pendingBriefingMessage, unavailableBriefingMessages } from './briefingPresentation';

const props = defineProps<{
  briefing: PackageBriefing | undefined;
  pending: boolean;
  status?: BriefingStatus | undefined;
  error: unknown;
}>();

const emit = defineEmits<{ retry: [] }>();

const limitedMessage = computed(() => rateLimitMessage(props.error));

const pendingMessage = computed(() => pendingBriefingMessage(props.status));

const bullets = computed(() => briefingBullets(props.briefing));
</script>

<template>
  <section class="min-w-0 pt-4.5" aria-label="AI briefing">
    <p v-if="props.pending" class="py-4 text-xs leading-[1.7] text-muted-foreground" role="status">
      {{ pendingMessage }}
    </p>
    <p v-else-if="props.error" class="py-4 text-xs leading-[1.7] text-muted-foreground" role="status">
      {{ limitedMessage ?? 'The AI briefing could not be loaded. Package facts remain available.' }}
    </p>
    <p
      v-else-if="props.briefing?.status === 'unavailable'"
      class="py-4 text-xs leading-[1.7] text-muted-foreground"
      role="status"
    >
      {{ unavailableBriefingMessages[props.briefing.reason] }} Package facts remain available.
    </p>
    <ol v-else-if="props.briefing?.status === 'available'" class="list-none p-0">
      <li v-for="({ bullet, citations }, index) in bullets" :key="index" class="py-2.5">
        <div class="mb-1.5 flex gap-2 font-mono text-[0.65rem] leading-[1.5] text-muted-foreground">
          <span>{{ bullet.kind }}</span
          ><span class="border-l border-border pl-2">{{ bullet.basis }}</span>
        </div>
        <p class="text-sm leading-[1.8] wrap-anywhere">{{ bullet.text }}</p>
        <div class="flex flex-wrap gap-2 font-mono text-xs leading-[1.5]">
          <a
            v-for="citation in citations"
            :key="citation.number"
            :href="`#${citation.anchorId}`"
            :aria-label="`Jump to ${citation.label}`"
            class="text-primary underline underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-ring"
            >[{{ citation.number }}]</a
          >
        </div>
      </li>
    </ol>
    <p v-else class="py-4 text-xs leading-[1.7] text-muted-foreground" role="status">Waiting for comparison data.</p>
    <button
      v-if="!props.pending && (props.error || props.briefing?.status === 'unavailable')"
      type="button"
      class="text-xs text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      @click="emit('retry')"
    >
      Retry AI briefing
    </button>
  </section>
</template>
