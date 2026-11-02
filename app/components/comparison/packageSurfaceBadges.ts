import { Array as Arr, Boolean as Bool, MutableHashMap, Predicate, Schema, String as Str } from 'effect';

import type { BundledTypeEvidence } from '#shared/comparison/evidence/types.defs';
import type { ParsedPackageMetadata } from '#shared/comparison/package/package.defs';

import type { SurfaceBranch } from './packageSurface.defs';
import { declarationBranches, exportDeclarations, type ModuleFormat } from './packageSurfaceMetadata';

export type SurfaceBadge = {
  name: 'ESM' | 'CJS' | 'TYPES';
  confidence: 'strong' | 'possible';
  detail: string;
  source?: 'archive';
  warning?: 'deprecated-external-types';
  packageName?: string;
  href?: string;
};

const isMjs = Str.endsWith('.mjs');

const isCjs = Str.endsWith('.cjs');

const isJs = Str.endsWith('.js');

const isCts = Str.endsWith('.cts');

const isTypesVersion = Str.startsWith('types@');

const isTypesPackage = Str.startsWith('@types/');

const isScoped = Str.startsWith('@');

const unScope = Str.slice(1);

const encodeTypesScope = Str.replace('/', '__');

const isDeclaration: (value: string) => boolean = Schema.is(Schema.String.check(Schema.isPattern(/\.d\.[cm]?ts$/)));

const isTypeScript: (value: string) => boolean = Schema.is(Schema.String.check(Schema.isPattern(/\.[cm]ts$/)));

const hasExtension: (value: string) => boolean = Schema.is(Schema.String.check(Schema.isPattern(/\.[^/]+$/)));

const isTypeCondition = Predicate.or(Schema.is(Schema.Literal('types')), isTypesVersion);

const isTypesBadgeName = Schema.is(Schema.Literal('TYPES'));

const isModule = Schema.is(Schema.Literal('module'));

const isCommonjs = Schema.is(Schema.Literal('commonjs'));

const isExplicitType = Schema.is(Schema.Literals(['module', 'commonjs']));

const isArchive = Schema.is(Schema.Literal('archive'));

const isUnavailable = Schema.is(Schema.Literal('unavailable'));

const isZero = Schema.is(Schema.Literal(0));

const hasText = (value: string | null | undefined): value is string => Bool.Boolean(value);

const hasTarget = ({ target }: SurfaceBranch) => Bool.Boolean(target);

const isBundledTypes = Predicate.and(
  (badge: SurfaceBadge) => isTypesBadgeName(badge.name),
  Predicate.or(
    (badge: SurfaceBadge) => isStrong(badge.confidence),
    (badge: SurfaceBadge) => isArchive(badge.source),
  ),
);

const isNotTypes = Predicate.not((badge: SurfaceBadge) => isTypesBadgeName(badge.name));

const isStrong = Schema.is(Schema.Literal('strong'));

const hasEsmCondition = Predicate.or(Arr.contains<string>('import'), Arr.contains<string>('module'));

const badgeOrder = ['ESM', 'CJS', 'TYPES'] as const;

const exportBranches = Arr.flatMap((value: Schema.Json) => declarationBranches(value));

const fieldTypesBadges = Arr.flatMap(declaredTypesBadge);

const retainStrongerBadge = (badges: Partial<Record<SurfaceBadge['name'], SurfaceBadge>>, badge: SurfaceBadge) => {
  if (Bool.not(isStrong(badges[badge.name]?.confidence))) badges[badge.name] = badge;

  return badges;
};

function evidence(name: SurfaceBadge['name'], confidence: SurfaceBadge['confidence'], reason: string): SurfaceBadge {
  return {
    name,
    confidence,
    detail: `${reason} Metadata only; published files and runtime compatibility have not been verified.`,
  };
}

function ambiguousFormatBadges(target: string, conditions: readonly string[]): SurfaceBadge[] {
  const badges: SurfaceBadge[] = [];
  const esmHint = hasEsmCondition(conditions);

  if (esmHint)
    badges.push(
      evidence('ESM', 'possible', `${target} has an ESM-oriented condition without an explicit file format.`),
    );

  if (Arr.contains(conditions, 'require') || (!esmHint && (isJs(target) || Arr.contains(conditions, 'main')))) {
    badges.push(
      evidence('CJS', 'possible', `${target} may use CommonJS conventions, but its file format is not explicit.`),
    );
  }

  return badges;
}

function explicitFormatEvidence(target: string, type: ModuleFormat['type']): SurfaceBadge | null {
  if (isMjs(target)) return evidence('ESM', 'strong', `${target} explicitly declares the file format.`);

  if (isCjs(target)) return evidence('CJS', 'strong', `${target} explicitly declares the file format.`);

  if (isJs(target) && isExplicitType(type)) {
    return evidence(
      isModule(type) ? 'ESM' : 'CJS',
      'strong',
      `${target} uses the package's explicit type: ${type}. Nested package rules may differ.`,
    );
  }

  return null;
}

