<script setup lang="ts">
import { Check, ChevronDown, LoaderCircle } from '@lucide/vue';
import { cva, type VariantProps } from 'class-variance-authority';
import { Array as Arr, Boolean as Bool, MutableHashMap, Option, Predicate } from 'effect';
import {
  type AcceptableValue,
  ListboxRoot,
  ListboxContent,
  ListboxItem,
  ListboxItemIndicator,
  ListboxVirtualizer,
  PopoverRoot,
  PopoverTrigger,
  PopoverPortal,
  PopoverContent,
} from 'reka-ui';
import type { HTMLAttributes, VNode } from 'vue';
import { computed, nextTick, ref, watch } from 'vue';

import { cn } from '~/utils/cn';

import type { SelectOption, SelectSearch } from './select.defs';
import {
  disabledOrDefault,
  emptyMessageOrDefault,
  indexOptions,
  isEmptySearchTerm,
  isPositive,
  nullableSelection,
  optionValues,
  scalarSelection,
  searchPlaceholderOrDefault,
  separatorBefore,
} from './selectionPolicy';

defineOptions({ inheritAttrs: false });

const ROW_HEIGHT = 36;

const selectTriggerVariants = cva(
  'flex w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-muted px-3 text-left text-sm text-foreground shadow-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-[placeholder]:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      size: {
        sm: 'h-8 py-1 text-xs',
        md: 'h-10 py-2',
        lg: 'h-14 px-4 py-3 text-lg',
      },
      inset: {
        true: 'h-auto rounded-none border-0 bg-transparent p-0 font-mono shadow-none focus-visible:ring-0',
        false: '',
      },
    },
    defaultVariants: {
      size: 'md',
      inset: false,
    },
  },
);

type SelectTriggerVariantProps = VariantProps<typeof selectTriggerVariants>;

export interface UiSelectMenuUi {
  root?: HTMLAttributes['class'];
  trigger?: HTMLAttributes['class'];
  value?: HTMLAttributes['class'];
  icon?: HTMLAttributes['class'];
  content?: HTMLAttributes['class'];
  search?: HTMLAttributes['class'];
  viewport?: HTMLAttributes['class'];
  item?: HTMLAttributes['class'];
}

interface SelectProps {
  items?: readonly SelectOption[];
  search?: SelectSearch;
  modelValue?: string | null;
  placeholder?: string;
  disabled?: boolean;
  loading?: boolean;
  loadingText?: string;
  inset?: boolean;
  size?: NonNullable<SelectTriggerVariantProps['size']>;
  anchor?: HTMLElement | null;
  class?: HTMLAttributes['class'];
  ui?: UiSelectMenuUi;
}

const props = withDefaults(defineProps<SelectProps>(), {
  items: () => [],
  modelValue: null,
  placeholder: 'Select an option',
  disabled: false,
  loading: false,
  loadingText: 'Loading options…',
  inset: false,
  size: 'md',
  anchor: null,
});

const emit = defineEmits<{
  'update:modelValue': [value: string | null];
}>();

defineSlots<{
  value?: (props: { value: string | null; item: SelectOption | undefined }) => VNode[];
  item?: (props: { item: SelectOption | undefined; value: string }) => VNode[];
  empty?: () => VNode[];
}>();

const selectedValue = computed<string | null>({
  get: () => nullableSelection(props.modelValue),
  set: (value) => emit('update:modelValue', nullableSelection(value)),
});

const open = ref(false);

const searchTerm = ref('');

const searchInputRef = ref<HTMLInputElement | null>(null);

const listboxRef = ref<HTMLElement | null>(null);

const close = () => {
  open.value = false;
};

const closeWhenDisabled = Bool.match({ onTrue: close, onFalse: () => undefined });

watch(() => props.disabled, closeWhenDisabled);

// Vue's callback-form nextTick preserves the native focus turn and rejection behavior.
// A Promise/Effect scheduler would change this watcher and must not own reactive state.
const synchronizeOpen = Bool.match({
  onFalse: () => {
    searchTerm.value = '';
  },
  onTrue: () => {
    void nextTick(() => searchInputRef.value?.focus());
  },
});

watch(open, synchronizeOpen);

const optionsByValue = computed(() => indexOptions(props.items));

const optionByValue = (value: string) => Option.getOrUndefined(MutableHashMap.get(optionsByValue.value, value));

const searchPlaceholder = computed(() =>
  Option.fromNullishOr(props.search?.placeholder).pipe(searchPlaceholderOrDefault),
);

const filterOptions = Option.match({
  onNone: () => props.items,
  // Keep the receiver and input reads inside this branch.
  onSome: (search: SelectSearch) => search.filter(props.items, searchTerm.value),
});

const visibleOptions = computed(() => filterOptions(Option.fromUndefinedOr(props.search)));

const visibleOptionValues = computed(() => optionValues(visibleOptions.value));

const hasSeparator = Predicate.and(
  () => isEmptySearchTerm(searchTerm.value),
  Predicate.and(isPositive, (index) => separatorBefore(visibleOptions.value[index])),
);

const focusListbox = () => {
  // Native DOM query/focus ABI: prefer Reka's highlighted row, then its listbox.
  const scope = listboxRef.value;

  const target =
    scope?.querySelector<HTMLElement>('[data-highlighted]') ?? scope?.querySelector<HTMLElement>('[role="listbox"]');

  target?.focus();
};

const selectValue = (value: AcceptableValue) => {
  selectedValue.value = scalarSelection(value);
  close();
};

