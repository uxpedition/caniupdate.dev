import { Array as Arr, HashSet, Iterable, Match, MutableHashMap, Order, Record, type Schema } from 'effect';

import type { DeclaredPackageVersion } from '#shared/comparison/comparison.defs';

const EMPTY_VALUE = 'None declared';

// Native JSON preserves property order, undefined omission and the toJSON/error protocol; a schema codec changes them.
export const formatJson = Match.type<Schema.Json | undefined>().pipe(
  Match.whenOr(null, undefined, () => 'Not declared'),
  Match.orElse((value) => JSON.stringify(value, null, 2)),
);

const joinLines = Arr.join('\n');

export const formatEntries = (entries: readonly string[]): string =>
  Arr.isReadonlyArrayEmpty(entries) ? EMPTY_VALUE : joinLines(entries);

// Locale ordering is not code-point ordering; stable ties retain declaration order.
const localeOrder: Order.Order<string> = (left, right) => {
  const compared = left.localeCompare(right);

  return compared < 0 ? -1 : compared > 0 ? 1 : 0;
};

const entryOrder = Order.mapInput(localeOrder, (entry: readonly [string, string]) => entry[0]);

const sortEntries = Arr.sort(entryOrder);

const entryLabel = ([name, value]: readonly [string, string]): string => `${name}: ${value}`;

const entryLabels = Arr.map(entryLabel);

const optionalRequirement = (
  requirements: MutableHashMap.MutableHashMap<string, string>,
  range: string,
  name: string,
) => MutableHashMap.set(requirements, name, `${range} · optional`);

const runtimeRequirement = (requirements: MutableHashMap.MutableHashMap<string, string>, range: string, name: string) =>
  MutableHashMap.set(requirements, name, range);

export const formatRequirements = (version: DeclaredPackageVersion): string => {
  // The fresh accumulator retains insertion order when optional declarations overwrite runtime declarations.
  const requirements = Record.reduce(version.dependencies, MutableHashMap.empty<string, string>(), runtimeRequirement);
  Record.reduce(version.optionalDependencies, requirements, optionalRequirement);

  return formatEntries(entryLabels(sortEntries(requirements)));
};

export const formatPeers = (version: DeclaredPackageVersion): string => {
  const optionalPeers = HashSet.fromIterable(version.optionalPeers);

  return formatEntries(
    Arr.map(
      sortEntries(Iterable.fromRecord(version.peerDependencies)),
      ([name, range]) => `${name}: ${range}${HashSet.has(optionalPeers, name) ? ' · optional' : ''}`,
    ),
  );
};

const moduleFields = ['type', 'main', 'module'] as const;

const typeFields = ['types', 'typings', 'typesVersions'] as const;

export const formatModule = (version: DeclaredPackageVersion): string => {
  const values: string[] = [];

  return formatEntries(
    Arr.reduce(moduleFields, values, (entries, name) => {
      const value = version.moduleFormat[name];

      if (value !== undefined) entries.push(`${name}: ${value}`);

      return entries;
    }),
  );
};

export const formatTypes = (version: DeclaredPackageVersion): string => {
  const values: string[] = [];

  return formatEntries(
    Arr.reduce(typeFields, values, (entries, name) => {
      if (name === 'typesVersions') {
        const value = version.moduleFormat.typesVersions;

        if (value !== undefined) entries.push(`typesVersions:\n${formatJson(value)}`);
      } else {
        const value = version.moduleFormat[name];

        if (value !== undefined) entries.push(`${name}: ${value}`);
      }

      return entries;
    }),
  );
};

export const formatScripts = (version: DeclaredPackageVersion): string =>
  formatEntries(entryLabels(sortEntries(Iterable.fromRecord(version.installScriptCommands))));
