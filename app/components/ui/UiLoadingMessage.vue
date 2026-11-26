<script setup lang="ts">
import { LoaderCircle } from '@lucide/vue';
import { Primitive, type PrimitiveProps } from 'reka-ui';
import type { HTMLAttributes } from 'vue';

import { cn } from '~/utils/cn';

defineOptions({ inheritAttrs: false });

export interface UiLoadingMessageUi {
  root?: HTMLAttributes['class'];
  icon?: HTMLAttributes['class'];
  label?: HTMLAttributes['class'];
}

interface UiLoadingMessageProps {
  as?: NonNullable<PrimitiveProps['as']>;
  label: string;
  ui?: UiLoadingMessageUi;
  class?: HTMLAttributes['class'];
}

const props = withDefaults(defineProps<UiLoadingMessageProps>(), { as: 'p' });
</script>

<template>
  <Primitive
    v-bind="$attrs"
    :as="props.as"
    role="status"
    data-slot="loading-message"
    :class="cn('flex items-center gap-2 font-mono text-sm text-muted-foreground', props.ui?.root, props.class)"
  >
    <LoaderCircle
      aria-hidden="true"
      :class="cn('size-4 shrink-0 motion-safe:animate-spin motion-reduce:animate-none', props.ui?.icon)"
    />
    <span :class="props.ui?.label">{{ props.label }}</span>
  </Primitive>
</template>
