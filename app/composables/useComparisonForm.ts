import { Array, Boolean, HashMap, Option, Predicate, Record, String } from 'effect';
import { computed, watch, type ComputedRef, type Ref } from 'vue';

import { useRouter, useState } from '#imports';
import { createSemverAtLeastPredicate } from '#shared/comparison/package/compareSemver';
import type { ParsedPackageMetadata } from '#shared/comparison/package/package.defs';
import { rateLimitMessage } from '#shared/request/rateLimit.defs';
import type { ComboboxOption } from '~/components/form/Combobox.vue';
import type { SelectOption, SelectSearch } from '~/components/form/select.defs';
import { usePackageMetadataQuery } from '~/composables/usePackageMetadataQuery';
import { usePackageSearchQuery } from '~/composables/usePackageSearchQuery';
import { filterVersionOptions } from '~/pages/versionSearch';

import {
  emptyComparisonFormDraft,
  type ComparisonFormDraft,
  type ComparisonFormRelocation,
} from './comparisonFormState';

const TAG_OPTION_PREFIX = 'tag:';

const VERSION_OPTION_PREFIX = 'version:';

const startsWithVersionPrefix = String.startsWith(VERSION_OPTION_PREFIX);

const versionSearch: SelectSearch = {
  filter: filterVersionOptions,
  placeholder: 'Search versions',
  emptyMessage: 'No matching versions',
};

interface VersionCatalog {
  versionByOptionValue: HashMap.HashMap<string, string>;
  options: readonly SelectOption[];
}

const emptyVersionCatalog: VersionCatalog = { versionByOptionValue: HashMap.empty<string, string>(), options: [] };

const isVersionOption = (option: SelectOption): boolean => startsWithVersionPrefix(option.value);

const createVersionCatalog = (metadata: ParsedPackageMetadata): VersionCatalog => {
  const versionByOptionValue = HashMap.beginMutation(HashMap.empty<string, string>());

  const options = Record.collect(metadata.distTags, (tag, version): SelectOption => {
    const value = `${TAG_OPTION_PREFIX}${tag}`;

    HashMap.set(versionByOptionValue, value, version);

    return { value, label: tag, description: version };
  });

  const hasDistTags = options.length > 0;

  Array.reduce(metadata.versions, options, (result, version, index) => {
    const value = `${VERSION_OPTION_PREFIX}${version}`;

    HashMap.set(versionByOptionValue, value, version);

    const option: SelectOption = { value, label: version };

    if (index === 0 && hasDistTags) option.separatorBefore = true;

    result.push(option);

    return result;
  });

  return { versionByOptionValue: HashMap.endMutation(versionByOptionValue), options };
};

const mapVersionCatalog = Option.map(createVersionCatalog);

const catalogOrEmpty = Option.getOrElse(() => emptyVersionCatalog);

const mapLatestSelection = Option.map(() => `${TAG_OPTION_PREFIX}latest`);

const mapVersionSelection = Option.map((version: string) => `${VERSION_OPTION_PREFIX}${version}`);

const createToVersionOptions = (
  versionOptions: readonly SelectOption[],
  versionByOptionValue: HashMap.HashMap<string, string>,
  fromVersion: string | null,
): readonly SelectOption[] => {
  if (fromVersion === null) {
    return versionOptions;
  }

  const isAtLeastFromVersion = createSemverAtLeastPredicate(fromVersion);

  const isAllowedVersion = Option.exists<string>(isAtLeastFromVersion);

  const filteredOptions = Array.filter(versionOptions, (option) =>
    isAllowedVersion(HashMap.get(versionByOptionValue, option.value)),
  );

  return Option.match(Array.findFirstIndex(filteredOptions, isVersionOption), {
    onNone: () => filteredOptions,
    onSome: (index) => {
      const option = filteredOptions[index];

      // Only the filtered array is owned here; copy a shared option only when its separator changes.
      if (index > 0 && option !== undefined && !option.separatorBefore) {
        filteredOptions[index] = { ...option, separatorBefore: true };
      }

      return filteredOptions;
    },
  });
};

const useComparisonDraft = () => {
  const draft = useState('comparison-form:draft', emptyComparisonFormDraft);
  const isSubmitting = useState('comparison-form:is-submitting', () => false);
  const relocation = useState<ComparisonFormRelocation | null>('comparison-form:relocation', () => null);
  const relocationSequence = useState('comparison-form:relocation-sequence', () => 0);
  const router = useRouter();

  const targetsAnotherPath = (path: string) =>
    Predicate.isNotNull(relocation.value) && relocation.value.targetPath !== path;

  const clearRelocationForPath = Boolean.match({
    onTrue: () => {
      relocation.value = null;
    },
    onFalse: () => undefined,
  });

  watch(
    () => router.currentRoute.value.path,
    (path) => clearRelocationForPath(targetsAnotherPath(path)),
    { immediate: true },
  );
  watch(
    () => draft.value.selectedPackage,
    () => {
      draft.value.fromVersionSelection = null;
      draft.value.toVersionSelection = null;
    },
  );

  return { draft, isSubmitting, relocation, relocationSequence };
};

