import { Array as Arr, Boolean as Bool, Match, Option, Predicate } from 'effect';

import type { ParsedPackageMetadata } from '#shared/comparison/package/package.defs';

import type { SurfaceComparison, SurfaceEntry, SurfaceVersion } from './packageSurface.defs';
import {
  hasBundledTypesEvidence,
  typesPackageName,
  withExternalTypes,
  type SurfaceBadge,
} from './packageSurfaceBadges';

const isRoot = (entry: SurfaceEntry) => entry.key === '.';

const hasHref = (badge: SurfaceBadge) => Predicate.isTruthy(badge.href);

const hasBundledTypes = (version: SurfaceVersion) => hasBundledTypesEvidence(version.badges);

const findRoot = Arr.findFirst<SurfaceEntry>(isRoot);

const findExternalTypes = Arr.findFirst<SurfaceBadge>(hasHref);

const noExternalTypes = () => null;

const emptyPackageName = () => '';

const rootPath = (entry: SurfaceEntry) => entry.path;

export const nextOpenSurfaceBadge = Match.type<{
  current: string | null;
  name: string;
  isOpen: boolean;
}>().pipe(
  Match.when({ isOpen: true }, ({ name }) => name),
  Match.when(
    ({ current, name }) => current === name,
    () => null,
  ),
  Match.orElse(({ current }) => current),
);

export function surfaceRoot(entries: readonly SurfaceEntry[]): SurfaceEntry | undefined {
  return Option.getOrUndefined(findRoot(entries));
}

export function externalTypesBadge(badges: readonly SurfaceBadge[]): SurfaceBadge | undefined {
  return Option.getOrUndefined(findExternalTypes(badges));
}

export function externalTypesPackageName(
  surface: SurfaceComparison,
  root: () => SurfaceEntry | undefined,
): string | null {
  // Read both versions before the bundled-evidence predicates short-circuit.
  return Bool.match(Arr.every([surface.from, surface.to], hasBundledTypes), {
    onTrue: noExternalTypes,
    onFalse: () =>
      typesPackageName(Option.getOrElse(Option.map(Option.fromUndefinedOr(root()), rootPath), emptyPackageName)),
  });
}

export function surfaceVersionsWithExternalTypes(
  surface: SurfaceComparison,
  metadata: () => ParsedPackageMetadata | undefined,
  externalTypesName: () => string | null,
): SurfaceVersion[] {
  const matchingMetadata = {
    onTrue: () => Option.getOrNull(Option.fromUndefinedOr(metadata())),
    onFalse: noExternalTypes,
  };

  return Arr.map([surface.from, surface.to], (version) => ({
    ...version,
    badges: withExternalTypes(
      version.badges,
      Bool.match(metadata()?.name === externalTypesName(), matchingMetadata),
      version.version,
    ),
  }));
}