const isSelectedOption = (option: SelectOption) => option.value === selectedValue.value;

const selectedOption = computed(() => Option.getOrUndefined(Arr.findFirst(props.items, isSelectedOption)));

const hasVisibleOptions = computed(() => Arr.isReadonlyArrayNonEmpty(visibleOptions.value));

const emptyMessage = computed(() => Option.fromNullishOr(props.search?.emptyMessage).pipe(emptyMessageOrDefault));

const selectedLabel = computed(() =>
  Option.getOrElse(Option.fromNullishOr(selectedOption.value?.label), () => selectedValue.value ?? props.placeholder),
);

const optionText = (value: string) => Option.getOrElse(Option.fromNullishOr(optionByValue(value)?.label), () => value);

// Reka's div options expose disabled/data-disabled, but also need an explicit ARIA state.
const optionDisabled = (value: string) => Option.fromNullishOr(optionByValue(value)?.disabled).pipe(disabledOrDefault);
</script>

<template>
  <div data-slot="select" :class="cn('w-full min-w-0', props.ui?.root, props.class)">
    <PopoverRoot v-model:open="open">
      <PopoverTrigger as-child>
        <button
          v-bind="$attrs"
          :aria-busy="props.loading || undefined"
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          :disabled="props.disabled"
          :data-placeholder="selectedValue === null ? '' : undefined"
          data-slot="select-trigger"
          :class="cn(selectTriggerVariants({ size: props.size, inset: props.inset }), props.ui?.trigger)"
          @keydown.down.prevent="open = true"
          @keydown.up.prevent="open = true"
        >
          <span :class="cn('min-w-0 truncate', props.ui?.value)"
            ><slot name="value" :value="selectedValue" :item="selectedOption">{{ selectedLabel }}</slot></span
          >
          <LoaderCircle
            v-if="props.loading"
            aria-hidden="true"
            :class="cn('size-4 shrink-0 motion-safe:animate-spin', props.ui?.icon)"
          />
          <ChevronDown v-else aria-hidden="true" :class="cn('size-4 shrink-0 text-muted-foreground', props.ui?.icon)" />
          <span v-if="props.loading" class="text-xs text-muted-foreground">{{ props.loadingText }}</span>
        </button>
      </PopoverTrigger>
      <PopoverPortal>
        <PopoverContent
          v-bind="props.anchor === null ? {} : { reference: props.anchor }"
          :side-offset="4"
          align="start"
          :class="
            cn(
              'z-50 w-[var(--reka-popper-anchor-width)] max-w-[var(--reka-popper-available-width)] rounded-md border bg-popover p-1 text-popover-foreground shadow-md',
              props.ui?.content,
            )
          "
        >
          <div v-if="props.search !== undefined" class="p-1 pb-2">
            <input
              ref="searchInputRef"
              v-model="searchTerm"
              type="search"
              autocomplete="off"
              spellcheck="false"
              :aria-label="searchPlaceholder"
              :placeholder="searchPlaceholder"
              :class="
                cn(
                  'w-full rounded-sm border border-input bg-muted px-2 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50',
                  props.ui?.search,
                )
              "
              @keydown.down.prevent="focusListbox"
              @keydown.up.prevent="focusListbox"
            />
          </div>
          <div ref="listboxRef">
            <ListboxRoot
              :model-value="selectedValue"
              selection-behavior="replace"
              highlight-on-hover
              @update:model-value="selectValue"
            >
              <ListboxContent
                :aria-label="$attrs['aria-label']"
                :class="cn('overflow-y-auto overflow-x-hidden', hasVisibleOptions && 'h-80', props.ui?.viewport)"
              >
                <ListboxVirtualizer
                  v-slot="{ option, virtualItem }"
                  :options="visibleOptionValues"
                  :estimate-size="ROW_HEIGHT"
                  :overscan="8"
                  :text-content="optionText"
                >
                  <ListboxItem
                    :value="option"
                    :disabled="optionDisabled(option)"
                    :aria-disabled="optionByValue(option)?.disabled"
                    :style="{ height: ROW_HEIGHT + 'px' }"
                    :class="
                      cn(
                        'relative flex w-full cursor-default select-none items-center overflow-hidden rounded-sm pl-8 pr-2 text-sm outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
                        props.ui?.item,
                      )
                    "
                  >
                    <span
                      v-if="hasSeparator(virtualItem.index)"
                      aria-hidden="true"
                      class="absolute inset-x-0 top-0 h-px bg-border"
                    />
                    <ListboxItemIndicator class="absolute left-2 top-1/2 -translate-y-1/2">
                      <Check aria-hidden="true" class="size-4" />
                    </ListboxItemIndicator>
                    <slot name="item" :item="optionByValue(option)" :value="option">
                      <span class="flex min-w-0 flex-1 items-baseline gap-2">
                        <span class="truncate">{{ optionByValue(option)?.label }}</span>
                        <span
                          v-if="optionByValue(option)?.description"
                          class="truncate text-xs text-muted-foreground"
                          >{{ optionByValue(option)?.description }}</span
                        >
                      </span>
                    </slot>
                  </ListboxItem>
                </ListboxVirtualizer>
              </ListboxContent>
              <p v-if="!hasVisibleOptions" class="px-2 py-6 text-center text-sm text-muted-foreground">
                <slot name="empty">{{ emptyMessage }}</slot>
              </p>
            </ListboxRoot>
          </div>
        </PopoverContent>
      </PopoverPortal>
    </PopoverRoot>
  </div>
</template>
