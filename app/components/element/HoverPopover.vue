<script lang="ts">
import { Boolean as Boolean_, Match } from 'effect';
import { constFalse, constTrue, constVoid } from 'effect/Function';

const acceptsHover = Match.type<string>().pipe(Match.when('touch', constFalse), Match.orElse(constTrue));

// Reka dispatches cancelable focus events synchronously; retain the native receiver.
const preventDefault = (event: Event) => event.preventDefault();
</script>

<script setup lang="ts">
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui';
import { onBeforeUnmount, ref } from 'vue';

defineProps<{ label: string }>();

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
      class="cursor-help underline decoration-dotted underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      @pointerenter="showOnHover"
      @pointerleave="scheduleClose"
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
        class="z-50 max-w-[min(480px,calc(100vw-24px))] rounded-md border border-neutral-300 bg-neutral-100 px-3 py-2 font-body text-xs leading-relaxed text-neutral-900 shadow-lg"
      >
        <slot />
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
