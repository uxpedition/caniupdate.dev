<script setup lang="ts">
import { Boolean as Bool, Number as Num, Option, Predicate } from 'effect';
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { RouteLocationNormalized } from 'vue-router';

import { navigateTo, useNuxtApp, useRouter } from '#imports';
import { rateLimitMessage } from '#shared/request/rateLimit.defs';
import { comparisonTelemetryAttributes } from '#shared/telemetry/telemetryComparison';
import Button from '~/components/element/Button.vue';
import Combobox from '~/components/form/Combobox.vue';
import Select from '~/components/form/Select.vue';
import {
  comparisonPath,
  resetComparisonFormDraft,
  type ComparisonFormRelocation,
} from '~/composables/comparisonFormState';
import { reportComparisonNavigation } from '~/composables/flowTelemetry';
import { useComparisonForm } from '~/composables/useComparisonForm';

import {
  formBounds,
  isComparisonParams,
  isTransformTransition,
  motionAllowed,
  navigationOutcome,
  relocationTransform,
  type ComparisonSubmission,
} from './comparisonFormWorkflow';

const props = defineProps<{ variant: 'home' | 'header' }>();

const {
  draft,
  error,
  retrySearch,
  metadataRateLimitMessage,
  retryMetadata,
  isError,
  isFetching,
  packageMetadata,
  packageOptions,
  toVersionOptions,
  versionOptions,
  versionSearch,
  versionSelectDisabled,
  versionPlaceholder,
  selectedFromVersion,
  selectedToVersion,
  canCompare,
  isSubmitting,
  relocation,
  relocationSequence,
} = useComparisonForm();

const router = useRouter();

const telemetry = import.meta.client ? useNuxtApp().$telemetry : undefined;

const formElement = ref<HTMLFormElement | null>(null);

const versionSelectAnchor = ref<HTMLElement | null>(null);

let animationFrame: number | undefined;

let animationTimer: number | undefined;

let removeFormNavigationGuard: (() => void) | undefined;

// DOM methods retain their receiver and order; Vue owns handles, with no new runtime or catch boundary.
const clearFormAnimation = () => {
  Option.match(Option.fromNullOr(formElement.value), {
    onNone: () => undefined,
    onSome: (element) => {
      element.removeEventListener('transitionend', onFormTransition);
      element.classList.remove('comparison-form--moving');
      element.style.removeProperty('transition');
      element.style.removeProperty('transform');
      element.style.removeProperty('transform-origin');
      element.style.removeProperty('will-change');
    },
  });
  Option.match(Option.fromUndefinedOr(animationFrame), {
    onNone: () => undefined,
    onSome: (frame) => {
      window.cancelAnimationFrame(frame);
      animationFrame = undefined;
    },
  });
  Option.match(Option.fromUndefinedOr(animationTimer), {
    onNone: () => undefined,
    onSome: (timer) => {
      window.clearTimeout(timer);
      animationTimer = undefined;
    },
  });
};

const matchesFormTransform = Predicate.and(isTransformTransition, (event) => event.target === formElement.value);

const finishFormAnimation = Bool.match({ onTrue: clearFormAnimation, onFalse: () => undefined });

const onFormTransition = (event: TransitionEvent) => finishFormAnimation(matchesFormTransform(event));

const getFormBounds = () => formBounds(formElement.value?.getBoundingClientRect());

const readyToSubmit = Option.liftPredicate(
  Predicate.and(
    () => canCompare.value,
    () => !isSubmitting.value,
  ),
);

const createSubmission = (): ComparisonSubmission | null =>
  Option.gen(function* () {
    yield* readyToSubmit(undefined);

    // Preserve getter order: capture all three before validating nulls.
    const packageName = draft.value.selectedPackage;

    const fromVersion = selectedFromVersion.value;

    const toVersion = selectedToVersion.value;

    const selectedPackage = yield* Option.fromNullOr(packageName);

    const selectedFrom = yield* Option.fromNullOr(fromVersion);

    const selectedTo = yield* Option.fromNullOr(toVersion);

    return {
      id: (relocationSequence.value = Num.increment(relocationSequence.value)),
      targetPath: comparisonPath({ packageName: selectedPackage, fromVersion: selectedFrom, toVersion: selectedTo }),
      source: Bool.match(props.variant === 'home', { onTrue: getFormBounds, onFalse: () => null }),
      identity: Bool.match(packageMetadata.value?.name === selectedPackage, {
        onTrue: () =>
          comparisonTelemetryAttributes({ packageName: selectedPackage, from: selectedFrom, to: selectedTo }),
        onFalse: () => ({}),
      }),
    };
  }).pipe(Option.getOrNull);

const clearRelocation = (submissionId: number) =>
  Option.match(Option.fromNullOr(relocation.value).pipe(Option.filter((pending) => pending.id === submissionId)), {
    onNone: () => undefined,
    onSome: () => {
      relocation.value = null;
    },
  });

