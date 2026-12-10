<script setup lang="ts">
import { computed } from 'vue';

import { comparisonHeadingParts } from '~/pages/[packageName]/comparisonPageCopy';

const props = defineProps<{
  packageName: string;
  fromVersion: string;
  toVersion: string;
  description?: string | null | undefined;
}>();

const heading = computed(() => comparisonHeadingParts(props.packageName, props.fromVersion, props.toVersion));
</script>

<template>
  <header>
    <h1 id="package-title" class="text-3xl leading-tight font-semibold tracking-tight wrap-anywhere sm:text-4xl">
      {{ heading.start }}<span v-if="heading.target" class="text-change">{{ heading.target }}</span
      >{{ heading.end }}
    </h1>
    <p v-if="description" class="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{{ description }}</p>
  </header>
</template>
