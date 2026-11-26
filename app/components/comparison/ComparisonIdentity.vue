<script setup lang="ts">
import { ArrowRight, LoaderCircle } from '@lucide/vue';

import type { PackagePublicationTimesResponse } from '#shared/comparison/package/publicationTimes.defs';

import { publicationDateLabel } from './comparisonDetailPresentation';

defineProps<{
  packageName: string;
  fromVersion: string;
  toVersion: string;
  description?: string | null | undefined;
  publicationTimes?: PackagePublicationTimesResponse | undefined;
  publicationState?: 'idle' | 'loading' | 'ready' | 'unavailable';
}>();
</script>

<template>
  <header>
    <div class="flex max-w-full flex-wrap items-center gap-x-6 gap-y-4">
      <h1
        id="package-title"
        class="min-w-0 font-mono text-[2.5rem] leading-none font-semibold tracking-[-0.06em] wrap-anywhere sm:text-[4rem]"
      >
        {{ packageName }}
      </h1>
      <div
        role="group"
        aria-label="Compared versions"
        class="grid min-w-0 max-w-full grid-cols-[minmax(0,auto)_auto_minmax(0,auto)] items-center gap-x-3 gap-y-1 sm:gap-x-5"
      >
        <p class="min-w-0 font-mono text-sm wrap-anywhere sm:text-xl">
          <span class="sr-only">From version </span>{{ fromVersion }}
        </p>
        <ArrowRight aria-hidden="true" class="size-4 text-muted-foreground" />
        <p class="min-w-0 font-mono text-sm text-change wrap-anywhere sm:text-xl">
          <span class="sr-only">To version </span>{{ toVersion }}
        </p>
        <p class="min-w-0 text-xs text-muted-foreground">
          <span class="sr-only">From version {{ fromVersion }}: </span>
          <template v-if="publicationState === 'ready' && publicationTimes?.from.status === 'available'">
            <span class="sr-only">Released </span
            ><time :datetime="publicationTimes.from.publishedAt">{{
              publicationDateLabel(publicationTimes.from.publishedAt)
            }}</time>
          </template>
          <span v-else-if="publicationState === 'loading'" class="inline-flex items-center gap-1" aria-hidden="true"
            ><LoaderCircle class="size-3 motion-safe:animate-spin motion-reduce:animate-none" />Loading date…</span
          >
          <span v-else-if="publicationState === 'idle' || !publicationState">Date pending</span>
          <span v-else>Date unavailable</span>
        </p>
        <p class="col-start-3 min-w-0 text-xs text-muted-foreground">
          <span class="sr-only">To version {{ toVersion }}: </span>
          <template v-if="publicationState === 'ready' && publicationTimes?.to.status === 'available'">
            <span class="sr-only">Released </span
            ><time :datetime="publicationTimes.to.publishedAt">{{
              publicationDateLabel(publicationTimes.to.publishedAt)
            }}</time>
          </template>
          <span v-else-if="publicationState === 'loading'" class="inline-flex items-center gap-1" aria-hidden="true"
            ><LoaderCircle class="size-3 motion-safe:animate-spin motion-reduce:animate-none" />Loading date…</span
          >
          <span v-else-if="publicationState === 'idle' || !publicationState">Date pending</span>
          <span v-else>Date unavailable</span>
        </p>
      </div>
    </div>
    <p v-if="publicationState === 'loading'" role="status" class="sr-only">Loading release dates…</p>
    <p v-if="description" class="mt-4 max-w-2xl text-sm leading-6 text-muted-foreground">{{ description }}</p>
  </header>
</template>
