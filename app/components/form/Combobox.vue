<script setup lang="ts">
import { Check, Search } from '@lucide/vue';
import { Array as Arr, Boolean as Bool, Match, Option, Predicate } from 'effect';
import {
  ComboboxAnchor as RekaComboboxAnchor,
  ComboboxContent as RekaComboboxContent,
  ComboboxEmpty as RekaComboboxEmpty,
  ComboboxInput as RekaComboboxInput,
  ComboboxItem as RekaComboboxItem,
  ComboboxItemIndicator as RekaComboboxItemIndicator,
  ComboboxRoot as RekaComboboxRoot,
  ComboboxViewport as RekaComboboxViewport,
} from 'reka-ui';
import type { HTMLAttributes } from 'vue';
import { nextTick, ref, watch } from 'vue';

import LoadingMessage from '~/components/element/LoadingMessage.vue';
import Input from '~/components/form/Input.vue';
import { cn } from '~/utils/cn';

import { hasSearchTerm, initialSearchTerm, isPositive, nullableSelection, optionLabel } from './selectionPolicy';

defineOptions({ inheritAttrs: false });

export interface ComboboxOption {
  value: string;
  label: string;
  description?: string;
  meta?: string;
}

interface ComboboxProps {
  options?: readonly ComboboxOption[];
  modelValue?: string | null;
  searchTerm?: string;
  placeholder?: string;
  loading?: boolean;
  loadingText: string;
  inputId?: string;
  inputAriaLabel?: string;
  inputClass?: HTMLAttributes['class'];
  contentClass?: HTMLAttributes['class'];
  class?: HTMLAttributes['class'];
  size?: 'default' | 'lg';
}

const props = withDefaults(defineProps<ComboboxProps>(), {
  options: () => [],
  loading: false,
  size: 'lg',
});

const emit = defineEmits<{
  'update:modelValue': [value: string | null];
  'update:searchTerm': [value: string];
  search: [value: string];
  select: [option: ComboboxOption];
}>();

const selectedValue = ref<string | null>(nullableSelection(props.modelValue));

const searchTerm = ref(initialSearchTerm(props.searchTerm));

const open = ref(false);

let skipNextSearchTermChange = false;

watch(
  () => props.modelValue,
  (value) => {
    selectedValue.value = nullableSelection(value);
  },
);

const needsSearchSync = (value: string) => value !== searchTerm.value;

const synchronizeSearch = Option.match({
  onNone: () => undefined,
  onSome: (term: string) => {
    searchTerm.value = term;
  },
});

watch(
  () => props.searchTerm,
  (value) => {
    synchronizeSearch(Option.filter(Option.fromUndefinedOr(value), needsSearchSync));
  },
);

const consumeSearchChange = Match.type<string>().pipe(
  Match.when(
    () => skipNextSearchTermChange,
    () => {
      skipNextSearchTermChange = false;
      open.value = false;
    },
  ),
  Match.orElse((value) => {
    emit('update:searchTerm', value);
    emit('search', value);
    open.value = hasSearchTerm(value);
  }),
);

// Vue owns pre-flush batching: selection's label write consumes exactly one queued change.
watch(searchTerm, consumeSearchChange);

const shouldOpenForOptions = Predicate.and(isPositive, () => hasSearchTerm(searchTerm.value));

const openForOptions = Bool.match({
  onTrue: () => {
    open.value = true;
  },
  onFalse: () => undefined,
});

watch(
  () => props.options.length,
  (length) => {
    openForOptions(shouldOpenForOptions(length));
  },
);

const emitSelectedOption = Option.match({
  onNone: () => undefined,
  onSome: (option: ComboboxOption) => emit('select', option),
});

const updateSelectedSearchTerm = Match.type<string>().pipe(
  Match.when(
    (value) => searchTerm.value !== value,
    (value) => {
      skipNextSearchTermChange = true;
      searchTerm.value = value;
    },
  ),
  Match.orElse(() => undefined),
);

const handleSelectedValue = (value: string) => {
  const option = Arr.findFirst(props.options, (item) => item.value === value);
  const nextSearchTerm = Option.getOrElse(option.pipe(optionLabel), () => value);

  selectedValue.value = value;

  updateSelectedSearchTerm(nextSearchTerm);

  open.value = false;
  emit('update:modelValue', value);

  emitSelectedOption(option);

  // Keep Vue's native callback turn; do not await or move synchronous emissions into a fiber.
  void nextTick(() => {
    open.value = false;
  });
};
</script>

<template>
  <RekaComboboxRoot
    v-bind="$attrs"
    v-model:open="open"
    :model-value="selectedValue"
    :open-on-focus="true"
    :open-on-click="true"
    :ignore-filter="true"
    :reset-search-term-on-blur="false"
    :reset-search-term-on-select="false"
    :class="cn('w-full', props.class)"
    @update:model-value="handleSelectedValue"
  >
    <RekaComboboxAnchor class="relative block w-full">
      <Search
        aria-hidden="true"
        class="pointer-events-none absolute left-4 top-1/2 z-10 size-5 -translate-y-1/2 text-muted-foreground"
      />

      <RekaComboboxInput as-child v-model="searchTerm">
        <Input
          :id="props.inputId"
          type="search"
          :size="props.size"
          :placeholder="props.placeholder"
          :aria-label="props.inputAriaLabel"
          :class="cn('pl-12', props.inputClass)"
        />
      </RekaComboboxInput>
    </RekaComboboxAnchor>

    <RekaComboboxContent
      position="popper"
      :side-offset="6"
      :hide-when-empty="!props.loading"
      :class="
        cn(
          'z-50 max-h-80 w-[var(--reka-combobox-trigger-width)] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg',
          props.contentClass,
        )
      "
    >
      <RekaComboboxViewport class="max-h-80 overflow-y-auto">
        <LoadingMessage
          v-if="props.loading"
          :as="RekaComboboxEmpty"
          class="px-3 py-4"
          :loading-text="props.loadingText"
        />

        <RekaComboboxItem
          v-for="option in props.options"
          :key="option.value"
          :value="option.value"
          :text-value="option.label"
          class="relative flex w-full cursor-default select-none items-start gap-3 rounded-lg px-3 py-3 text-left outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
        >
          <RekaComboboxItemIndicator class="mt-0.5 text-primary">
            <Check aria-hidden="true" class="size-4" />
          </RekaComboboxItemIndicator>
          <span class="min-w-0 flex-1">
            <span class="flex items-baseline gap-2">
              <span class="truncate text-sm font-medium">{{ option.label }}</span>
              <span v-if="option.meta" class="shrink-0 text-xs text-muted-foreground">{{ option.meta }}</span>
            </span>
            <span v-if="option.description" class="mt-1 block truncate text-xs text-muted-foreground">
              {{ option.description }}
            </span>
          </span>
        </RekaComboboxItem>
      </RekaComboboxViewport>
    </RekaComboboxContent>
  </RekaComboboxRoot>
</template>