const storeRelocation = ({ id, targetPath, source }: ComparisonSubmission) =>
  Option.match(Option.fromNullOr(source), {
    onNone: () => undefined,
    onSome: (bounds) => {
      relocation.value = { id, targetPath, source: bounds };
    },
  });

const completeSubmission = ({ id, targetPath }: ComparisonSubmission) =>
  Bool.match(router.currentRoute.value.path === targetPath, {
    onTrue: () => resetComparisonFormDraft(draft.value),
    onFalse: () => clearRelocation(id),
  });

// Nuxt navigateTo reads context synchronously (composables/router.js:104–183). Keep its single native await
// and original catch: an Effect promise runtime would change callback phases and could wrap thrown identity.
const navigateSubmission = async (submission: ComparisonSubmission) => {
  try {
    const navigation = await navigateTo(submission.targetPath);

    completeSubmission(submission);
    reportComparisonNavigation(telemetry, navigationOutcome(navigation), submission.identity);
  } catch (cause) {
    clearRelocation(submission.id);
    reportComparisonNavigation(telemetry, { outcome: 'failure', reason: 'navigation' }, submission.identity);
    throw cause;
  }
};

const submitWhenReady = Option.match({
  onNone: (): ComparisonSubmission | null => {
    reportComparisonNavigation(telemetry, { outcome: 'failure', reason: 'invalid-input' });

    return null;
  },
  onSome: (submission: ComparisonSubmission) => submission,
});

const submitDecision = Bool.match({
  onTrue: (): ComparisonSubmission | null => {
    reportComparisonNavigation(telemetry, { outcome: 'ignored' });

    return null;
  },
  onFalse: () => submitWhenReady(Option.fromNullOr(createSubmission())),
});

const submit = async () => {
  const submission = submitDecision(isSubmitting.value);

  // Narrow the computed decision at the native async boundary; URI/DOM/state failures stay outside the try.
  if (submission === null) return;

  isSubmitting.value = true;
  storeRelocation(submission);

  try {
    await navigateSubmission(submission);
  } finally {
    isSubmitting.value = false;
  }
};

const consumeRelocation = Option.map((pending: ComparisonFormRelocation) => {
  clearRelocation(pending.id);

  return pending;
});

const relocationForCurrentPath = Option.filter(
  (pending: ComparisonFormRelocation) => pending.targetPath === router.currentRoute.value.path,
);

const takePendingRelocation = () =>
  Option.fromNullOr(relocation.value).pipe(consumeRelocation, relocationForCurrentPath);

const startFormAnimation = (element: HTMLFormElement, transform: string) => {
  element.style.transition = 'none';
  element.style.transformOrigin = 'top left';
  element.style.transform = transform;
  element.style.willChange = 'transform, opacity';
  element.getBoundingClientRect();
  element.addEventListener('transitionend', onFormTransition);
  animationFrame = window.requestAnimationFrame(() => {
    animationFrame = undefined;
    element.classList.add('comparison-form--moving');
    element.style.removeProperty('transition');
    element.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';
  });
  animationTimer = window.setTimeout(clearFormAnimation, 400);
};

const startFormRelocation = (pending: ComparisonFormRelocation) =>
  Option.match(Option.fromNullOr(formElement.value).pipe(motionAllowed), {
    onNone: () => undefined,
    onSome: (element) => {
      const source = pending.source;

      return Option.match(Option.fromNullOr(relocationTransform(element.getBoundingClientRect(), source)), {
        onNone: () => undefined,
        onSome: (transform) => startFormAnimation(element, transform),
      });
    },
  });

const startPendingRelocation = Option.match({ onNone: () => undefined, onSome: startFormRelocation });

const shouldCaptureFormRelocation = (to: RouteLocationNormalized, from: RouteLocationNormalized) =>
  Bool.match(props.variant === 'home', {
    onTrue: () => from.path === '/' && isComparisonParams(to.params) && relocation.value?.targetPath !== to.path,
    onFalse: () => to.path === '/' && from.path !== '/',
  });

onMounted(() => {
  removeFormNavigationGuard = router.beforeEach((to, from) => {
    Bool.match(shouldCaptureFormRelocation(to, from), {
      onFalse: () => undefined,
      onTrue: () =>
        Option.match(Option.fromNullOr(getFormBounds()), {
          onNone: () => undefined,
          onSome: (source) => {
            relocation.value = {
              id: (relocationSequence.value = Num.increment(relocationSequence.value)),
              targetPath: to.path,
              source,
            };
          },
        }),
    });
  });
  // Vue nextTick, rather than an Effect scheduler, retains the mounted flush phase.
  void nextTick(() => startPendingRelocation(takePendingRelocation()));
});

onBeforeUnmount(() => {
  removeFormNavigationGuard?.();
  clearFormAnimation();
});
</script>

