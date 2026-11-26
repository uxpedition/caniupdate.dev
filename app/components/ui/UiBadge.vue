<script setup lang="ts">
import { cva, type VariantProps } from 'class-variance-authority';
import type { Component, HTMLAttributes, VNode } from 'vue';

import { cn } from '~/utils/cn';

defineOptions({ inheritAttrs: false });

const badgeVariants = cva('inline-flex max-w-full items-center gap-1 rounded border font-medium leading-normal', {
  variants: {
    color: {
      neutral: 'border-border text-foreground',
      change: 'border-change/35 text-change',
      warning: 'border-warning/35 text-warning',
    },
    variant: { soft: '', outline: 'bg-transparent' },
    size: { sm: 'px-1.5 py-0.5 text-[10px]', md: 'px-2 py-1 text-xs' },
  },
  compoundVariants: [
    { color: 'neutral', variant: 'soft', class: 'bg-muted' },
    { color: 'change', variant: 'soft', class: 'bg-change/10' },
    { color: 'warning', variant: 'soft', class: 'bg-warning-surface' },
  ],
  defaultVariants: { color: 'neutral', variant: 'soft', size: 'sm' },
});

type BadgeVariants = VariantProps<typeof badgeVariants>;

export interface UiBadgeUi {
  root?: HTMLAttributes['class'];
  icon?: HTMLAttributes['class'];
  label?: HTMLAttributes['class'];
}

interface UiBadgeProps {
  color?: NonNullable<BadgeVariants['color']>;
  variant?: NonNullable<BadgeVariants['variant']>;
  size?: NonNullable<BadgeVariants['size']>;
  icon?: Component;
  ui?: UiBadgeUi;
  class?: HTMLAttributes['class'];
}

const props = withDefaults(defineProps<UiBadgeProps>(), { color: 'neutral', variant: 'soft', size: 'sm' });

defineSlots<{ default: () => VNode[]; icon?: () => VNode[] }>();
</script>

<template>
  <span
    v-bind="$attrs"
    data-slot="badge"
    :class="
      cn(badgeVariants({ color: props.color, variant: props.variant, size: props.size }), props.ui?.root, props.class)
    "
  >
    <span
      v-if="$slots.icon"
      aria-hidden="true"
      :class="cn('inline-flex size-3 shrink-0 [&_svg]:size-full', props.ui?.icon)"
    >
      <slot name="icon" />
    </span>
    <component
      v-else-if="props.icon"
      :is="props.icon"
      aria-hidden="true"
      :class="cn('size-3 shrink-0', props.ui?.icon)"
    />
    <span :class="cn('min-w-0 wrap-anywhere', props.ui?.label)"><slot /></span>
  </span>
</template>
