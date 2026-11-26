<script setup lang="ts">
import { useAppConfig, useRuntimeConfig } from '#imports';
import UiContainer, { type UiContainerWidth } from '~/components/ui/UiContainer.vue';
import { footerIdentity } from '~/utils/sitePresentation';

// Nuxt config hooks require the active setup context; the identity is a plain projection, not another state owner.
const props = withDefaults(defineProps<{ width?: UiContainerWidth }>(), { width: 'content' });

const { buildIdentity } = useAppConfig();

const runtimeConfig = useRuntimeConfig();

const identity = footerIdentity(runtimeConfig.public.siteUrl, runtimeConfig.public.releaseVersion, buildIdentity);
</script>

<template>
  <footer class="font-body text-xs leading-relaxed text-muted-foreground">
    <UiContainer :width="props.width" class="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 pt-4 pb-6">
      <nav
        aria-label="Legal and contact"
        class="flex flex-wrap gap-x-6 gap-y-2 [&_a]:underline-offset-4 [&_a:hover]:underline [&_a:focus-visible]:outline-2 [&_a:focus-visible]:outline-offset-4 [&_a:focus-visible]:outline-ring"
      >
        <a href="/privacy">Privacy</a>
        <a href="/about">About</a>
        <a href="https://gitlab.com/uxpedition-oss/caniupdate.dev/-/work_items">Issues</a>
      </nav>
      <span v-if="identity.visible">
        <span :class="{ 'font-mono': identity.productionRuntime }">{{ identity.version }}</span>
        -
        <a
          :href="identity.commit?.url"
          :aria-label="identity.commit?.label"
          class="font-mono underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >{{ identity.commit?.shortSha }}</a
        >
      </span>
    </UiContainer>
  </footer>
</template>