function entryBadges({ target, conditions }: SurfaceBranch, type: ModuleFormat['type']): SurfaceBadge[] {
  if (!hasText(target)) return [];

  if (isDeclaration(target) || Arr.some(conditions, isTypeCondition)) {
    return [evidence('TYPES', 'strong', `Type declarations point to ${target}.`)];
  }

  const explicit = explicitFormatEvidence(target, type);

  if (Predicate.isNotNull(explicit)) return [explicit];

  if (isTypeScript(target)) {
    return [
      evidence(
        isCts(target) ? 'CJS' : 'ESM',
        'possible',
        `${target} is a TypeScript source target; loading depends on tooling.`,
      ),
    ];
  }

  return isJs(target) || Bool.not(hasExtension(target)) ? ambiguousFormatBadges(target, conditions) : [];
}

function manifestBadges(format: ModuleFormat, entries: readonly SurfaceBranch[]): SurfaceBadge[] {
  const badges = fieldTypesBadges([format.types, format.typings]);

  if (hasText(format.module))
    badges.push(...entryBadges({ conditions: ['module'], target: format.module }, format.type));

  if (
    !Arr.isReadonlyArrayNonEmpty(entries) &&
    Predicate.isUndefined(format.exports) &&
    (isModule(format.type) || isCommonjs(format.type))
  ) {
    badges.push(
      evidence(
        isModule(format.type) ? 'ESM' : 'CJS',
        'possible',
        `The package declares type: ${format.type}, but no entry target is listed.`,
      ),
    );
  }

  if (Arr.some(declarationBranches(format.typesVersions), hasTarget)) {
    badges.push(
      evidence(
        'TYPES',
        'possible',
        'Compiler-version mappings suggest type declarations; coverage depends on TypeScript and resolution settings.',
      ),
    );
  }

  return badges;
}

function archiveTypesBadge(bundledTypes?: BundledTypeEvidence): SurfaceBadge | null {
  if (
    Predicate.isNullish(bundledTypes) ||
    isUnavailable(bundledTypes.status) ||
    isZero(bundledTypes.matchedTargetCount)
  )
    return null;

  return {
    name: 'TYPES',
    confidence: 'possible',
    source: 'archive',
    detail: `Matching declaration files were found for ${bundledTypes.matchedTargetCount} JavaScript entry targets in this published release. Type resolution, correctness, and coverage of all exports have not been verified.`,
  };
}

export function packageSurfaceBadges(format: ModuleFormat, bundledTypes?: BundledTypeEvidence): SurfaceBadge[] {
  const entries = exportBranches(Arr.fromIterable(MutableHashMap.values(exportDeclarations(format.exports))));

  if (Predicate.isUndefined(format.exports) && hasText(format.main))
    entries.push({ conditions: ['main'], target: format.main });

  const initial: Partial<Record<SurfaceBadge['name'], SurfaceBadge>> = {};

  const badges = Arr.reduce(
    Arr.appendAll(
      Arr.flatMap(entries, (entry) => entryBadges(entry, format.type)),
      manifestBadges(format, entries),
    ),
    initial,
    retainStrongerBadge,
  );

  const shipped = archiveTypesBadge(bundledTypes);

  if (Predicate.isNotNull(shipped) && Bool.not(isStrong(badges.TYPES?.confidence))) badges.TYPES = shipped;

  return Arr.flatMap(badgeOrder, (name) => {
    const badge = badges[name];

    return Predicate.isUndefined(badge) ? [] : [badge];
  });
}

export function typesPackageName(name: string): string | null {
  if (Str.isEmpty(name) || isTypesPackage(name)) return null;

  return `@types/${isScoped(name) ? encodeTypesScope(unScope(name)) : name}`;
}

export function hasBundledTypesEvidence(badges: readonly SurfaceBadge[]): boolean {
  return Arr.some(badges, isBundledTypes);
}

export function withExternalTypes(
  badges: readonly SurfaceBadge[],
  metadata: Pick<ParsedPackageMetadata, 'name' | 'latestRelease'> | null,
  comparedVersion: string,
): readonly SurfaceBadge[] {
  if (Predicate.isNullish(metadata) || hasBundledTypesEvidence(badges)) return badges;

  const packageName = metadata.name;
  const notice = metadata.latestRelease?.deprecated;
  const deprecation = Predicate.isUndefined(notice) ? undefined : Str.trim(notice);

  const detail = hasText(deprecation)
    ? `The latest release, ${packageName}@${metadata.latestRelease?.version}, is deprecated. Check whether package version ${comparedVersion} needs external types and which @types version applies. Maintainer notice: ${deprecation}`
    : `${packageName} exists. Check its supported package versions; compatibility with package version ${comparedVersion} has not been verified.`;

  const external: SurfaceBadge = {
    name: 'TYPES',
    confidence: 'possible',
    detail,
    packageName,
    href: `https://npmx.dev/package/${packageName}`,
  };

  if (hasText(deprecation)) external.warning = 'deprecated-external-types';

  return Arr.append(Arr.filter(badges, isNotTypes), external);
}

function declaredTypesBadge(target: string | undefined): SurfaceBadge[] {
  return Bool.Boolean(target) ? [evidence('TYPES', 'strong', `The package declares bundled types at ${target}.`)] : [];
}
