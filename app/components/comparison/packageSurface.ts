import {
  Array as Arr,
  HashSet,
  Iterable,
  MutableHashMap,
  Number as Num,
  Option,
  Order,
  Predicate,
  String as Str,
} from 'effect';

import type {
  DeclaredPackageVersion,
  MeasuredPackageVersion,
  PackageMeasurementsResponse,
} from '#shared/comparison/comparison.defs';

import type { SurfaceComparison, SurfaceEntry, SurfaceSide } from './packageSurface.defs';
import { packageSurfaceBadges } from './packageSurfaceBadges';
import {
  declarationBranches,
  exportDeclarations,
  pathBranches,
  versionSurface,
  type ExportMap,
  type ModuleFormat,
} from './packageSurfaceMetadata';
import { loadingUsage } from './packageSurfaceUsage';

type SurfaceMeasurement = Pick<MeasuredPackageVersion, 'name' | 'version' | 'bundledTypes'>;

type SurfaceMeasurements = Pick<PackageMeasurementsResponse, 'packageName'> & {
  from: SurfaceMeasurement;
  to: SurfaceMeasurement;
};

export const isAvailableSurfaceSummary = (
  summary: SurfaceComparison['summary'],
): summary is Extract<SurfaceComparison['summary'], { status: 'available' }> =>
  Str.Equivalence(summary.status, 'available');

const isSubpath = Str.startsWith('./');

const isPattern = Str.includes('*');

// Pinned indexOf allocates an Option and variable slice/prefix/suffix operators are curried-only.
// Effect's native String constructor preserves the raw index and avoids per-pattern operator allocation.
const firstStar = (pattern: string): number => Str.String.prototype.indexOf.call(pattern, '*');

const removePrefix = Str.slice(2);

const pathParts = Str.split('/');

const joinPatterns = Arr.join(', ');

const treeOrder = Order.mapInput(
  Order.Array(Order.String),
  (item: { key: string; parts: readonly string[] }) => item.parts,
);

const appendPath = (prefix: string, part: string) => `${prefix}/${part}`;

const ancestorPaths = (key: string) =>
  isSubpath(key) ? Iterable.scan(pathParts(removePrefix(key)), '.', appendPath) : Iterable.of(key);

const sortKey = (key: string) => ({ key, parts: pathParts(key) });

function matchesMeasurementPair(
  from: DeclaredPackageVersion,
  to: DeclaredPackageVersion,
  measured: SurfaceMeasurements,
): boolean {
  return (
    Str.Equivalence(measured.packageName, from.name) &&
    Str.Equivalence(from.name, to.name) &&
    Str.Equivalence(measured.from.name, from.name) &&
    Str.Equivalence(measured.from.version, from.version) &&
    Str.Equivalence(measured.to.name, to.name) &&
    Str.Equivalence(measured.to.version, to.version)
  );
}

function matchingPatterns(key: string, map: ExportMap): string[] {
  if (MutableHashMap.has(map, key)) return [];

  // Declarations use only the first star, not filesystem glob semantics.
  return Arr.filter(MutableHashMap.keys(map), (pattern) => {
    const star = firstStar(pattern);

    return (
      Num.isGreaterThanOrEqualTo(star, 0) &&
      Str.String.prototype.startsWith.call(key, Str.String.prototype.slice.call(pattern, 0, star)) &&
      Str.String.prototype.endsWith.call(key, Str.String.prototype.slice.call(pattern, Num.increment(star))) &&
      Num.isGreaterThanOrEqualTo(Str.length(key), Num.decrement(Str.length(pattern)))
    );
  });
}

function declarationLabel(key: string, format: ModuleFormat, map: ExportMap): string {
  const declaration = MutableHashMap.get(map, key);

  if (Option.isNone(declaration)) {
    if (Arr.isReadonlyArrayNonEmpty(matchingPatterns(key, map))) return 'Pattern may apply';

    return Predicate.isUndefined(format.exports) ? 'No export map' : 'Not mapped';
  }

  if (Predicate.isNull(declaration.value)) return 'Blocked';

  return Arr.isReadonlyArrayNonEmpty(declarationBranches(declaration.value)) ? 'Mapped' : 'Cannot determine';
}

