<script setup lang="ts">
import { BetweenVerticalStart } from '@lucide/vue';
import { Schema } from 'effect';
import { computed } from 'vue';

import { useRouter, useState } from '#imports';
import ComparisonForm from '~/components/comparison/ComparisonForm.vue';
import SiteFooter from '~/components/SiteFooter.vue';
import SiteWordmark from '~/components/SiteWordmark.vue';
import UiButton from '~/components/ui/UiButton.vue';
import UiContainer from '~/components/ui/UiContainer.vue';

const router = useRouter();

const comparisonEntry = useState('comparison-entry', () => 0);

const isComparisonParams = Schema.is(Schema.Struct({ packageName: Schema.String, versionPair: Schema.String }));

const isComparisonRoute = computed(() => isComparisonParams(router.currentRoute.value.params));
</script>

<template>
  <div class="flex min-h-svh flex-col bg-background font-body text-foreground">
    <nav class="w-full border-b border-b-border/55" aria-label="Site navigation">
      <UiContainer
        :width="isComparisonRoute ? 'wide' : 'content'"
        :class="isComparisonRoute ? 'py-4' : 'py-6'"
        class="flex flex-wrap items-center justify-between gap-6 text-[13px] leading-normal max-[900px]:gap-y-3 max-[700px]:gap-x-3 max-[700px]:py-5"
      >
        <Transition :appear="isComparisonRoute" name="comparison-content">
          <SiteWordmark :key="comparisonEntry" size="sm" />
        </Transition>
        <ComparisonForm
          v-if="isComparisonRoute"
          variant="header"
          class="ml-auto min-w-0 max-w-[820px] flex-1 max-[900px]:order-3 max-[900px]:ml-0 max-[900px]:basis-full max-[900px]:max-w-none"
        />
        <div v-else class="flex gap-6 text-muted-foreground max-[700px]:gap-4">
          <UiButton
            to="/"
            color="neutral"
            variant="outline"
            size="sm"
            :icon="BetweenVerticalStart"
            :ui="{ leadingIcon: 'text-primary' }"
          >
            New comparison
          </UiButton>
        </div>
      </UiContainer>
    </nav>

    <main class="flex-1">
      <slot />
    </main>
    <Transition :appear="isComparisonRoute" name="comparison-content">
      <div :key="comparisonEntry">
        <SiteFooter />
      </div>
    </Transition>
  </div>
</template>

<style>
.comparison-content-appear-active,
.comparison-content-enter-active {
  transition:
    opacity 180ms ease 120ms,
    transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1) 120ms;
}

.comparison-content-appear-from,
.comparison-content-enter-from {
  opacity: 0;
  transform: translateY(16px);
}

@media (prefers-reduced-motion: reduce) {
  .comparison-content-appear-active,
  .comparison-content-enter-active {
    transition: none !important;
  }

  .comparison-content-appear-from,
  .comparison-content-enter-from {
    opacity: 1;
    transform: none;
  }
}
</style>
