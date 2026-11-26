<script setup lang="ts">
import { Array as Arr, String as Str } from 'effect';
import { computed, useId, type HTMLAttributes, type VNode } from 'vue';

import { cn } from '~/utils/cn';

defineOptions({ inheritAttrs: false });

export interface UiFormFieldUi {
  root?: HTMLAttributes['class'];
  field?: HTMLAttributes['class'];
  label?: HTMLAttributes['class'];
  help?: HTMLAttributes['class'];
  error?: HTMLAttributes['class'];
}

interface UiFormFieldProps {
  id?: string;
  label: string;
  help?: string;
  error?: string | undefined;
  hideLabel?: boolean;
  inset?: boolean;
  size?: 'md' | 'lg';
  ui?: UiFormFieldUi;
  class?: HTMLAttributes['class'];
}

const props = withDefaults(defineProps<UiFormFieldProps>(), { hideLabel: false, inset: false, size: 'md' });

const generatedId = useId();

const controlId = computed(() => props.id ?? generatedId);

const helpId = computed(() => `${controlId.value}-help`);

const errorId = computed(() => `${controlId.value}-error`);

const describedBy = computed(() => {
  const ids = Arr.filter([props.help ? helpId.value : '', props.error ? errorId.value : ''], Str.isNonEmpty);

  return Arr.isReadonlyArrayEmpty(ids) ? undefined : Arr.join(ids, ' ');
});

const control = computed(() => ({
  id: controlId.value,
  'aria-describedby': describedBy.value,
  'aria-invalid': props.error ? true : undefined,
}));

defineSlots<{
  default: (props: {
    control: { id: string; 'aria-describedby': string | undefined; 'aria-invalid': boolean | undefined };
  }) => VNode[];
  error?: () => VNode[];
}>();
</script>

<template>
  <div v-bind="$attrs" :class="cn('min-w-0', props.inset ? 'bg-card' : 'space-y-2', props.ui?.root, props.class)">
    <div
      :class="
        cn(
          !props.inset && 'space-y-2',
          props.inset &&
            'relative min-w-0 rounded-[inherit] bg-card after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:border-4 after:border-card after:opacity-0 after:shadow-[inset_0_0_0_2px_var(--ring)] after:transition-opacity after:duration-150 after:content-[\'\'] focus-within:after:opacity-100 motion-reduce:after:transition-none',
          props.inset && (props.size === 'lg' ? 'px-5 py-4 sm:px-6' : 'px-3 py-2'),
          props.ui?.field,
        )
      "
    >
      <label
        :for="controlId"
        :class="
          cn(
            props.hideLabel
              ? 'sr-only'
              : props.inset
                ? 'block text-xs text-muted-foreground'
                : 'block text-xs font-medium uppercase tracking-wide text-muted-foreground',
            props.ui?.label,
          )
        "
        >{{ props.label }}</label
      >
      <div :class="props.inset ? 'mt-2 min-w-0' : undefined"><slot :control="control" /></div>
    </div>
    <p v-if="props.help" :id="helpId" :class="cn('text-sm text-muted-foreground', props.ui?.help)">{{ props.help }}</p>
    <p
      v-if="props.error"
      :id="errorId"
      :class="cn('text-sm text-destructive', props.inset && 'rounded-b-[inherit]', props.ui?.error)"
      aria-live="polite"
    >
      {{ props.error }} <slot name="error" />
    </p>
  </div>
</template>
