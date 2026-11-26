<script setup lang="ts">
import { Number as Num, Predicate } from 'effect';
import { computed } from 'vue';

import ComparisonEvidenceSection from '~/components/comparison/ComparisonEvidenceSection.vue';
import RowHelp from '~/components/comparison/RowHelp.vue';
import { usePackageMetadataQuery } from '~/composables/usePackageMetadataQuery';

import { isAvailableSurfaceSummary } from './packageSurface';
import type { SurfaceComparison } from './packageSurface.defs';
import SurfaceDeclarations from './SurfaceDeclarations.vue';
import SurfaceLoadingBadges from './SurfaceLoadingBadges.vue';
import { externalTypesPackageName, surfaceRoot, surfaceVersionsWithExternalTypes } from './surfacePresentation';
import SurfaceVersionTree from './SurfaceVersionTree.vue';

const props = defineProps<{ surface: SurfaceComparison; open: boolean }>();

defineEmits<{ toggle: [] }>();

const root = computed(() => surfaceRoot(props.surface.entries));

const readRoot = () => root.value;

// Nuxt replaces this flag at compile time; SSR must not read the root or enable this client-only query.
const externalTypesName = computed(() =>
  import.meta.client ? externalTypesPackageName(props.surface, readRoot) : null,
);

const { data: externalTypesMetadata } = usePackageMetadataQuery(externalTypesName);

const readMetadata = () => externalTypesMetadata.value;

const readTypesName = () => externalTypesName.value;

const versions = computed(() => surfaceVersionsWithExternalTypes(props.surface, readMetadata, readTypesName));
</script>

<template>
  <ComparisonEvidenceSection id="comparison-exports" title="Package surface" :open="open" @toggle="$emit('toggle')">
    <template #summary>
      {{
        Predicate.isNull(surface.to.exportCount)
          ? 'Paths not listed in the target version'
          : `${surface.to.exportCount} ${Num.Equivalence(surface.to.exportCount, 1) ? 'path' : 'paths'} listed in the target version`
      }}
    </template>
    <div class="mb-6">
      <h4 class="text-base font-medium">Explore the package surface</h4>
      <p class="mt-2 text-sm text-muted-foreground">Open a path to inspect loading examples, conditions, and types.</p>
    </div>
    <div class="mb-3 flex flex-wrap items-start gap-x-3 text-xs text-muted-foreground">
      <p
        v-if="isAvailableSurfaceSummary(surface.summary)"
        class="flex flex-wrap gap-x-5 gap-y-1"
        aria-label="Export changes"
      >
        <span
          ><strong class="font-medium tabular-nums">{{ surface.summary.same }}</strong>
          {{ Num.Equivalence(surface.summary.same, 1) ? 'export is' : 'exports are' }} the same</span
        >
        <span
          ><strong class="font-medium tabular-nums">{{ surface.summary.added }}</strong> new
          {{ Num.Equivalence(surface.summary.added, 1) ? 'export' : 'exports' }}</span
        >
        <span
          ><strong class="font-medium tabular-nums">{{ surface.summary.removed }}</strong> removed
          {{ Num.Equivalence(surface.summary.removed, 1) ? 'export' : 'exports' }}</span
        >
        <span
          ><strong class="font-medium tabular-nums">{{ surface.summary.changed }}</strong>
          {{ Num.Equivalence(surface.summary.changed, 1) ? 'export' : 'exports' }} changed</span
        >
      </p>
      <p v-else>Change counts unavailable</p>
      <RowHelp
        label="Export changes"
        :explanation="
          isAvailableSurfaceSummary(surface.summary)
            ? 'Counts compare export declarations, including patterns, not verified APIs or files. Hover over, focus, or tap a path for loading examples and types.'
            : surface.summary.reason
        "
      />
    </div>
    <div class="grid grid-cols-2 items-start gap-5 max-[700px]:grid-cols-1">
      <SurfaceVersionTree
        v-for="(version, index) in versions"
        :key="index"
        :surface="surface"
        :side="Num.Equivalence(index, 0) ? 'from' : 'to'"
      >
        <template #badges><SurfaceLoadingBadges :badges="version.badges" /></template>
      </SurfaceVersionTree>
    </div>
    <SurfaceDeclarations :versions="versions" />
  </ComparisonEvidenceSection>
</template>
