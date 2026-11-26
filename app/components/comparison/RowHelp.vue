<script setup lang="ts">
import { Info } from '@lucide/vue';
import { String as Str } from 'effect';

import UiTooltip from '~/components/ui/UiTooltip.vue';

defineProps<{ label: string; explanation: string }>();
</script>

<template>
  <!-- The size-7 target centers on the label's line box at both text sizes. -->
  <UiTooltip
    :label="`About ${Str.toLowerCase(label)}`"
    class="relative -top-[3.5px] max-[700px]:-top-[5px] ml-1 size-7 shrink-0"
  >
    <template #trigger><Info :size="14" aria-hidden="true" /></template>
    {{ explanation }}
  </UiTooltip>
</template>
