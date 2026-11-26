<script lang="ts">
import { Boolean as Boolean_, Match } from 'effect';
import { constFalse, constTrue, constVoid } from 'effect/Function';
import type { HTMLAttributes } from 'vue';

export interface UiPopoverUi {
  trigger?: HTMLAttributes['class'];
  content?: HTMLAttributes['class'];
}

const acceptsHover = Match.type<string>().pipe(Match.when('touch', constFalse), Match.orElse(constTrue));

// Reka dispatches cancelable focus events synchronously; retain the native receiver.
const preventDefault = (event: Event) => event.preventDefault();
</script>

<script setup lang="ts">
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui';
import { onBeforeUnmount, ref, type VNode } from 'vue';

import { cn } from '~/utils/cn';

defineOptions({ inheritAttrs: false });

const props = defineProps<{ label: string; ui?: UiPopoverUi; class?: HTMLAttributes['class'] }>();

defineSlots<{ trigger: () => VNode[]; default: () => VNode[] }>();

const open = defineModel<boolean>('open', { required: true });

const openedByHover = ref(false);

let closeTimer: ReturnType<typeof setTimeout> | undefined;

// Vue's model setter emits synchronously. Keep model/ref writes here, not in a second store.
const openFromHover = Boolean_.match({
  onTrue: constVoid,
  onFalse: () => {
    openedByHover.value = true;
    open.value = true;
  },
});

const cancelClose = () => {
  // Keep the native handle API: cancellation and reset happen before any transition.
  clearTimeout(closeTimer);
  closeTimer = undefined;
};

const enterHover = Boolean_.match({
  onFalse: constVoid,
  onTrue: () => {
    cancelClose();
    openFromHover(open.value);
  },
});

const showOnHover = (event: PointerEvent) => enterHover(acceptsHover(event.pointerType));

// Reka 2.10.5 toggles unconditionally in its trigger's bubble-phase click handler.
// Capture the first click on a hover-open panel before that handler can close it.
const persistHoverOpen = (event: MouseEvent) => {
  if (openedByHover.value && open.value) {
    event.stopPropagation();
    cancelClose();
    openedByHover.value = false;
  }
};

const setOpen = (value: boolean) => {
  cancelClose();
  openedByHover.value = false;
  open.value = value;
};

// Native timers preserve the owned handle and exact 150 ms callback dispatch.
const closeAfterHover = () => {
  open.value = false;
  closeTimer = undefined;
};

const scheduleHoverClose = Boolean_.match({
  onFalse: constVoid,
  onTrue: () => {
    closeTimer = setTimeout(closeAfterHover, 150);
  },
});

const scheduleClose = () => {
  cancelClose();
  scheduleHoverClose(openedByHover.value);
};

const preventHoverAutoFocus = Match.type<Event>().pipe(
  Match.when((_event: Event) => openedByHover.value, preventDefault),
  Match.orElse(constVoid),
);

onBeforeUnmount(cancelClose);
</script>

<template>
  <PopoverRoot :open="open" @update:open="setOpen">
    <PopoverTrigger
      type="button"
      v-bind="$attrs"
      :class="
        cn(
          'cursor-help underline decoration-dotted underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          props.ui?.trigger,
          props.class,
        )
      "
      @pointerenter="showOnHover"
      @pointerleave="scheduleClose"
      @click.capture="persistHoverOpen"
    >
      <slot name="trigger" />
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        side="top"
        :side-offset="6"
        :collision-padding="12"
        :aria-label="label"
        @open-auto-focus="preventHoverAutoFocus"
        @close-auto-focus="preventHoverAutoFocus"
        @pointerenter="cancelClose"
        @pointerleave="scheduleClose"
        @focusin="
          openedByHover = false;
          cancelClose();
        "
        :class="
          cn(
            'z-50 max-w-[min(480px,calc(100vw-24px))] rounded-md border border-border bg-popover px-3 py-2 font-body text-xs leading-relaxed text-popover-foreground shadow-lg',
            props.ui?.content,
          )
        "
      >
        <slot />
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
