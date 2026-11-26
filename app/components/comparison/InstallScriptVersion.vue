<script setup lang="ts">
// Vue's generated array-prop validators need the native Array constructor.
import { Array as EffectArray, String as Str } from 'effect';
import { computed } from 'vue';

import type { DeclaredPackageVersion, DeclarationChange } from '#shared/comparison/comparison.defs';
import type { InstallAnalysis } from '#shared/comparison/evidence/installScripts.defs';
import UiLoadingMessage from '~/components/ui/UiLoadingMessage.vue';

import { installCodeSegments } from './installCodePresentation';
import {
  hasFollowedInstallFiles,
  installCommands,
  installCoverage,
  installFindingGroups,
  installSourceLink,
  type InstallScriptReaders,
} from './installScripts';

const props = defineProps<{
  side: 'from' | 'to';
  version: DeclaredPackageVersion;
  analysis: InstallAnalysis | undefined;
  unavailable: boolean;
  changes: readonly DeclarationChange<string>[];
}>();

const readers: InstallScriptReaders = {
  version: () => props.version,
  analysis: () => props.analysis,
  changes: () => props.changes,
};

const commands = computed(() => installCommands(readers));

const groups = computed(() => installFindingGroups(readers));

const coverage = computed(() => installCoverage(props.analysis?.status));

const hasFollowedFiles = computed(() => hasFollowedInstallFiles(props.analysis?.scripts ?? []));
</script>

<template>
  <section class="min-w-0 rounded-lg border border-border bg-card">
    <h4
      class="flex flex-wrap items-baseline justify-between gap-3 border-b border-border px-4 py-3 text-xs font-normal"
    >
      <span>
        {{ side === 'from' ? 'From version' : 'To version' }}
        <span class="ml-1 font-mono text-muted-foreground wrap-anywhere">{{ version.version }}</span>
      </span>
      <span class="text-right text-muted-foreground"><slot name="summary" /></span>
    </h4>
    <div
      class="max-h-120 min-w-0 overflow-y-auto p-4 focus-visible:outline-2 focus-visible:outline-ring"
      tabindex="0"
      :aria-label="`${side === 'from' ? 'From' : 'To'} installation for ${version.version}`"
    >
      <ul v-if="commands.length" class="space-y-3 text-xs leading-[1.7]">
        <li v-for="command in commands" :key="command.name">
          <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span class="font-medium">{{ command.name }}</span>
            <span class="text-[11px] text-muted-foreground">{{ command.changeLabel }}</span>
          </div>
          <code class="mt-1 block font-mono whitespace-pre-wrap wrap-anywhere">{{ command.command }}</code>
          <p v-if="command.implicit" class="mt-1 text-muted-foreground">
            npm may run this because the package includes a binding.gyp build file.
          </p>
        </li>
      </ul>
      <p v-else class="text-xs text-muted-foreground">No install scripts declared.</p>

      <p v-if="!analysis && unavailable" class="mt-4 text-xs leading-[1.7] text-muted-foreground" role="status">
        Package files unavailable. Declared commands are shown.
      </p>
      <UiLoadingMessage v-else-if="!analysis" label="Checking package files…" class="mt-4 text-xs" />
      <template v-else>
        <p class="mt-4 text-xs leading-[1.7] text-muted-foreground">
          {{ coverage }}
        </p>
        <details v-for="group in groups" :key="group.kind" class="mt-4 text-xs leading-[1.7]">
          <summary
            class="w-fit cursor-pointer font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {{ group.label }} <span class="font-normal text-muted-foreground">({{ group.findings.length }})</span>
          </summary>
          <ul class="mt-2 space-y-2 text-xs leading-[1.7]">
            <li
              v-for="(finding, index) in group.findings"
              :key="`${finding.script}:${finding.path}:${finding.line}:${index}`"
              class="min-w-0"
            >
              <p class="text-muted-foreground">
                {{ finding.script }}<span v-if="finding.detail"> · {{ finding.detail }}</span>
              </p>
              <details v-if="finding.excerpt" class="mt-1">
                <summary
                  class="w-fit cursor-pointer underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  Show code
                </summary>
                <pre
                  class="mt-2 max-h-48 max-w-full overflow-auto rounded bg-muted p-3 font-mono text-[11px] leading-[1.7] whitespace-pre focus-visible:outline-2 focus-visible:outline-ring"
                  tabindex="0"
                  aria-label="Install code excerpt"
                ><code><span
                    v-for="(segment, segmentIndex) in installCodeSegments(finding.path, finding.excerpt)"
                    :key="segmentIndex"
                    :class="segment.kind === 'keyword' ? 'font-semibold text-primary' : segment.kind === 'literal' ? 'text-muted-foreground' : ''"
                    >{{ segment.text }}</span
                  ></code></pre>
              </details>
              <a
                :href="finding.sourceLink"
                target="_blank"
                rel="noopener noreferrer"
                class="mt-1 inline-block font-mono text-[11px] underline underline-offset-4 wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {{ finding.path }}:{{ finding.line
                }}<span class="sr-only"> in {{ version.name }} {{ version.version }} on npmx (opens in a new tab)</span>
              </a>
            </li>
          </ul>
        </details>
        <p
          v-if="
            !EffectArray.isReadonlyArrayNonEmpty(groups) &&
            EffectArray.isReadonlyArrayNonEmpty(analysis.scripts) &&
            !Str.Equivalence(analysis.status, 'unavailable')
          "
          class="mt-3 text-xs leading-[1.7] text-muted-foreground"
        >
          No matching calls found. Other actions may still occur.
        </p>
        <details v-if="hasFollowedFiles" class="mt-4 text-xs leading-[1.7]">
          <summary
            class="w-fit cursor-pointer underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Files followed from the install commands
          </summary>
          <ul class="mt-2 space-y-2">
            <li v-for="script in analysis.scripts" :key="script.name" class="wrap-anywhere">
              <span class="font-medium">{{ script.name }}</span>
              <ul class="mt-1 space-y-1">
                <li v-for="file in script.files" :key="file">
                  <a
                    :href="installSourceLink(version.name, version.version, file, 1)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="font-mono underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >{{ file }}<span class="sr-only"> on npmx (opens in a new tab)</span></a
                  >
                </li>
              </ul>
            </li>
          </ul>
        </details>
        <div
          v-if="analysis.reasons.length || analysis.uninspectedPackages.length"
          class="mt-4 text-xs leading-[1.7] text-muted-foreground"
        >
          <h4 class="font-medium text-foreground">Not checked</h4>
          <ul class="mt-1 list-disc space-y-1 pl-4">
            <li v-if="analysis.uninspectedPackages.length">
              Packages not checked:
              <span class="font-mono wrap-anywhere">{{ EffectArray.join(analysis.uninspectedPackages, ', ') }}</span>
            </li>
            <li v-for="reason in analysis.reasons" :key="reason" class="wrap-anywhere">{{ reason }}</li>
          </ul>
        </div>
      </template>
    </div>
  </section>
</template>
