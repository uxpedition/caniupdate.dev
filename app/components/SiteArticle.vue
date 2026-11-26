<script setup lang="ts">
import type { VNode } from 'vue';

import UiContainer from '~/components/ui/UiContainer.vue';

defineProps<{ title: string }>();

defineSlots<{ intro?: () => VNode[]; default: () => VNode[] }>();
</script>

<template>
  <UiContainer
    as="article"
    class="max-w-[760px] py-12 text-sm leading-7 max-[700px]:py-8 [&_h2]:mt-10 [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-medium [&_h2]:tracking-tight [&_p]:my-3 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-6 [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-4 [&_a:focus-visible]:outline-2 [&_a:focus-visible]:outline-offset-4 [&_a:focus-visible]:outline-ring"
  >
    <header class="mb-10">
      <h1 class="text-3xl font-medium tracking-tight sm:text-4xl">{{ title }}</h1>
      <div v-if="$slots.intro" class="mt-4"><slot name="intro" /></div>
    </header>
    <slot />
  </UiContainer>
</template>
