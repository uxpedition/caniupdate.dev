import {
  Array as Arr,
  Iterable,
  Match,
  MutableHashMap,
  Number as Num,
  Option,
  Predicate,
  Record,
  Schema,
  String as Str,
} from 'effect';

import type { DeclaredPackageVersion } from '#shared/comparison/comparison.defs';

import type { SurfaceBranch, SurfaceVersion } from './packageSurface.defs';

export type ModuleFormat = DeclaredPackageVersion['moduleFormat'];

export type ExportMap = MutableHashMap.MutableHashMap<string, Schema.Json>;

const isTypesVersion = Str.startsWith('types@');

const startsSubpath = Str.startsWith('./');

const startsDot = Str.startsWith('.');

const isTypeCondition = Predicate.or(Schema.is(Schema.Literal('types')), isTypesVersion);

const hasTypeCondition = ({ conditions }: SurfaceBranch) => Arr.some(conditions, isTypeCondition);

const hasTarget = ({ target }: SurfaceBranch) => Predicate.isNotNull(target);

const isRoot = Schema.is(Schema.Literal('.'));

const isSubpathKey = Predicate.or(isRoot, startsSubpath);

const isSubpath = ([key]: [string, Schema.Json]) => isSubpathKey(key);

const isNestedPath = ([key]: [string, Schema.Json]) => startsDot(key);

const isBranchTarget = Predicate.or(Predicate.isString, Predicate.isNull);

const isPattern = Str.includes('*');

const projectCompilerMappings = Arr.flatMap(([compiler, paths]: [string, Schema.Json]) =>
  Arr.map(jsonEntries(paths) ?? [], ([path, targets]) => ({
    compiler,
    path,
    targets: Arr.isArray<Schema.Json>(targets) ? Arr.filter(targets, Predicate.isString) : [],
  })),
);

const projectModuleFields = Arr.flatMap(([name, value]: [string, string | undefined]) =>
  Predicate.isUndefined(value) ? [] : [{ name, value }],
);

const projectExportTypes = Arr.flatMap(([key, value]: [string, Schema.Json]) =>
  typeBranches(declarationBranches(value, [key])),
);

type ExportInventory = { exportKeys: string[]; complete: boolean; patternCount: number };

const collectExportInventory = (inventory: ExportInventory, [key, value]: [string, Schema.Json]) => {
  const branches = declarationBranches(value);

  if (!Arr.isReadonlyArrayNonEmpty(branches)) inventory.complete = false;

  if (Arr.some(branches, hasTarget)) {
    inventory.exportKeys.push(key);

    if (isPattern(key)) inventory.patternCount = Num.increment(inventory.patternCount);
  }

  return inventory;
};

function jsonEntries(value: Schema.Json | undefined): [string, Schema.Json][] | undefined {
  if (
    Predicate.isUndefined(value) ||
    Predicate.isNull(value) ||
    Predicate.isString(value) ||
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value)
  )
    return undefined;

  if (Arr.isArray<Schema.Json>(value)) return undefined;

  return Record.toEntries(value);
}

// An ordered declaration inventory, not a Node or TypeScript resolver.
export function declarationBranches(
  value: Schema.Json | undefined,
  conditions: readonly string[] = [],
): SurfaceBranch[] {
  if (isBranchTarget(value)) return [{ conditions, target: value }];

  if (Arr.isArray<Schema.Json | undefined>(value))
    return Arr.flatMap(value, (item, index) =>
      declarationBranches(item, Arr.append(conditions, `fallback ${Num.increment(index)}`)),
    );

  const entries = jsonEntries(value) ?? [];

  if (Arr.some(entries, isNestedPath)) return [];

  return Arr.flatMap(entries, ([condition, item]) => declarationBranches(item, Arr.append(conditions, condition)));
}

export function exportDeclarations(value: Schema.Json | undefined): ExportMap {
  if (Predicate.isUndefined(value)) return MutableHashMap.empty<string, Schema.Json>();

  const entries = jsonEntries(value);

  if (!Predicate.isUndefined(entries) && Arr.every(entries, isSubpath)) return MutableHashMap.fromIterable(entries);

  return MutableHashMap.fromIterable<string, Schema.Json>([['.', value]]);
}

export function typeBranches(entries: readonly SurfaceBranch[]): SurfaceBranch[] {
  return Arr.filter(entries, hasTypeCondition);
}

export function pathBranches(key: string, format: ModuleFormat, map: ExportMap) {
  const entries = declarationBranches(Option.getOrUndefined(MutableHashMap.get(map, key)));
  const types = typeBranches(entries);

  if (Predicate.isUndefined(format.exports) && isRoot(key)) {
    if (!Predicate.isUndefined(format.main)) entries.push({ conditions: ['main'], target: format.main });

    if (!Predicate.isUndefined(format.types)) types.push({ conditions: ['types'], target: format.types });

    if (!Predicate.isUndefined(format.typings)) types.push({ conditions: ['typings'], target: format.typings });
  }

  return { entries, types };
}

function compilerMappings(value: Schema.Json | undefined): SurfaceVersion['typeMappings'] {
  return projectCompilerMappings(jsonEntries(value) ?? []);
}

const moduleDescription = Match.type<string | undefined>().pipe(
  Match.when('module', () => '.js files are declared as ES modules. This alone does not rule out require().'),
  Match.when('commonjs', () => '.js files are declared as CommonJS unless a more specific rule applies.'),
  Match.when(
    undefined,
    () =>
      'No JavaScript file format declared. Legacy Node loading usually treats .js as CommonJS; runtime and file-level rules can differ.',
  ),
  Match.orElse((type) => `Unrecognized module type: ${type}. Loading support cannot be determined.`),
);

function exportInventory(format: ModuleFormat, map: ExportMap) {
  const initial: ExportInventory = {
    exportKeys: [],
    complete: !Predicate.isUndefined(format.exports),
    patternCount: 0,
  };

  const { exportKeys, complete, patternCount } = Iterable.reduce(map, initial, collectExportInventory);

  return {
    declaredKeys: Arr.fromIterable(MutableHashMap.keys(map)),
    exportKeys,
    exportCount: complete ? Num.subtract(Arr.length(exportKeys), patternCount) : null,
    patternCount,
  };
}

export function versionSurface(
  version: DeclaredPackageVersion,
  map: ExportMap,
  badges: SurfaceVersion['badges'],
): SurfaceVersion {
  const format = version.moduleFormat;
  const types = projectExportTypes(Arr.fromIterable(map));

  if (!Predicate.isUndefined(format.types)) types.push({ conditions: ['types field'], target: format.types });

  if (!Predicate.isUndefined(format.typings)) types.push({ conditions: ['typings field'], target: format.typings });

  return {
    version: version.version,
    badges,
    ...exportInventory(format, map),
    moduleDescription: moduleDescription(format.type),
    moduleFields: projectModuleFields(
      Record.toEntries({
        type: format.type,
        main: format.main,
        module: format.module,
      }),
    ),
    types,
    typeMappings: compilerMappings(format.typesVersions),
  };
}
