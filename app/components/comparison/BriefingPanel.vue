<script setup lang="ts">
import { computed } from 'vue';

import type { PackageBriefing } from '#shared/comparison/briefing/briefing.defs';
import { rateLimitMessage } from '#shared/request/rateLimit.defs';
import UiAlert from '~/components/ui/UiAlert.vue';
import UiButton from '~/components/ui/UiButton.vue';
import UiLoadingMessage from '~/components/ui/UiLoadingMessage.vue';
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
  <section class="min-w-0 pt-5" aria-label="AI briefing">
    <UiLoadingMessage v-if="props.pending" :label="pendingMessage" class="py-3 text-xs" />
    <UiAlert
      v-else-if="props.error"
      color="error"
      :description="limitedMessage ?? 'The AI briefing could not be loaded. Package facts remain available.'"
    >
      <template #actions>
        <UiButton variant="link" size="sm" class="px-0" @click="emit('retry')">Retry AI briefing</UiButton>
      </template>
    </UiAlert>
    <UiAlert v-else-if="props.briefing?.status === 'unavailable'">
      <p>{{ unavailableBriefingMessages[props.briefing.reason] }} Package facts remain available.</p>
      <template #actions>
        <UiButton variant="link" size="sm" class="px-0" @click="emit('retry')">Retry AI briefing</UiButton>
      </template>
    </UiAlert>
    <ol v-else-if="props.briefing?.status === 'available'" class="list-none p-0">
      <li
        v-for="({ bullet, citations }, index) in bullets"
        :key="index"
        class="border-b border-border py-4 last:border-0"
      >
        <div class="mb-2 flex flex-wrap gap-2 font-mono text-[0.65rem] leading-normal text-muted-foreground">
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
  </section>
</template>
