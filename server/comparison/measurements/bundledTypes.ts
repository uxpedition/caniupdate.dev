import { Array, Iterable, MutableHashMap, Predicate, Record, Schema, String } from 'effect';

import type { DeclaredPackageVersion } from '#shared/comparison/comparison.defs';
import type { PackageTarball } from '#shared/comparison/evidence/tarball.defs';
import type { BundledTypeEvidence } from '#shared/comparison/evidence/types.defs';

// Children are already decoded JSON; only the container shape needs narrowing at each level.
const isExportContainer = (value: Schema.Json | undefined): value is Schema.JsonObject | Schema.JsonArray =>
  Predicate.isObjectOrArray(value);

const hasWildcard = String.includes('*');

const isJavaScriptTarget = Schema.is(Schema.String.check(Schema.isPattern(/\.[cm]?js$/)));

const stripRelativePrefix = String.replace(/^\.\//, '');

const declarationPath = String.replace(/\.([cm]?)js$/, '.d.$1ts');

const isVersionedTypeCondition = String.startsWith('types@');

function collectTargets(
  targets: MutableHashMap.MutableHashMap<string, true>,
  value: Schema.Json | undefined,
): MutableHashMap.MutableHashMap<string, true> {
  if (Predicate.isString(value)) {
    return !hasWildcard(value) && isJavaScriptTarget(value)
      ? MutableHashMap.set(targets, stripRelativePrefix(value), true)
      : targets;
  }

  if (!isExportContainer(value)) return targets;

  if (Array.isArray<Schema.Json | undefined>(value)) return Array.reduce(value, targets, collectTargets);

  return Record.reduce(value, targets, (collected, child, condition) =>
    condition === 'types' || isVersionedTypeCondition(condition) || hasWildcard(condition)
      ? collected
      : collectTargets(collected, child),
  );
}

/** Exact file matches are hints, not a TypeScript resolver or a coverage check. */
export function getBundledTypeEvidence(
  format: DeclaredPackageVersion['moduleFormat'],
  tarball: PackageTarball,
): BundledTypeEvidence {
  if (tarball.status === 'unavailable') return { status: 'unavailable', matchedTargetCount: null };

  // MutableHashMap.keys iterates without the array copies made by MutableHashSet in Effect 4.0.5.
  const targets = MutableHashMap.empty<string, true>();

  if (format.exports === undefined) {
    collectTargets(targets, format.main);
    collectTargets(targets, format.module);
  } else collectTargets(targets, format.exports);

  if (MutableHashMap.size(targets) === 0) return { status: tarball.status, matchedTargetCount: 0 };

  const files = Array.reduce(tarball.files, MutableHashMap.empty<string, true>(), (collected, file) =>
    file.type === 'file' ? MutableHashMap.set(collected, file.path, true) : collected,
  );

  const matchedTargetCount = Iterable.countBy(
    MutableHashMap.keys(targets),
    (target) => MutableHashMap.has(files, target) && MutableHashMap.has(files, declarationPath(target)),
  );

  return { status: tarball.status, matchedTargetCount };
}
