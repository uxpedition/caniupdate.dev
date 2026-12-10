<script setup lang="ts">
import { Plus } from '@lucide/vue';

defineProps<{ id: string; title: string; description: string; open: boolean }>();

defineEmits<{ toggle: [] }>();
</script>

<template>
  <section :id="id" class="scroll-mt-6 border-b border-border">
    <h3>
      <button
        type="button"
        :aria-expanded="open"
        :aria-controls="`details-${id}`"
        :aria-labelledby="`${id}-title`"
        :aria-describedby="`${id}-description`"
        class="flex min-h-13 w-full cursor-pointer items-center justify-between gap-4 py-3 text-left text-[13px] font-normal focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        @click="$emit('toggle')"
      >
        <span class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          <span :id="`${id}-title`">{{ title }}</span>
          <span :id="`${id}-description`" class="text-muted-foreground">{{ description }}</span>
        </span>
        <Plus
          :size="16"
          aria-hidden="true"
          class="shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none"
          :class="{ 'rotate-45': open }"
        />
      </button>
    </h3>
    <div :id="`details-${id}`" v-show="open" class="min-w-0 pt-4 pb-7">
      <slot />
    </div>
  </section>
</template>
