<script setup lang="ts">
import { Array as EffectArray, Equal, Number as Num, Predicate } from 'effect';
import { computed } from 'vue';

import type { PackageDeclarationsResponse, PackageMeasurementsResponse } from '#shared/comparison/comparison.defs';
import ComparisonEvidenceSection from '~/components/comparison/ComparisonEvidenceSection.vue';

import {
  installActions,
  installCommandChanges,
  installVersions,
  matchingInstallMeasurements,
  type InstallVersionReaders,
} from './installScripts';
import InstallScriptVersion from './InstallScriptVersion.vue';

const props = defineProps<{
  declarations: PackageDeclarationsResponse;
  measurements: PackageMeasurementsResponse | undefined;
  unavailable: boolean;
  open: boolean;
}>();

defineEmits<{ toggle: [] }>();

const measured = computed(() => matchingInstallMeasurements(props.declarations, props.measurements));

const versionReaders: InstallVersionReaders = {
  declared: (side) => props.declarations[side],
  analysis: (side) => measured.value?.[side].installAnalysis,
  unavailable: () => props.unavailable,
};

const versions = computed(() => installVersions(versionReaders));

const commandChanges = computed(() => installCommandChanges(props.declarations.comparison.installScripts));

const implementation = computed(() => measured.value?.comparison.installImplementation);

const actions = computed(() => installActions(versions.value));
</script>

<template>
  <ComparisonEvidenceSection
    id="comparison-install-scripts"
    title="Installation"
    :open="open"
    @toggle="$emit('toggle')"
  >
    <template #summary>
      <template v-if="commandChanges.total">
        {{ commandChanges.total }}
        {{ Num.Equivalence(commandChanges.total, 1) ? 'command changed' : 'commands changed' }}
      </template>
      <template v-else>Declared commands unchanged</template>
    </template>
    <p class="mb-4 text-sm text-muted-foreground">
      Code that may run during installation. Files are read, not executed. Findings are not a security assessment.
    </p>
    <div class="mb-4 rounded-lg border border-border bg-muted p-4 text-xs leading-[1.7]">
      <p v-if="commandChanges.total" class="flex flex-wrap gap-x-3 gap-y-1">
        <span>Install commands:</span>
        <span v-if="commandChanges.added">{{ commandChanges.added }} added</span>
        <span v-if="commandChanges.removed">{{ commandChanges.removed }} removed</span>
        <span v-if="commandChanges.changed">{{ commandChanges.changed }} changed</span>
      </p>
      <p v-else>Declared install commands unchanged.</p>
      <p v-if="implementation?.changedFiles.length" class="mt-2">
        {{
          Predicate.isTruthy(commandChanges.total)
            ? 'Files used by the install code changed:'
            : 'The commands stayed the same, but files they use changed:'
        }}
        <span class="font-mono wrap-anywhere">{{ EffectArray.join(implementation.changedFiles, ', ') }}</span
        >.
      </p>
      <p v-else-if="Equal.equals(implementation?.status, 'available')" class="mt-2 text-muted-foreground">
        No content changes found in files followed in both versions.
      </p>
      <p v-if="implementation && !Equal.equals(implementation.status, 'available')" class="mt-2 text-muted-foreground">
        Code comparison incomplete. Some calls may be missing.
      </p>
    </div>
    <div class="grid min-w-0 grid-cols-2 items-start gap-4 max-[700px]:grid-cols-1">
      <InstallScriptVersion
        v-for="(version, index) in versions"
        :key="index"
        :side="Num.Equivalence(index, 0) ? 'from' : 'to'"
        :version="version.declared"
        :analysis="version.analysis"
        :unavailable="unavailable"
        :changes="declarations.comparison.installScripts"
      >
        <template #summary>
          <span class="block">{{ version.commandLabel }}</span>
          <span v-if="version.implicit" class="mt-1 block text-[11px]">npm may build native code</span>
          <span v-if="actions[index]?.length" class="mt-1 block text-[11px]">{{ actions[index] }}</span>
        </template>
      </InstallScriptVersion>
    </div>
    <p class="mt-5 text-xs leading-[1.7] text-muted-foreground">
      Listed calls may never run. Checks cover published package files only—not dependencies, downloads, compiled
      programs, or Git and local installs.
    </p>
  </ComparisonEvidenceSection>
</template>
