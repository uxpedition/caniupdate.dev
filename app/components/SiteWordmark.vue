<script setup lang="ts">
import { cva } from 'class-variance-authority';
import { computed, type HTMLAttributes } from 'vue';

import { cn } from '~/utils/cn';

defineOptions({ inheritAttrs: false });

const wordmarkVariants = cva(
  'inline-flex shrink-0 items-baseline font-semibold tracking-tight outline-offset-4 transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none',
  {
    variants: { size: { sm: 'font-mono text-xs', md: 'text-lg' } },
    defaultVariants: { size: 'md' },
  },
);

const props = withDefaults(defineProps<{ size?: 'sm' | 'md'; class?: HTMLAttributes['class'] }>(), { size: 'md' });

const classes = computed(() => cn(wordmarkVariants({ size: props.size }), props.class));
</script>

<template>
  <NuxtLink v-bind="$attrs" to="/" aria-label="Can I update? Home" :class="classes"
    >can i update<span class="text-primary" aria-hidden="true">?</span></NuxtLink
  >
</template>
