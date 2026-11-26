<script setup lang="ts">
import { Check, Search } from '@lucide/vue';
import { Array as Arr, Option } from 'effect';
import {
  ComboboxAnchor as RekaComboboxAnchor,
  ComboboxContent as RekaComboboxContent,
  ComboboxEmpty as RekaComboboxEmpty,
  ComboboxInput as RekaComboboxInput,
  ComboboxItem as RekaComboboxItem,
  ComboboxItemIndicator as RekaComboboxItemIndicator,
  ComboboxRoot as RekaComboboxRoot,
  ComboboxViewport as RekaComboboxViewport,
  type AcceptableValue,
} from 'reka-ui';
import { nextTick, ref, type HTMLAttributes, type VNode } from 'vue';

import { hasSearchTerm, scalarSelection } from '~/components/ui/selectionPolicy';
import UiInput from '~/components/ui/UiInput.vue';
import UiLoadingMessage from '~/components/ui/UiLoadingMessage.vue';
import { cn } from '~/utils/cn';

defineOptions({ inheritAttrs: false });

export interface UiComboboxItem {
  value: string;
  label: string;
  description?: string;
  meta?: string;
}

export interface UiComboboxUi {
  root?: HTMLAttributes['class'];
  anchor?: HTMLAttributes['class'];
  leadingIcon?: HTMLAttributes['class'];
  input?: HTMLAttributes['class'];
  content?: HTMLAttributes['class'];
  viewport?: HTMLAttributes['class'];
  item?: HTMLAttributes['class'];
}

interface UiComboboxProps {
  items?: readonly UiComboboxItem[];
  modelValue?: string | null;
  searchTerm?: string;
  placeholder?: string;
  loading?: boolean;
  loadingText: string;
  emptyText?: string | undefined;
  errorText?: string | undefined;
  invalid?: boolean;
  disabled?: boolean;
  inset?: boolean;
  size?: 'sm' | 'md' | 'lg';
  ui?: UiComboboxUi;
  class?: HTMLAttributes['class'];
}

const props = withDefaults(defineProps<UiComboboxProps>(), {
  items: () => [],
  modelValue: null,
  searchTerm: '',
  loading: false,
  invalid: false,
  disabled: false,
  inset: false,
  size: 'md',
});

const emit = defineEmits<{
  'update:modelValue': [value: string | null];
  'update:searchTerm': [value: string];
  search: [value: string];
  select: [item: UiComboboxItem];
}>();

defineSlots<{
  item?: (props: { item: UiComboboxItem }) => VNode[];
  loading?: () => VNode[];
  empty?: () => VNode[];
  error?: () => VNode[];
}>();

const open = ref(false);

// Reka's ListboxFilter emits only for native input/composition; controlled prop
// updates do not pass through this handler. Reset-on-blur/select stays disabled.
const handleSearch = (value: string) => {
  emit('update:searchTerm', value);
  emit('search', value);
  open.value = hasSearchTerm(value);
};

const handleSelection = (selection: AcceptableValue) => {
  const value = scalarSelection(selection);

  if (value === null) {
    emit('update:modelValue', null);

    return;
  }

  const item = Arr.findFirst(props.items, (candidate) => candidate.value === value);
  emit('update:searchTerm', Option.match(item, { onNone: () => value, onSome: (selected) => selected.label }));
  emit('update:modelValue', value);
  Option.match(item, { onNone: () => undefined, onSome: (selected) => emit('select', selected) });
  open.value = false;
  // Preserve Reka's next-tick focus and dismissal ordering after selection.
  void nextTick(() => {
    open.value = false;
  });
};
</script>

<template>
  <RekaComboboxRoot
    v-model:open="open"
    :model-value="props.modelValue"
    :disabled="props.disabled"
    :open-on-focus="true"
    :open-on-click="true"
    :ignore-filter="true"
    :reset-search-term-on-blur="false"
    :reset-search-term-on-select="false"
    :class="cn('w-full', props.ui?.root, props.class)"
    @update:model-value="handleSelection"
  >
    <RekaComboboxAnchor :class="cn('relative block w-full', props.ui?.anchor)">
      <Search
        aria-hidden="true"
        :class="
          cn(
            props.inset
              ? 'pointer-events-none absolute left-0 top-1/2 z-10 size-4 -translate-y-1/2 text-primary'
              : 'pointer-events-none absolute left-4 top-1/2 z-10 size-5 -translate-y-1/2 text-muted-foreground',
            props.ui?.leadingIcon,
          )
        "
      />
      <RekaComboboxInput as-child :model-value="props.searchTerm" @update:model-value="handleSearch">
        <UiInput
          v-bind="$attrs"
          reka-child
          type="search"
          :size="props.size"
          :placeholder="props.placeholder"
          :invalid="props.invalid"
          :inset="props.inset"
          :disabled="props.disabled"
          :ui="{ root: cn(props.inset ? 'pl-7' : 'pl-12', props.ui?.input) }"
        />
      </RekaComboboxInput>
    </RekaComboboxAnchor>
    <RekaComboboxContent
      position="popper"
      :side-offset="6"
      :hide-when-empty="!props.loading && !props.emptyText && !props.errorText"
      :class="
        cn(
          'z-50 max-h-80 w-[var(--reka-combobox-trigger-width)] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg',
          props.ui?.content,
        )
      "
    >
      <RekaComboboxViewport :class="cn('max-h-80 overflow-y-auto', props.ui?.viewport)">
        <slot v-if="props.loading" name="loading"
          ><UiLoadingMessage :as="RekaComboboxEmpty" class="px-3 py-4" :label="props.loadingText"
        /></slot>
        <RekaComboboxEmpty v-else-if="props.errorText" class="px-3 py-4 text-sm text-destructive"
          ><slot name="error">{{ props.errorText }}</slot></RekaComboboxEmpty
        >
        <RekaComboboxEmpty
          v-else-if="props.emptyText && props.items.length === 0"
          class="px-3 py-4 text-sm text-muted-foreground"
          ><slot name="empty">{{ props.emptyText }}</slot></RekaComboboxEmpty
        >
        <RekaComboboxItem
          v-for="item in props.items"
          :key="item.value"
          :value="item.value"
          :text-value="item.label"
          :class="
            cn(
              'relative flex w-full cursor-default select-none items-start gap-3 rounded-lg px-3 py-3 text-left outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
              props.ui?.item,
            )
          "
        >
          <RekaComboboxItemIndicator class="mt-0.5 text-primary"
            ><Check aria-hidden="true" class="size-4"
          /></RekaComboboxItemIndicator>
          <slot name="item" :item="item">
            <span class="min-w-0 flex-1"
              ><span class="flex items-baseline gap-2"
                ><span class="truncate text-sm font-medium">{{ item.label }}</span
                ><span v-if="item.meta" class="shrink-0 text-xs text-muted-foreground">{{ item.meta }}</span></span
              ><span v-if="item.description" class="mt-1 block truncate text-xs text-muted-foreground">{{
                item.description
              }}</span></span
            >
          </slot>
        </RekaComboboxItem>
      </RekaComboboxViewport>
    </RekaComboboxContent>
  </RekaComboboxRoot>
</template>