function side(path: string, key: string, format: ModuleFormat, map: ExportMap): SurfaceSide {
  const value = Option.getOrUndefined(MutableHashMap.get(map, key));
  const { entries, types } = pathBranches(key, format, map);

  const label = declarationLabel(key, format, map);
  const importUsage = loadingUsage(path, 'import', entries, format);
  const requireUsage = loadingUsage(path, 'require', entries, format);
  const patterns = matchingPatterns(key, map);
  const explanation = uncertainUsage(label, Arr.length(entries), patterns);

  if (explanation) {
    importUsage.label = requireUsage.label = Str.Equivalence(label, 'No export map') ? 'Cannot determine' : label;
    importUsage.detail = requireUsage.detail = explanation;
  }

  return {
    label,
    import: importUsage,
    require: requireUsage,
    types,
    // Native JSON preserves declaration order and undefined-in-array signature semantics.
    signature: JSON.stringify([
      label,
      value,
      Str.Equivalence(key, '.')
        ? [format.main, format.module, format.types, format.typings, format.typesVersions]
        : null,
      format.type,
      Arr.map(patterns, (pattern) => [pattern, Option.getOrUndefined(MutableHashMap.get(map, pattern))]),
    ]),
  };
}

function uncertainUsage(label: string, count: number, patterns: readonly string[]): string | undefined {
  if (Str.Equivalence(label, 'No export map') && Num.Equivalence(count, 0)) {
    return 'No explicit export map. Legacy file resolution may allow this path; metadata alone does not establish how to load it.';
  }

  if (Str.Equivalence(label, 'Pattern may apply')) {
    return `Matching export patterns: ${joinPatterns(patterns)}. Inspect the pattern rows; files and pattern resolution have not been checked.`;
  }

  if (Str.Equivalence(label, 'Cannot determine')) {
    return 'The declaration has no recognized loading target. Support cannot be established from this metadata.';
  }

  return undefined;
}

function pathEntry(
  key: string,
  explicit: HashSet.HashSet<string>,
  from: DeclaredPackageVersion,
  to: DeclaredPackageVersion,
  fromMap: ExportMap,
  toMap: ExportMap,
): SurfaceEntry {
  const path = Str.Equivalence(key, '.') ? from.name : `${from.name}/${removePrefix(key)}`;
  const before = side(path, key, from.moduleFormat, fromMap);
  const after = side(path, key, to.moduleFormat, toMap);
  const kind = !HashSet.has(explicit, key) ? 'group' : isPattern(key) ? 'pattern' : 'entry';

  return {
    key,
    path,
    depth: Str.Equivalence(key, '.') ? 0 : Arr.length(pathParts(removePrefix(key))),
    kind,
    from: before,
    to: after,
  };
}

function exportChanges(
  entries: readonly SurfaceEntry[],
  from: SurfaceComparison['from'],
  to: SurfaceComparison['to'],
): SurfaceComparison['summary'] {
  if (Predicate.isNull(from.exportCount) || Predicate.isNull(to.exportCount)) {
    return {
      status: 'unavailable',
      reason: 'Export changes cannot be counted because one or both versions do not provide a complete export list.',
    };
  }

  const before = HashSet.fromIterable(from.exportKeys);
  const after = HashSet.fromIterable(to.exportKeys);

  const counts: Extract<SurfaceComparison['summary'], { status: 'available' }> = {
    status: 'available',
    same: 0,
    changed: 0,
    added: 0,
    removed: 0,
  };

  return Arr.reduce(entries, counts, (counts, entry) => {
    if (HashSet.has(before, entry.key) && HashSet.has(after, entry.key)) {
      const field = Str.Equivalence(entry.from.signature, entry.to.signature) ? 'same' : 'changed';
      counts[field] = Num.increment(counts[field]);
    } else if (HashSet.has(after, entry.key)) counts.added = Num.increment(counts.added);
    else if (HashSet.has(before, entry.key)) counts.removed = Num.increment(counts.removed);

    return counts;
  });
}

export function buildPackageSurface(
  from: DeclaredPackageVersion,
  to: DeclaredPackageVersion,
  measurements?: SurfaceMeasurements,
): SurfaceComparison {
  const measured = measurements && matchesMeasurementPair(from, to, measurements) ? measurements : undefined;
  const fromMap = exportDeclarations(from.moduleFormat.exports);
  const toMap = exportDeclarations(to.moduleFormat.exports);

  const explicit = HashSet.fromIterable(
    Iterable.appendAll(Iterable.appendAll(Iterable.of('.'), MutableHashMap.keys(fromMap)), MutableHashMap.keys(toMap)),
  );

  const keys = HashSet.fromIterable(Iterable.flatMap(explicit, ancestorPaths));

  const entries = Arr.map(Arr.sort(Iterable.map(keys, sortKey), treeOrder), ({ key }) =>
    pathEntry(key, explicit, from, to, fromMap, toMap),
  );

  const fromVersion = versionSurface(
    from,
    fromMap,
    packageSurfaceBadges(from.moduleFormat, measured?.from.bundledTypes),
  );

  const toVersion = versionSurface(to, toMap, packageSurfaceBadges(to.moduleFormat, measured?.to.bundledTypes));

  return { entries, from: fromVersion, to: toVersion, summary: exportChanges(entries, fromVersion, toVersion) };
}
