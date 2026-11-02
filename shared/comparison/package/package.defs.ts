import { Array, Number, Option, Predicate, Record, Schema, String } from 'effect';

import { sortSemverDescendingInPlace } from './compareSemver';

const PACKAGE_NAME_MAX_LENGTH = 214;

const PACKAGE_NAME_STRUCTURE_PATTERN = /^(?:@[^/.][^/]*\/)?[^/.][^/]*$/;

const stripScopeMarker = String.slice(1);

const hasScopeMarker = String.startsWith('@');

// URI component encoding is the npm segment admission contract, including native malformed-surrogate errors.
const hasUrlSafeSegments = Array.every<string>((segment) => encodeURIComponent(segment) === segment);

const findEngineSeparator = String.indexOf(' ');

const filterPresentRelease = Option.filter(Boolean);

const trimDescription = Option.map(String.trim);

const filterNonemptyDescription = Option.filter(String.isNonEmpty);

export const PackageNameSchema = Schema.String.check(
  Schema.isMaxLength(PACKAGE_NAME_MAX_LENGTH),
  Schema.isPattern(PACKAGE_NAME_STRUCTURE_PATTERN),
  Schema.makeFilter(
    (name: string) => hasUrlSafeSegments(String.split(hasScopeMarker(name) ? stripScopeMarker(name) : name, '/')),
    { expected: 'a URL-safe package name' },
  ),
);

export const PackageMetadataRequestSchema = Schema.Struct({ packageName: PackageNameSchema });

const RegistryPackageDistSchema = Schema.Struct({
  tarball: Schema.String,
  shasum: Schema.String,
  integrity: Schema.optionalKey(Schema.String),
  unpackedSize: Schema.optionalKey(Schema.Number),
  fileCount: Schema.optionalKey(Schema.Number),
});

const RegistryPackageVersionSchema = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  dist: RegistryPackageDistSchema,
  deprecated: Schema.optionalKey(Schema.String),
});

export const RegistryPackageMetadataSchema = Schema.Struct({
  name: Schema.String,
  modified: Schema.String,
  'dist-tags': Schema.Record(Schema.String, Schema.String),
  versions: Schema.Record(Schema.String, RegistryPackageVersionSchema),
});

export type RegistryPackageMetadata = typeof RegistryPackageMetadataSchema.Type;

export const ParsedPackageMetadataSchema = Schema.Struct({
  name: Schema.String,
  modified: Schema.String,
  distTags: Schema.Record(Schema.String, Schema.String),
  versions: Schema.Array(Schema.String),
  latestRelease: Schema.optionalKey(
    Schema.Struct({
      version: Schema.String,
      deprecated: Schema.optionalKey(Schema.String),
    }),
  ),
});

export type ParsedPackageMetadata = typeof ParsedPackageMetadataSchema.Type;

type PackageMetadataResult = { -readonly [Key in keyof ParsedPackageMetadata]: ParsedPackageMetadata[Key] };

type LatestPackageRelease = {
  -readonly [Key in keyof NonNullable<ParsedPackageMetadata['latestRelease']>]: NonNullable<
    ParsedPackageMetadata['latestRelease']
  >[Key];
};

export function toPackageMetadata(response: RegistryPackageMetadata): ParsedPackageMetadata {
  const versions = Record.collect(response.versions, (_, { version }) => version);
  sortSemverDescendingInPlace(versions);

  const latestVersion = response['dist-tags'].latest;

  // Direct lookup preserves the registry dictionary's existing property semantics.
  const latest = Option.fromUndefinedOr(
    latestVersion === undefined ? undefined : response.versions[latestVersion],
  ).pipe(filterPresentRelease);

  const metadata: PackageMetadataResult = {
    name: response.name,
    modified: response.modified,
    distTags: response['dist-tags'],
    versions,
  };

  return Option.match(latest, {
    onNone: () => metadata,
    onSome: (release) => {
      const latestRelease: LatestPackageRelease = { version: release.version };

      if (release.deprecated !== undefined) latestRelease.deprecated = release.deprecated;

      metadata.latestRelease = latestRelease;

      return metadata;
    },
  });
}

const RegistryPackageLicenseSchema = Schema.Struct({
  type: Schema.String,
  url: Schema.optionalKey(Schema.String),
});

