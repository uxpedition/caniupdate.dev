<script setup lang="ts">
import { cva, type VariantProps } from 'class-variance-authority';
import { Boolean as Bool } from 'effect';
import { Primitive } from 'reka-ui';
import { computed, mergeProps, type HTMLAttributes } from 'vue';

import { cn } from '~/utils/cn';

defineOptions({ inheritAttrs: false });

const inputVariants = cva(
  'flex w-full rounded-md border border-input bg-muted text-foreground shadow-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      size: { sm: 'h-8 px-2 py-1 text-xs', md: 'h-10 px-3 py-2 text-sm', lg: 'h-14 px-4 py-3 text-lg' },
      invalid: { true: 'border-destructive', false: '' },
      inset: {
        true: 'h-auto rounded-none border-0 bg-transparent p-0 font-mono shadow-none focus-visible:ring-0',
        false: '',
      },
    },
    defaultVariants: { size: 'md', invalid: false },
  },
);

type InputVariants = VariantProps<typeof inputVariants>;

export interface UiInputUi {
  root?: HTMLAttributes['class'];
}

interface UiInputProps {
  modelValue?: string;
  size?: NonNullable<InputVariants['size']>;
  invalid?: boolean;
  disabled?: boolean;
  inset?: boolean;
  /** Reka's as-child input owns value and input/composition events in this mode. */
  rekaChild?: boolean;
  ui?: UiInputUi;
  class?: HTMLAttributes['class'];
}

const props = withDefaults(defineProps<UiInputProps>(), {
  modelValue: '',
  size: 'md',
  invalid: false,
  disabled: false,
  inset: false,
  rekaChild: false,
});

const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

// Vue's native v-model directive must own text/IME input; Reka owns it in child mode.
const model = computed({ get: () => props.modelValue, set: (value: string) => emit('update:modelValue', value) });

const classes = computed(() =>
  cn(inputVariants({ size: props.size, invalid: props.invalid, inset: props.inset }), props.ui?.root, props.class),
);

const invalidAttributes = computed(() =>
  Bool.match(props.invalid, {
    onTrue: () => ({ 'aria-invalid': true }),
    onFalse: () => ({}),
  }),
);
</script>

<template>
  <Primitive
    v-if="props.rekaChild"
    v-bind="mergeProps($attrs, invalidAttributes)"
    as="input"
    data-slot="input"
    :disabled="props.disabled || undefined"
    :class="classes"
  />
  <input
    v-else
    v-model="model"
    v-bind="mergeProps($attrs, invalidAttributes)"
    data-slot="input"
    :disabled="props.disabled || undefined"
    :class="classes"
  />
</template>
