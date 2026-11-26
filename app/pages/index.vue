<script setup lang="ts">
import { Plus } from '@lucide/vue';
import { onMounted, ref } from 'vue';

import { useHead, useNuxtApp, useRuntimeConfig, useSeoMeta } from '#imports';
import ComparisonForm from '~/components/comparison/ComparisonForm.vue';
import HomePackageArtwork from '~/components/home/HomePackageArtwork.vue';
import SiteFooter from '~/components/SiteFooter.vue';
import SiteWordmark from '~/components/SiteWordmark.vue';
import UiContainer from '~/components/ui/UiContainer.vue';
import { homepageMetadata } from '~/utils/sitePresentation';

const entranceStarted = ref(false);

const showFormIntro = useNuxtApp().isHydrating === true;

onMounted(() => {
  entranceStarted.value = true;
});

const metadata = homepageMetadata(useRuntimeConfig().public.siteUrl);

// Nuxt head hooks register with the active setup scope; projections remain plain synchronous values.
useHead(metadata.head);

useSeoMeta(metadata.seo);
</script>

<template>
  <div class="homepage-surface relative isolate flex min-h-svh flex-col bg-background text-foreground">
    <UiContainer as="header" width="wide" class="flex min-h-24 items-center sm:min-h-28">
      <SiteWordmark />
    </UiContainer>
    <UiContainer as="main" width="wide" class="flex flex-1 flex-col">
      <section
        aria-labelledby="hero-title"
        class="relative isolate flex flex-1 flex-col pt-8 pb-8 lg:min-h-[calc(100svh-13.25rem)] lg:justify-center lg:py-16"
      >
        <div class="relative z-10" :class="{ 'homepage-hero-entrance': entranceStarted }">
          <h1
            id="hero-title"
            class="max-w-5xl font-mono text-[clamp(2.375rem,6.5vw,6rem)] leading-[1.02] font-semibold tracking-[-0.06em]"
          >
            New version.<br /><span class="text-primary">What changed?</span>
          </h1>
          <p class="mt-5 max-w-xl text-base leading-relaxed text-muted-foreground sm:mt-7 sm:text-xl lg:max-w-[45%]">
            Compare two versions of any public npm package.
          </p>
        </div>
        <section
          aria-label="Compare package versions"
          class="relative z-10 mt-8 w-full max-w-[1040px] sm:mt-12"
          :class="{ 'homepage-form-entrance': entranceStarted && showFormIntro }"
        >
          <ComparisonForm variant="home" />
        </section>
        <HomePackageArtwork class="mt-8 lg:mt-0" />
      </section>
      <section
        aria-label="About the comparison"
        class="max-w-2xl pt-4 pb-8"
        :class="{ 'homepage-form-entrance': entranceStarted }"
      >
        <details class="group">
          <summary
            class="flex w-fit cursor-pointer list-none items-center gap-4 text-sm font-medium outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
          >
            What gets compared?
            <Plus
              aria-hidden="true"
              class="size-4 text-primary transition-transform group-open:rotate-45 motion-reduce:transition-none"
            />
          </summary>
          <div class="mt-6 space-y-4 text-sm leading-7 text-muted-foreground">
            <p>
              Dependencies, Node requirements, exports, types, package sizes, and known security advisories. Optional AI
              notes add context from the collected evidence and maintainer release notes.
            </p>
            <p>
              Evidence comes from npm metadata and package files, Bundlephobia estimates, and OSV advisory matches.
              Comparisons link back to their sources.
            </p>
            <p>
              The comparison covers the package, not your project. Bundle estimates describe the package in isolation.
              Missing evidence leaves gaps; package facts and AI notes do not establish application compatibility.
            </p>
          </div>
        </details>
      </section>
    </UiContainer>
    <SiteFooter width="wide" :class="{ 'homepage-form-entrance': entranceStarted }" />
  </div>
</template>

<style>
.homepage-surface {
  background-image: radial-gradient(
    color-mix(in oklab, var(--color-foreground) 14%, transparent) 0.7px,
    transparent 0.9px
  );
  background-size: 7px 7px;
  background-repeat: repeat;
}

/* Hydrated elements and descendants of a pending Suspense do not receive Vue appear hooks. */
.homepage-hero-entrance {
  animation: homepage-entrance 320ms cubic-bezier(0.2, 0.8, 0.2, 1) backwards;
}

.homepage-form-entrance {
  animation: homepage-entrance 400ms cubic-bezier(0.2, 0.8, 0.2, 1) 60ms backwards;
}

@keyframes homepage-entrance {
  from {
    opacity: 0;
    transform: translateY(12px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .homepage-hero-entrance,
  .homepage-form-entrance {
    animation: none;
  }
}
</style>
