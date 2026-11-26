<script setup lang="ts">
import { cva, type VariantProps } from 'class-variance-authority';
import type { Component, HTMLAttributes, VNode } from 'vue';

import { cn } from '~/utils/cn';

defineOptions({ inheritAttrs: false });

const alertVariants = cva('flex min-w-0 gap-3 rounded-lg border p-4 text-sm leading-relaxed', {
  variants: {
    color: {
      neutral: 'border-border bg-card text-foreground',
      warning: 'border-warning/30 bg-warning-surface text-warning',
      error: 'border-destructive/30 bg-destructive-surface text-destructive',
    },
  },
  defaultVariants: { color: 'neutral' },
});

type AlertVariants = VariantProps<typeof alertVariants>;

export interface UiAlertUi {
  root?: HTMLAttributes['class'];
  icon?: HTMLAttributes['class'];
  body?: HTMLAttributes['class'];
  title?: HTMLAttributes['class'];
  description?: HTMLAttributes['class'];
  actions?: HTMLAttributes['class'];
}

interface UiAlertProps {
  color?: NonNullable<AlertVariants['color']>;
  role?: 'status' | 'alert';
  title?: string;
  description?: string;
  icon?: Component;
  ui?: UiAlertUi;
  class?: HTMLAttributes['class'];
}

const props = withDefaults(defineProps<UiAlertProps>(), { color: 'neutral', role: 'status' });

defineSlots<{
  title?: (props: { class: HTMLAttributes['class'] }) => VNode[];
  description?: (props: { class: HTMLAttributes['class'] }) => VNode[];
  default?: () => VNode[];
  actions?: () => VNode[];
}>();
</script>

<template>
  <div
    v-bind="$attrs"
    :role="props.role"
    data-slot="alert"
    :class="cn(alertVariants({ color: props.color }), props.ui?.root, props.class)"
  >
    <component
      v-if="props.icon"
      :is="props.icon"
      aria-hidden="true"
      :class="cn('mt-0.5 size-4 shrink-0', props.ui?.icon)"
    />
    <div :class="cn('min-w-0 flex-1 space-y-2 wrap-anywhere', props.ui?.body)">
      <slot v-if="props.title || $slots.title" name="title" :class="cn('font-semibold', props.ui?.title)">
        <p :class="cn('font-semibold', props.ui?.title)">{{ props.title }}</p>
      </slot>
      <slot v-if="props.description || $slots.description" name="description" :class="props.ui?.description">
        <p :class="props.ui?.description">{{ props.description }}</p>
      </slot>
      <slot />
      <div v-if="$slots.actions" :class="cn('flex flex-wrap items-center gap-3 pt-1', props.ui?.actions)">
        <slot name="actions" />
      </div>
    </div>
  </div>
</template>
