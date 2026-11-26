<script setup lang="ts">
import { TooltipContent, TooltipPortal, TooltipProvider, TooltipRoot, TooltipTrigger } from 'reka-ui';
import type { HTMLAttributes, VNode } from 'vue';

import { cn } from '~/utils/cn';

defineOptions({ inheritAttrs: false });

export interface UiTooltipUi {
  trigger?: HTMLAttributes['class'];
  content?: HTMLAttributes['class'];
}

const props = defineProps<{ label: string; ui?: UiTooltipUi; class?: HTMLAttributes['class'] }>();

const open = defineModel<boolean>('open', { default: false });

defineSlots<{ trigger: () => VNode[]; default: () => VNode[] }>();
</script>

<template>
  <TooltipProvider :delay-duration="200">
    <TooltipRoot v-model:open="open" disable-closing-trigger>
      <TooltipTrigger
        v-bind="$attrs"
        type="button"
        :aria-label="props.label"
        :class="
          cn(
            'inline-flex cursor-help items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
            props.ui?.trigger,
            props.class,
          )
        "
        @click="open = true"
      >
        <slot name="trigger" />
      </TooltipTrigger>
      <TooltipPortal>
        <TooltipContent
          side="top"
          :side-offset="6"
          :collision-padding="12"
          :class="
            cn(
              'z-50 max-w-[min(320px,calc(100vw-24px))] rounded-md border border-border bg-popover px-3 py-2 font-body text-xs leading-relaxed wrap-anywhere text-popover-foreground shadow-lg',
              props.ui?.content,
            )
          "
        >
          <slot />
        </TooltipContent>
      </TooltipPortal>
    </TooltipRoot>
  </TooltipProvider>
</template>
