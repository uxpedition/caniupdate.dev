<script setup lang="ts">
import { Boolean as Bool, Number as Num, Option, Predicate } from 'effect';
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { RouteLocationNormalized } from 'vue-router';

import { navigateTo, useNuxtApp, useRouter } from '#imports';
import { rateLimitMessage } from '#shared/request/rateLimit.defs';
import { comparisonTelemetryAttributes } from '#shared/telemetry/telemetryComparison';
import UiButton from '~/components/ui/UiButton.vue';
import UiCombobox from '~/components/ui/UiCombobox.vue';
import UiFormField from '~/components/ui/UiFormField.vue';
import UiSelectMenu from '~/components/ui/UiSelectMenu.vue';
import {
  comparisonPath,
  versionSelectionLabel,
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
  isMetadataFetching,
  searchResult,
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
  selectPackage,
  selectFrom,
  selectTo,
} = useComparisonForm();

const router = useRouter();

const telemetry = import.meta.client ? useNuxtApp().$telemetry : undefined;

const formElement = ref<HTMLFormElement | null>(null);

// Vue's mounted hook marks when this form's native input handlers are attached.
const formReady = ref(false);

const retryPackageSearch = () => {
  // Explicit retry restores native input focus/opening; background results must not open the combobox.
  formElement.value?.querySelector<HTMLInputElement>('#package-search')?.focus();

  return retrySearch();
};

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
    onTrue: () => undefined,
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
  formReady.value = true;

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
    @submit.prevent="submit"
  >
    <div
      class="grid min-w-0 grid-cols-2 gap-px rounded-xl border border-border bg-border lg:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_auto]"
    >
      <UiFormField
        id="package-search"
        label="Package"
        help="Instant search, start typing to search package. Minimum 2 characters."
        inset
        :size="variant === 'home' ? 'lg' : 'md'"
        class="col-span-2 lg:col-span-1"
        :error="
          (isError
            ? (rateLimitMessage(error) ?? 'Unable to search npm packages. Try again from package search.')
            : metadataRateLimitMessage) ?? undefined
        "
        :ui="{
          root: 'rounded-t-[15px] lg:rounded-tr-none lg:rounded-bl-[15px]',
          help: 'sr-only',
          error: 'bg-card px-3 py-2',
        }"
      >
        <template #default="{ control }">
          <UiCombobox
            v-bind="control"
            :model-value="draft.selectedPackage"
            v-model:search-term="draft.searchTerm"
            inset
            :placeholder="formReady ? 'Search packages' : 'Loading search…'"
            data-testid="package-search"
            :disabled="!formReady"
            :items="packageOptions"
            :loading="isFetching"
            :empty-text="searchResult && !isError ? 'No matching packages' : undefined"
            loading-text="Searching npm…"
            :invalid="isError || !!metadataRateLimitMessage"
            :size="variant === 'home' ? 'lg' : 'md'"
            @update:model-value="selectPackage"
            @search="selectPackage(null)"
          />
        </template>
        <template #error>
          <button
            v-if="isError && rateLimitMessage(error)"
            type="button"
            class="underline underline-offset-4"
            :disabled="isFetching"
            @click="retryPackageSearch()"
          >
            Retry package search
          </button>
          <template v-if="metadataRateLimitMessage">
            <span v-if="isError">{{ metadataRateLimitMessage }}</span>
            <button type="button" class="underline underline-offset-4" @click="retryMetadata()">
              Retry package versions
            </button>
          </template>
        </template>
      </UiFormField>

      <div ref="versionSelectAnchor" class="col-span-2 grid min-w-0 grid-cols-2 gap-px lg:col-span-1">
        <UiFormField id="from-version" label="From version" inset :size="variant === 'home' ? 'lg' : 'md'">
          <template #default="{ control }">
            <UiSelectMenu
              v-bind="control"
              :model-value="draft.fromVersionSelection"
              inset
              data-testid="from-version"
              aria-label="From version"
              :anchor="versionSelectAnchor"
              :title="selectedFromVersion ?? undefined"
              :placeholder="versionPlaceholder"
              :size="variant === 'home' ? 'lg' : 'md'"
              :items="versionOptions"
              :search="versionSearch"
              :disabled="!formReady || versionSelectDisabled"
              :loading="isMetadataFetching"
              loading-text="Loading versions…"
              @update:model-value="selectFrom"
            >
              <template #value="{ value, item }">{{
                item?.label ?? selectedFromVersion ?? versionSelectionLabel(value) ?? versionPlaceholder
              }}</template>
            </UiSelectMenu>
          </template>
        </UiFormField>

        <UiFormField id="to-version" label="To version" inset :size="variant === 'home' ? 'lg' : 'md'">
          <template #default="{ control }">
            <UiSelectMenu
              v-bind="control"
              :model-value="draft.toVersionSelection"
              inset
              data-testid="to-version"
              aria-label="To version"
              :anchor="versionSelectAnchor"
              :title="selectedToVersion ?? undefined"
              :placeholder="versionPlaceholder"
              :size="variant === 'home' ? 'lg' : 'md'"
              :items="toVersionOptions"
              :search="versionSearch"
              :disabled="!formReady || versionSelectDisabled"
              :loading="isMetadataFetching"
              loading-text="Loading versions…"
              @update:model-value="selectTo"
            >
              <template #value="{ value, item }">{{
                item?.label ?? selectedToVersion ?? versionSelectionLabel(value) ?? versionPlaceholder
              }}</template>
            </UiSelectMenu>
          </template>
        </UiFormField>
      </div>

      <div
        class="col-span-2 flex items-center rounded-b-[15px] bg-card p-3 lg:col-span-1 lg:rounded-bl-none lg:rounded-r-[15px]"
      >
        <UiButton
          data-testid="compare"
          type="submit"
          :size="variant === 'home' ? 'lg' : 'md'"
          class="w-full"
          :disabled="!formReady || !canCompare || isSubmitting"
          :loading="isSubmitting"
        >
          Compare versions
        </UiButton>
      </div>
    </div>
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