<template>
  <form
    ref="formElement"
    role="search"
    aria-label="Search npm packages"
    class="comparison-form w-full"
    :class="
      variant === 'home'
        ? 'flex flex-col items-center gap-3'
        : 'grid min-w-0 grid-cols-1 items-end gap-x-3 gap-y-2 min-[901px]:grid-cols-[minmax(0,1.4fr)_minmax(0,1.6fr)_auto]'
    "
    @submit.prevent="submit"
  >
    <div
      :class="
        variant === 'home'
          ? 'min-w-0 w-full grid gap-3 lg:grid-cols-[minmax(0,1fr)_12rem_12rem] lg:items-start'
          : 'contents'
      "
    >
      <div class="min-w-0" :class="variant === 'home' ? '' : 'min-[901px]:col-start-1'">
        <div class="space-y-2" :class="variant === 'header' ? 'space-y-1' : ''">
          <label
            for="package-search"
            :class="
              variant === 'header'
                ? 'sr-only'
                : 'block text-xs font-medium uppercase tracking-wide text-muted-foreground'
            "
          >
            Package name
          </label>
          <Combobox
            input-id="package-search"
            input-aria-label="Search npm packages"
            placeholder="Search packages"
            data-testid="package-search"
            :options="packageOptions"
            :loading="isFetching"
            loading-text="Searching npm…"
            :size="variant === 'home' ? 'lg' : 'default'"
            :input-class="variant === 'header' ? 'pl-10' : undefined"
            v-model="draft.selectedPackage"
            v-model:search-term="draft.searchTerm"
            @search="draft.selectedPackage = null"
          />
        </div>
        <p v-if="isError" class="mt-2 text-sm text-destructive" aria-live="polite">
          {{ rateLimitMessage(error) ?? 'Unable to search npm packages. Try again from package search.' }}
          <button
            v-if="rateLimitMessage(error)"
            type="button"
            class="underline underline-offset-4"
            :disabled="isFetching"
            @click="retrySearch()"
          >
            Retry package search
          </button>
        </p>
        <p v-if="metadataRateLimitMessage" class="mt-2 text-sm text-destructive" aria-live="polite">
          {{ metadataRateLimitMessage }}
          <button type="button" class="underline underline-offset-4" @click="retryMetadata()">
            Retry package versions
          </button>
        </p>
      </div>

      <div
        ref="versionSelectAnchor"
        :class="
          variant === 'home'
            ? 'grid gap-3 sm:grid-cols-2 lg:col-span-2'
            : 'grid min-w-0 grid-cols-2 gap-2 min-[901px]:col-start-2'
        "
      >
        <div :class="variant === 'header' ? 'min-w-0 space-y-1' : 'space-y-2'">
          <label
            for="from-version"
            :class="
              variant === 'header'
                ? 'sr-only'
                : 'block text-xs font-medium uppercase tracking-wide text-muted-foreground'
            "
          >
            From version
          </label>
          <Select
            trigger-id="from-version"
            data-testid="from-version"
            aria-label="From version"
            :anchor="versionSelectAnchor"
            :placeholder="versionPlaceholder"
            :size="variant === 'home' ? 'lg' : 'default'"
            :options="versionOptions"
            :search="versionSearch"
            :model-value="draft.fromVersionSelection"
            :disabled="versionSelectDisabled"
            @update:model-value="draft.fromVersionSelection = $event"
          />
        </div>

        <div :class="variant === 'header' ? 'min-w-0 space-y-1' : 'space-y-2'">
          <label
            for="to-version"
            :class="
              variant === 'header'
                ? 'sr-only'
                : 'block text-xs font-medium uppercase tracking-wide text-muted-foreground'
            "
          >
            To version
          </label>
          <Select
            trigger-id="to-version"
            data-testid="to-version"
            aria-label="To version"
            :anchor="versionSelectAnchor"
            :placeholder="versionPlaceholder"
            :size="variant === 'home' ? 'lg' : 'default'"
            :options="toVersionOptions"
            :search="versionSearch"
            :model-value="draft.toVersionSelection"
            :disabled="versionSelectDisabled"
            @update:model-value="draft.toVersionSelection = $event"
          />
        </div>
      </div>
      <Button
        v-if="variant === 'header'"
        data-testid="compare"
        type="submit"
        size="sm"
        class="h-10 w-full min-[901px]:col-start-3"
        :disabled="!canCompare || isSubmitting"
      >
        Compare versions
      </Button>
    </div>

    <p v-if="variant === 'home'" class="w-full text-center text-sm text-faded-foreground" aria-live="polite">
      Instant search, start typing to search package. Minimum 2 characters.
    </p>

    <Button
      v-if="variant === 'home'"
      data-testid="compare"
      type="submit"
      size="lg"
      class="mt-8 h-14 w-full max-w-64"
      :disabled="!canCompare || isSubmitting"
    >
      Compare versions
    </Button>
  </form>
</template>

<style>
.comparison-form--moving {
  transform-origin: top left;
  transition: transform 400ms cubic-bezier(0.2, 0.8, 0.2, 1);
  will-change: transform, opacity;
}

@media (prefers-reduced-motion: reduce) {
  .comparison-form--moving {
    transition: none !important;
  }
}
</style>