export const RegistryVersionManifestSchema = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  description: Schema.optionalKey(Schema.String),
  // Enrichment validates optional source metadata independently; malformed values must not discard npm/OSV facts.
  repository: Schema.optionalKey(Schema.Unknown),
  gitHead: Schema.optionalKey(Schema.Unknown),
  dist: RegistryPackageDistSchema,
  license: Schema.optionalKey(Schema.Union([Schema.String, RegistryPackageLicenseSchema])),
  licenses: Schema.optionalKey(Schema.Array(RegistryPackageLicenseSchema)),
  deprecated: Schema.optionalKey(Schema.String),
  engines: Schema.optionalKey(Schema.Union([Schema.Record(Schema.String, Schema.String), Schema.Array(Schema.String)])),
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  peerDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  optionalDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  peerDependenciesMeta: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Struct({ optional: Schema.optionalKey(Schema.Boolean) })),
  ),
  scripts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  type: Schema.optionalKey(Schema.String),
  main: Schema.optionalKey(Schema.String),
  module: Schema.optionalKey(Schema.String),
  exports: Schema.optionalKey(Schema.Json),
  types: Schema.optionalKey(Schema.String),
  typings: Schema.optionalKey(Schema.String),
  typesVersions: Schema.optionalKey(Schema.Json),
});

export type RegistryVersionManifest = typeof RegistryVersionManifestSchema.Type;

// An unused manifest field must not prevent resolving a different, valid mapping.
export const PublishedModuleManifestSchema = Schema.Struct({
  name: Schema.optionalKey(Schema.Json),
  main: Schema.optionalKey(Schema.Json),
  exports: Schema.optionalKey(Schema.Json),
  imports: Schema.optionalKey(Schema.Json),
});

export type PublishedModuleManifest = typeof PublishedModuleManifestSchema.Type;

const INSTALL_SCRIPT_NAMES = ['preinstall', 'install', 'postinstall'] as const;

const ParsedPackageDistSchema = Schema.Struct({
  tarball: Schema.String,
  integrity: Schema.optionalKey(Schema.String),
  unpackedSize: Schema.optionalKey(Schema.Number),
  fileCount: Schema.optionalKey(Schema.Number),
});

const ParsedPackageModuleFormatSchema = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  main: Schema.optionalKey(Schema.String),
  module: Schema.optionalKey(Schema.String),
  exports: Schema.optionalKey(Schema.Json),
  types: Schema.optionalKey(Schema.String),
  typings: Schema.optionalKey(Schema.String),
  typesVersions: Schema.optionalKey(Schema.Json),
});

export const ParsedPackageVersionSchema = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  description: Schema.optionalKey(Schema.String),
  dist: ParsedPackageDistSchema,
  licenses: Schema.Array(Schema.String),
  deprecated: Schema.Boolean,
  deprecationMessage: Schema.optionalKey(Schema.String),
  engines: Schema.Record(Schema.String, Schema.String),
  dependencies: Schema.Record(Schema.String, Schema.String),
  peerDependencies: Schema.Record(Schema.String, Schema.String),
  optionalDependencies: Schema.Record(Schema.String, Schema.String),
  optionalPeers: Schema.Array(Schema.String),
  installScripts: Schema.Array(Schema.String),
  installScriptCommands: Schema.Record(Schema.String, Schema.String),
  moduleFormat: ParsedPackageModuleFormatSchema,
});

export type ParsedPackageVersion = typeof ParsedPackageVersionSchema.Type;

// Keep the readonly-array refinement while reusing Effect's category guard without scanning or copying the list.
const isEngineDeclarationList: (
  engines: NonNullable<RegistryVersionManifest['engines']>,
) => engines is readonly string[] = Array.isArray;

// A bare engine name declares support without a version constraint, which is kept as an empty constraint.
const toEngines = (engines: RegistryVersionManifest['engines']): Record<string, string> => {
  if (engines === undefined) {
    return {};
  }

  if (!isEngineDeclarationList(engines)) {
    return engines;
  }

  return Record.fromIterableWith(engines, (declaration) => {
    const separator = findEngineSeparator(declaration);

    if (Option.isNone(separator)) return [declaration, ''];

    return [
      String.slice(0, separator.value)(declaration),
      String.trim(String.slice(Number.increment(separator.value))(declaration)),
    ];
  });
};

