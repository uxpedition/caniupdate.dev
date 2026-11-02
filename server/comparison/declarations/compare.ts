import { Array, Equivalence, Iterable, MutableHashMap, Option, Predicate, Record, String, type Schema } from 'effect';

import type {
  DeclaredPackageVersion,
  DeclarationChange,
  DeclarationComparison,
  DependencyRequirement,
  ValueComparison,
} from '#shared/comparison/comparison.defs';

// Children are already decoded JSON; only the container shape needs narrowing at each level.
const isExportContainer = (value: Schema.Json): value is Schema.JsonObject | Schema.JsonArray =>
  Predicate.isObjectOrArray(value);

// Native JSON text preserves conditional order and top-level undefined; structural equality does not.
const equal = Equivalence.mapInput(Equivalence.strictEqual<string | undefined>(), JSON.stringify);

const compareValue = <T>(from: T | undefined, to: T | undefined): ValueComparison<T> => {
  const before = Option.fromUndefinedOr(from);
  const after = Option.fromUndefinedOr(to);

  return {
    changed: !equal(from, to),
    from: Option.getOrNull(before),
    to: Option.getOrNull(after),
    fromDeclared: Option.isSome(before),
    toDeclared: Option.isSome(after),
  };
};

function compareDeclarationMaps<T>(
  from: MutableHashMap.MutableHashMap<string, T>,
  to: MutableHashMap.MutableHashMap<string, T>,
): DeclarationChange<T>[] {
  const names = MutableHashMap.empty<string, true>();

  for (const name of Iterable.appendAll(MutableHashMap.keys(from), MutableHashMap.keys(to)))
    MutableHashMap.set(names, name, true);

  // Sort the owned array in place: Effect's immutable sort would copy it again.
  return Array.reduce(
    Array.fromIterable(MutableHashMap.keys(names)).sort(),
    Array.empty<DeclarationChange<T>>(),
    (changes, name) => {
      const before = Option.getOrUndefined(MutableHashMap.get(from, name));
      const after = Option.getOrUndefined(MutableHashMap.get(to, name));

      if (!equal(before, after))
        changes.push({
          name,
          kind: before === undefined ? 'added' : after === undefined ? 'removed' : 'changed',
          from: before ?? null,
          to: after ?? null,
        });

      return changes;
    },
  );
}

function dependencies(version: DeclaredPackageVersion): MutableHashMap.MutableHashMap<string, DependencyRequirement> {
  const runtime = Record.reduce(
    version.dependencies,
    MutableHashMap.empty<string, DependencyRequirement>(),
    (result, range, name) => MutableHashMap.set(result, name, { category: 'runtime', range }),
  );

  // npm optional dependencies override runtime declarations with the same name.
  return Record.reduce(version.optionalDependencies, runtime, (result, range, name) =>
    MutableHashMap.set(result, name, { category: 'optional', range }),
  );
}

function peers(version: DeclaredPackageVersion) {
  const optional = Array.reduce(version.optionalPeers, MutableHashMap.empty<string, true>(), (result, name) =>
    MutableHashMap.set(result, name, true),
  );

  return Record.reduce(
    version.peerDependencies,
    MutableHashMap.empty<string, { range: string; optional: boolean }>(),
    (result, range, name) => MutableHashMap.set(result, name, { range, optional: MutableHashMap.has(optional, name) }),
  );
}

type ModuleDeclaration = NonNullable<DeclarationComparison['moduleFormat']['from']>;

type TypeDeclaration = NonNullable<DeclarationComparison['types']['from']>;

type Writable<T> = { -readonly [Key in keyof T]: T[Key] };

type TypeDeclarationFields = Omit<Writable<TypeDeclaration>, 'exports'>;

const MODULE_FIELDS = ['type', 'main', 'module'] as const;

const TYPE_FIELDS = ['types', 'typings', 'typesVersions'] as const;

function moduleDeclaration(version: DeclaredPackageVersion) {
  const declaration: Writable<ModuleDeclaration> = {};

  return Array.reduce(MODULE_FIELDS, declaration, (result, key) => {
    const value = version.moduleFormat[key];

    if (!Predicate.isUndefined(value)) result[key] = value;

    return result;
  });
}

const isVersionedTypeCondition = String.startsWith('types@');

// Walks registry-declared conditional export JSON; objects and arrays both branch, scalars end the walk.
function hasTypeCondition(value: Schema.Json): boolean {
  if (!isExportContainer(value)) return false;

  return Array.some(
    // Own-entry enumeration also accepts JSON arrays, unlike Effect Record's record-only signature.
    Object.entries(value),
    ([key, child]) => key === 'types' || isVersionedTypeCondition(key) || hasTypeCondition(child),
  );
}

function typeDeclaration(version: DeclaredPackageVersion) {
  const declaration: TypeDeclarationFields = {};

  const fields = Array.reduce(
    TYPE_FIELDS,
    declaration,
    <Key extends (typeof TYPE_FIELDS)[number]>(result: TypeDeclarationFields, key: Key) => {
      const value = version.moduleFormat[key];

      if (!Predicate.isUndefined(value)) result[key] = value;

      return result;
    },
  );

  const exports = version.moduleFormat.exports;

  // Complete the required field in place, last, without copying the selected fields into a second result.
  return Object.assign(fields, {
    exports: !Predicate.isUndefined(exports) && hasTypeCondition(exports) ? exports : null,
  });
}

export function compareDeclarations(from: DeclaredPackageVersion, to: DeclaredPackageVersion): DeclarationComparison {
  const oldLicenses = Array.dedupe(from.licenses).sort();
  const newLicenses = Array.dedupe(to.licenses).sort();

  return {
    dependencies: compareDeclarationMaps(dependencies(from), dependencies(to)),
    peers: compareDeclarationMaps(peers(from), peers(to)),
    node: compareValue(from.engines.node, to.engines.node),
    moduleFormat: compareValue(moduleDeclaration(from), moduleDeclaration(to)),
    exports: compareValue(from.moduleFormat.exports, to.moduleFormat.exports),
    types: compareValue(typeDeclaration(from), typeDeclaration(to)),
    licenses: {
      changed: !equal(oldLicenses, newLicenses),
      from: oldLicenses,
      to: newLicenses,
      added: Array.difference(newLicenses, oldLicenses),
      removed: Array.difference(oldLicenses, newLicenses),
    },
    installScripts: compareDeclarationMaps(
      MutableHashMap.fromIterable(Record.toEntries(from.installScriptCommands)),
      MutableHashMap.fromIterable(Record.toEntries(to.installScriptCommands)),
    ),
  };
}
