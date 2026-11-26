<script setup lang="ts">
import { X } from '@lucide/vue';
import { Function as Fn, Option, Predicate } from 'effect';
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui';
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';

import {
  branchTarget,
  conditionTrail,
  focusPreviewId,
  focusTouchEvent,
  hasBranches,
  hoverEvent,
  htmlEvent,
  isPattern,
  loadingConditions,
  loadingModes,
  loadingTarget,
  previewDetails,
  previewIdentifier,
  touchEvent,
  truthyId,
  type NativeTargetEvent,
  type PreviewProps,
} from './surfacePathPreview';

const props = defineProps<PreviewProps>();

const details = computed(() => previewDetails(props));

const previewKey = computed(() => previewIdentifier(props));

const open = ref(false);

let closeTimer: ReturnType<typeof setTimeout> | undefined;

let trigger: HTMLElement | undefined;

let restoringFocus = false;

// Vue owns reactive state and native timer handles. Clearing retains the original handle value.
const cancelClose = () => {
  clearTimeout(closeTimer);
};

const rememberTrigger = Option.match({
  onNone: Fn.constVoid,
  onSome: (event: NativeTargetEvent) => {
    trigger = event.currentTarget;
  },
});

const allowedShow = Option.liftPredicate(Predicate.not((_event: Event) => restoringFocus));

const showAllowedEvent = Option.match({
  onNone: Fn.constVoid,
  onSome: (event: Event) => {
    rememberTrigger(htmlEvent(event));
    cancelClose();
    open.value = true;
  },
});

const show = Fn.flow(allowedShow, showAllowedEvent);

// ReKa publishes aria-controls on Vue's flush. Keep exactly the native await and read afterward.
const focusPreview = async (event: KeyboardEvent) => {
  show(event);
  await nextTick();
  const id = trigger?.getAttribute('aria-controls');
  focusPreviewId(truthyId(id));
};

// Native focus synchronously re-enters show; no finalizer may reset restoringFocus on failure.
const closePreview = () => {
  open.value = false;
  restoringFocus = true;
  trigger?.focus();
  restoringFocus = false;
};

const outsidePreview = Option.liftPredicate(
  Predicate.not((key: string | null | undefined) => key === previewKey.value),
);

const closeOutsidePreview = Option.match({
  onNone: Fn.constVoid,
  onSome: (_key: string | null | undefined) => {
    open.value = false;
  },
});

// Read both focus and the reactive key in the native callback, not when scheduling it.
const closeAfterDelay = () => {
  const focusedPreview = document.activeElement?.closest('[data-surface-preview]');
  closeOutsidePreview(outsidePreview(focusedPreview?.getAttribute('data-surface-preview')));
};

const scheduleClose = () => {
  cancelClose();
  closeTimer = setTimeout(closeAfterDelay, 150);
};

const showHoveredEvent = Option.match({ onNone: Fn.constVoid, onSome: show });

const scheduleHoveredClose = Option.match({ onNone: Fn.constVoid, onSome: scheduleClose });

const showOnHover = Fn.flow(hoverEvent, showHoveredEvent);

const closeOnHoverLeave = Fn.flow(hoverEvent, scheduleHoveredClose);

const interactWithPreview = (event: PointerEvent) => {
  cancelClose();
  focusTouchEvent(touchEvent(event));
};

onBeforeUnmount(cancelClose);
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverTrigger
      type="button"
      :aria-label="`Loading details for ${props.entry.path} in ${version}`"
      aria-description="Press Arrow Down to focus and scroll the preview."
      class="cursor-help text-left font-mono text-xs underline decoration-dotted decoration-muted-foreground/60 underline-offset-4 wrap-anywhere hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      @pointerenter="showOnHover"
      @pointerleave="closeOnHoverLeave"
      @focus="show"
      @blur="scheduleClose"
      @click.capture.stop.prevent="show"
      @keydown.esc="closePreview"
      @keydown.down.prevent="focusPreview"
    >
      {{ entry.path }}
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        :data-surface-preview="previewKey"
        tabindex="-1"
        side="top"
        :side-offset="8"
        :collision-padding="12"
        :aria-label="`Loading details for ${entry.path} in ${version}`"
        class="z-50 max-h-[min(640px,var(--reka-popover-content-available-height))] w-[min(420px,calc(100vw-24px))] overflow-auto rounded-lg border border-border bg-popover p-4 font-body text-xs leading-relaxed text-popover-foreground shadow-lg"
        @open-auto-focus.prevent
        @close-auto-focus.prevent
        @escape-key-down="closePreview"
        @pointerenter="cancelClose"
        @pointerleave="closeOnHoverLeave"
        @pointerdown="interactWithPreview"
        @focusin="cancelClose"
        @focusout="scheduleClose"
      >
        <div class="mb-3 flex items-start justify-between gap-3">
          <h4 class="font-mono text-sm font-medium wrap-anywhere">{{ entry.path }}</h4>
          <button
            type="button"
            aria-label="Close loading preview"
            class="shrink-0 rounded p-1 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            @click="closePreview"
          >
            <X :size="14" aria-hidden="true" />
          </button>
        </div>
        <p v-if="isPattern(entry.kind)" class="mb-3 text-muted-foreground">
          Path pattern, not a literal import. Matching files have not been checked.
        </p>
        <p class="mb-3 border-b border-border pb-2 font-mono">{{ version }}</p>
        <section class="min-w-0">
          <div v-for="{ mode, label } in loadingModes" :key="mode" class="mb-4">
            <p class="mb-1 flex flex-wrap justify-between gap-1">
              <strong>{{ label }}</strong
              ><span class="text-muted-foreground">{{ details[mode].label }}</span>
            </p>
            <pre
              v-if="details[mode].example"
              class="mb-2 rounded bg-muted p-2 font-mono whitespace-pre-wrap wrap-anywhere"
              >{{ details[mode].example }}</pre>
            <p class="text-muted-foreground">{{ details[mode].detail }}</p>
            <ol v-if="hasBranches(details[mode].branches)" class="mt-2 space-y-1 border-l border-border pl-2">
              <li v-for="(branch, branchIndex) in details[mode].branches" :key="branchIndex" class="wrap-anywhere">
                <span class="text-muted-foreground">{{ loadingConditions(branch.conditions) }}</span
                ><br /><code>{{ loadingTarget(branch.target) }}</code>
              </li>
            </ol>
          </div>
          <strong>TypeScript types</strong>
          <ul v-if="hasBranches(details.types)" class="mt-1 space-y-1">
            <li v-for="(branch, index) in details.types" :key="index" class="wrap-anywhere">
              <span class="text-muted-foreground">{{ conditionTrail(branch.conditions) }}</span
              ><br /><code>{{ branchTarget(branch.target) }}</code>
            </li>
          </ul>
          <p v-else class="mt-1 text-muted-foreground">
            No type entry established for this path from these declarations. This does not prove types are missing.
          </p>
        </section>
        <p class="mt-3 border-t border-border pt-3 text-muted-foreground">
          Declarations only. Conditions and fallbacks are listed in package order, not resolved for your project.
        </p>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