const toLicenses = (manifest: RegistryVersionManifest): readonly string[] => {
  if (manifest.license !== undefined) {
    return [Predicate.isString(manifest.license) ? manifest.license : manifest.license.type];
  }

  return Array.reduce(manifest.licenses ?? [], Array.empty<string>(), (licenses, { type }) => {
    if (String.isNonEmpty(type)) licenses.push(type);

    return licenses;
  });
};

// Published descriptions are free text: some versions carry none and others pad or blank the value.
const toDescription = (manifest: RegistryVersionManifest): string | undefined =>
  Option.fromUndefinedOr(manifest.description).pipe(trimDescription, filterNonemptyDescription, Option.getOrUndefined);

const toOptionalPeers = (peerDependenciesMeta: RegistryVersionManifest['peerDependenciesMeta']): readonly string[] =>
  Record.reduce(peerDependenciesMeta ?? {}, Array.empty<string>(), (optionalPeers, meta, peerName) => {
    if (meta.optional === true) optionalPeers.push(peerName);

    return optionalPeers;
  });

// Fold only the selected fields; undefined is absent, while empty strings, zero and JSON null remain declared.
const pickDefined = <T, K extends keyof T>(source: T, keys: readonly K[]): Partial<Pick<T, K>> => {
  const fields: Partial<Pick<T, K>> = {};

  return Array.reduce(keys, fields, (result, key) => {
    if (source[key] !== undefined) result[key] = source[key];

    return result;
  });
};

const DIST_FIELDS = ['integrity', 'unpackedSize', 'fileCount'] as const;

const MODULE_FIELDS = ['type', 'main', 'module', 'exports', 'types', 'typings', 'typesVersions'] as const;

type PackageDistResult = { -readonly [Key in keyof ParsedPackageVersion['dist']]: ParsedPackageVersion['dist'][Key] };

const toPackageDist = (dist: RegistryVersionManifest['dist']): ParsedPackageVersion['dist'] => {
  const result: PackageDistResult = { tarball: dist.tarball };

  return Array.reduce(
    DIST_FIELDS,
    result,
    <Key extends (typeof DIST_FIELDS)[number]>(result: PackageDistResult, key: Key) => {
      if (dist[key] !== undefined) result[key] = dist[key];

      return result;
    },
  );
};

const toModuleFormat = (manifest: RegistryVersionManifest): ParsedPackageVersion['moduleFormat'] =>
  pickDefined(manifest, MODULE_FIELDS);

const toInstallLifecycle = (scripts: RegistryVersionManifest['scripts']) =>
  Array.reduce(
    INSTALL_SCRIPT_NAMES,
    { installScripts: Array.empty<string>(), installScriptCommands: Record.empty<string, string>() },
    (lifecycle, name) => {
      const command = scripts?.[name];

      if (command !== undefined) {
        lifecycle.installScripts.push(name);
        lifecycle.installScriptCommands[name] = command;
      }

      return lifecycle;
    },
  );

export function toPackageVersion(manifest: RegistryVersionManifest): ParsedPackageVersion {
  const description = toDescription(manifest);

  const identity = Option.match(Option.fromUndefinedOr(description), {
    onNone: () => ({ name: manifest.name, version: manifest.version }),
    onSome: (description) => ({ name: manifest.name, version: manifest.version, description }),
  });

  const deprecation = Option.match(Option.fromUndefinedOr(manifest.deprecated), {
    onNone: () => ({ deprecated: false }),
    onSome: (deprecationMessage) => ({ deprecated: true, deprecationMessage }),
  });

  return {
    ...identity,
    dist: toPackageDist(manifest.dist),
    licenses: toLicenses(manifest),
    ...deprecation,
    engines: toEngines(manifest.engines),
    dependencies: manifest.dependencies ?? {},
    peerDependencies: manifest.peerDependencies ?? {},
    optionalDependencies: manifest.optionalDependencies ?? {},
    optionalPeers: toOptionalPeers(manifest.peerDependenciesMeta),
    ...toInstallLifecycle(manifest.scripts),
    moduleFormat: toModuleFormat(manifest),
  };
}
