<script setup lang="ts">
import { LoaderCircle } from '@lucide/vue';
import { cva, type VariantProps } from 'class-variance-authority';
import { Boolean as Bool, Predicate } from 'effect';
import { Primitive } from 'reka-ui';
import { computed, mergeProps, type Component, type HTMLAttributes, type VNode } from 'vue';
import type { RouteLocationRaw } from 'vue-router';

import { NuxtLink } from '#components';
import { cn } from '~/utils/cn';

defineOptions({ inheritAttrs: false });

const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-md font-body font-medium whitespace-nowrap outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-ring data-disabled:cursor-not-allowed data-disabled:opacity-50 motion-reduce:transition-none',
  {
    variants: {
      color: {
        primary: '[--button-color:var(--primary)] [--button-foreground:var(--primary-foreground)]',
        neutral: '[--button-color:var(--foreground)] [--button-foreground:var(--background)]',
      },
      variant: {
        solid: 'bg-(--button-color) text-(--button-foreground) hover:bg-(--button-color)/90',
        outline: 'border border-(--button-color)/40 text-(--button-color) hover:bg-(--button-color)/10',
        ghost: 'text-(--button-color) hover:bg-(--button-color)/10',
        link: 'text-(--button-color) underline decoration-current/50 underline-offset-4 hover:decoration-current',
      },
      size: {
        sm: 'min-h-8 gap-1.5 px-3 py-1.5 text-xs',
        md: 'min-h-10 px-4 py-2 text-sm',
        lg: 'min-h-12 px-5 py-3 text-base',
      },
      iconOnly: { true: 'aspect-square', false: '' },
    },
    compoundVariants: [
      { size: 'sm', iconOnly: true, class: 'size-8 p-0' },
      { size: 'md', iconOnly: true, class: 'size-10 p-0' },
      { size: 'lg', iconOnly: true, class: 'size-12 p-0' },
    ],
    defaultVariants: { color: 'primary', variant: 'solid', size: 'md', iconOnly: false },
  },
);

type ButtonVariants = VariantProps<typeof buttonVariants>;

type ButtonType = 'button' | 'submit' | 'reset';

export interface UiButtonUi {
  root?: HTMLAttributes['class'];
  leadingIcon?: HTMLAttributes['class'];
  label?: HTMLAttributes['class'];
  trailingIcon?: HTMLAttributes['class'];
}

interface ButtonStyleProps {
  color?: NonNullable<ButtonVariants['color']>;
  variant?: NonNullable<ButtonVariants['variant']>;
  size?: NonNullable<ButtonVariants['size']>;
  iconOnly?: boolean;
  icon?: Component;
  trailingIcon?: Component;
  loading?: boolean;
  disabled?: boolean;
  ui?: UiButtonUi;
  class?: HTMLAttributes['class'];
}

type ButtonDestination =
  | { type?: ButtonType; to?: never; href?: never }
  | { to: RouteLocationRaw; type?: never; href?: never }
  | { href: string; type?: never; to?: never };

type UiButtonProps = ButtonStyleProps & ButtonDestination;

const props = withDefaults(defineProps<UiButtonProps>(), {
  color: 'primary',
  variant: 'solid',
  size: 'md',
  iconOnly: false,
  loading: false,
  disabled: false,
});

defineSlots<{
  default?: () => VNode[];
  leadingIcon?: (props: { class: HTMLAttributes['class'] }) => VNode[];
  trailingIcon?: (props: { class: HTMLAttributes['class'] }) => VNode[];
}>();

const isDisabled = computed(() => Bool.or(props.loading, props.disabled));

const isNavigation = computed(() => Bool.or(Predicate.isNotUndefined(props.to), Predicate.isNotUndefined(props.href)));

const routeRoot = Bool.match({ onTrue: () => 'a', onFalse: () => NuxtLink });

const nativeRoot = Bool.match({ onTrue: () => 'a', onFalse: () => 'button' });

const root = computed(() =>
  Bool.match(Predicate.isNotUndefined(props.to), {
    onTrue: () => routeRoot(isDisabled.value),
    onFalse: () => nativeRoot(Predicate.isNotUndefined(props.href)),
  }),
);

// Primitive must receive button attributes only on a button. Disabled links keep their
// link role but lose their destination, including context-menu and modified activation.
const controlAttributes = computed(() =>
  Bool.match(isNavigation.value, {
    onTrue: () =>
      Bool.match(isDisabled.value, {
        onTrue: () => ({ role: 'link', 'aria-disabled': true, tabindex: -1 }),
        onFalse: () => ({ to: props.to, href: props.href }),
      }),
    onFalse: () => ({ type: props.type ?? 'button', disabled: isDisabled.value }),
  }),
);

const loadingIconClass = Bool.match({
  onTrue: () => 'motion-safe:animate-spin motion-reduce:animate-none',
  onFalse: () => undefined,
});

const leadingIconClass = computed(() =>
  cn('size-4 shrink-0 text-current', loadingIconClass(props.loading), props.ui?.leadingIcon),
);

const trailingIconClass = computed(() => cn('size-4 shrink-0 text-current', props.ui?.trailingIcon));

const stopActivation = (event: MouseEvent) => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

const ignoreActivation = () => undefined;

const activationHandler = Bool.match({ onTrue: () => stopActivation, onFalse: () => ignoreActivation });

// Capture is synchronous so disabled state wins over native/RouterLink and caller handlers.
const guardActivation = (event: MouseEvent) => activationHandler(isDisabled.value)(event);
</script>

<template>
  <Primitive
    v-bind="mergeProps($attrs, controlAttributes)"
    :as="root"
    :aria-busy="props.loading || undefined"
    :data-disabled="isDisabled || undefined"
    data-slot="button"
    :class="
      cn(
        buttonVariants({
          color: props.color,
          variant: props.variant,
          size: props.size,
          iconOnly: props.iconOnly,
        }),
        props.ui?.root,
        props.class,
      )
    "
    @click.capture="guardActivation"
    @auxclick.capture="guardActivation"
  >
    <LoaderCircle v-if="props.loading" aria-hidden="true" :class="leadingIconClass" />
    <slot v-else name="leadingIcon" :class="leadingIconClass">
      <component v-if="props.icon" :is="props.icon" aria-hidden="true" :class="leadingIconClass" />
    </slot>
    <span v-if="$slots.default" :class="cn('min-w-0', props.ui?.label)"><slot /></span>
    <slot name="trailingIcon" :class="trailingIconClass">
      <component v-if="props.trailingIcon" :is="props.trailingIcon" aria-hidden="true" :class="trailingIconClass" />
    </slot>
  </Primitive>
</template>
