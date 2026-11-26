<script setup lang="ts">
import { cva, type VariantProps } from 'class-variance-authority';
import { Primitive, type PrimitiveProps } from 'reka-ui';
import { computed, type HTMLAttributes } from 'vue';

import { cn } from '~/utils/cn';

defineOptions({ inheritAttrs: false });

const containerVariants = cva('mx-auto w-full', {
  variants: {
    width: {
      content: 'max-w-[1040px] px-5 min-[701px]:px-10',
      wide: 'max-w-7xl px-5 sm:px-10 lg:px-16',
    },
  },
  defaultVariants: { width: 'content' },
});

export type UiContainerWidth = NonNullable<VariantProps<typeof containerVariants>['width']>;

const props = withDefaults(
  defineProps<{
    as?: PrimitiveProps['as'];
    width?: UiContainerWidth;
    class?: HTMLAttributes['class'];
  }>(),
  { as: 'div', width: 'content' },
);

// CVA/cn produce Vue's synchronous native class binding; no layout or remote state is mirrored here.
const classes = computed(() => cn(containerVariants({ width: props.width }), props.class));
</script>

<template>
  <Primitive v-bind="$attrs" :as="props.as" :class="classes"><slot /></Primitive>
</template>
