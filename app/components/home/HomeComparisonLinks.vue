<script setup lang="ts">
import { Array as Arr } from 'effect';

import { comparisonIdentityPath } from '#shared/site/comparisonRouteIdentity';

const featuredComparisons = Arr.map(
  [
    {
      packageName: 'typescript',
      label: 'TypeScript',
      from: '6.0.3',
      to: '7.0.2',
      description: 'The declared minimum Node.js version rises from 14.17 to 16.20.',
    },
    {
      packageName: 'next',
      label: 'Next.js',
      from: '15.5.28',
      to: '16.4.2',
      description: 'Next.js 16.4.2 requires Node.js 20.9 or later.',
    },
    {
      packageName: 'nuxt',
      label: 'Nuxt',
      from: '4.6.2',
      to: '4.7.1',
      description:
        'The nuxt/config export switches from separate import and require conditions to a default condition.',
    },
    {
      packageName: 'vite',
      label: 'Vite',
      from: '8.3.4',
      to: '8.4.2',
      description: 'Vite 8.4.2 accepts newer versions of the optional Vite DevTools package: 0.8.x and 0.9.x.',
    },
  ],
  ({ packageName, label, from, to, description }) => ({
    href: comparisonIdentityPath(packageName, from, to),
    title: `${label} ${from} vs ${to}`,
    description,
  }),
);
</script>

<template>
  <section aria-labelledby="browse-comparisons-heading" class="max-w-[1040px] py-8">
    <h2 id="browse-comparisons-heading" class="mb-4 font-mono text-2xl font-bold tracking-tight">
      What can you check before upgrading?
    </h2>
    <ul class="space-y-2 text-base leading-relaxed" role="list">
      <li v-for="comparison in featuredComparisons" :key="comparison.href" class="wrap-anywhere">
        <NuxtLink
          :to="comparison.href"
          no-prefetch
          class="font-medium text-primary underline underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
        >
          {{ comparison.title }}
        </NuxtLink>
        <span class="text-muted-foreground"> — {{ comparison.description }}</span>
      </li>
    </ul>
  </section>
</template>