const usePackageSearchOptions = (draft: Ref<ComparisonFormDraft>) => {
  const {
    data: searchResult,
    error,
    isError,
    isFetching,
    refetch: retrySearch,
  } = usePackageSearchQuery(() => draft.value.searchTerm);

  const packageOptions = computed<readonly ComboboxOption[]>(() =>
    Array.map(searchResult.value?.data ?? [], ({ name, version, description }) => {
      if (description === undefined) {
        return { value: name, label: name, meta: version };
      }

      return { value: name, label: name, meta: version, description };
    }),
  );

  return { searchResult, error, isError, isFetching, packageOptions, retrySearch };
};

const metadataErrorPlaceholder = Boolean.match({
  onTrue: () => 'Unavailable',
  onFalse: () => '—',
});

const usePackageVersionMetadata = (draft: Ref<ComparisonFormDraft>) => {
  const {
    data: packageMetadata,
    isError: isMetadataError,
    isFetching: isMetadataFetching,
    error: metadataError,
    refetch: retryMetadata,
  } = usePackageMetadataQuery(() => draft.value.selectedPackage);

  const versionCatalog = computed(() =>
    Option.fromUndefinedOr(packageMetadata.value).pipe(mapVersionCatalog, catalogOrEmpty),
  );

  const versionSelectDisabled = computed(
    Predicate.some<boolean | undefined>([
      () => isMetadataFetching.value,
      () => Predicate.isUndefined(packageMetadata.value),
      () => Array.isReadonlyArrayEmpty(versionCatalog.value.options),
    ]),
  );

  const versionPlaceholder = computed(() =>
    Boolean.match(isMetadataFetching.value, {
      onTrue: () => 'Loading…',
      onFalse: () => metadataErrorPlaceholder(isMetadataError.value),
    }),
  );

  return {
    packageMetadata,
    isMetadataError,
    isMetadataFetching,
    versionCatalog,
    versionSelectDisabled,
    versionPlaceholder,
    metadataRateLimitMessage: computed(() => rateLimitMessage(metadataError.value)),
    retryMetadata,
  };
};

const useVersionSelection = (draft: Ref<ComparisonFormDraft>, versionCatalog: ComputedRef<VersionCatalog>) => {
  const resolveSelection = Option.flatMap((selection: string) =>
    HashMap.get(versionCatalog.value.versionByOptionValue, selection),
  );

  const versionOptions = computed(() => versionCatalog.value.options);

  const selectedFromVersion = computed(() =>
    Option.fromNullOr(draft.value.fromVersionSelection).pipe(resolveSelection, Option.getOrNull),
  );

  const selectedToVersion = computed(() =>
    Option.fromNullOr(draft.value.toVersionSelection).pipe(resolveSelection, Option.getOrNull),
  );

  const toVersionOptions = computed(() =>
    createToVersionOptions(versionOptions.value, versionCatalog.value.versionByOptionValue, selectedFromVersion.value),
  );

  const canCompare = computed(
    Predicate.every<boolean | undefined>([
      () => Predicate.isNotNull(draft.value.selectedPackage),
      () => Predicate.isNotNull(selectedFromVersion.value),
      () => Predicate.isNotNull(selectedToVersion.value),
    ]),
  );

  const isInvalidTarget = Predicate.and(
    (current: Ref<ComparisonFormDraft>) => Predicate.isNotNull(current.value.toVersionSelection),
    (current) => !Array.some(toVersionOptions.value, (option) => option.value === current.value.toVersionSelection),
  );

  watch(selectedFromVersion, () => {
    if (isInvalidTarget(draft)) {
      // Vue owns the reactive draft; its synchronous watcher applies only the invalid-target decision.
      draft.value.toVersionSelection = null;
    }
  });

  return { versionOptions, toVersionOptions, selectedFromVersion, selectedToVersion, canCompare };
};

const setDefaultTargetVersion = (draft: Ref<ComparisonFormDraft>, metadata: ParsedPackageMetadata | undefined) => {
  const target = Option.fromUndefinedOr(metadata).pipe(
    Option.filter((value) => value.name === draft.value.selectedPackage),
    Option.flatMap((value) =>
      Option.fromUndefinedOr(value.distTags.latest).pipe(
        mapLatestSelection,
        Option.orElse(() => Array.head(value.versions).pipe(mapVersionSelection)),
      ),
    ),
  );

  // Vue owns the reactive draft; this synchronous watcher adapter applies the computed decision.
  Option.match(target, {
    onNone: () => undefined,
    onSome: (selection) => {
      draft.value.toVersionSelection = selection;
    },
  });
};

const useDefaultTargetVersion = (
  draft: Ref<ComparisonFormDraft>,
  packageMetadata: Ref<ParsedPackageMetadata | undefined>,
) => {
  watch(packageMetadata, (metadata) => setDefaultTargetVersion(draft, metadata));
};

export const useComparisonForm = () => {
  const state = useComparisonDraft();
  const search = usePackageSearchOptions(state.draft);
  const metadata = usePackageVersionMetadata(state.draft);
  const { versionCatalog, ...packageVersions } = metadata;
  const selection = useVersionSelection(state.draft, versionCatalog);

  useDefaultTargetVersion(state.draft, metadata.packageMetadata);

  return { ...state, ...search, ...packageVersions, ...selection, versionSearch };
};
