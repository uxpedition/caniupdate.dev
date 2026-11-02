import { isBuiltin } from 'node:module';
import { posix } from 'node:path';

import {
  Array,
  Effect,
  Iterable,
  Match,
  MutableHashMap,
  MutableHashSet,
  Number as Num,
  Option,
  Order,
  Predicate,
  Ref,
  Schema,
  String as EffectString,
} from 'effect';

import type { PublishedFile } from '../../../shared/comparison/evidence/tarball.defs';
import {
  PackageNameSchema,
  PublishedModuleManifestSchema,
  type PublishedModuleManifest,
} from '../../../shared/comparison/package/package.defs';

export type ImportResolution =
  | { kind: 'local'; path: string }
  | { kind: 'external'; name: string }
  | { kind: 'unresolved'; reason: string }
  | { kind: 'builtin' };

type Mode = 'import' | 'require';

export type ImportResolver = (specifier: string, from: string, mode: Mode) => Effect.Effect<ImportResolution>;

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(PublishedModuleManifestSchema));

const isPackageName = Schema.is(PackageNameSchema);

// Values are already decoded JSON; only the map container needs narrowing.
const isPackageMap = (value: Schema.Json | undefined): value is Schema.JsonObject => Predicate.isObject(value);

type PackageScope = { root: string; manifest: PublishedModuleManifest };

type Scope = PackageScope | { reason: string };

type Target = { target: string } | { invalid: true } | null | undefined;

type Mapping = { value: Schema.Json; pattern?: string };

type Budget = Ref.Ref<number>;

class ResolutionLimit extends Schema.TaggedError<ResolutionLimit>()('ResolutionLimit', {}) {}

const NODE_CONDITIONS = MutableHashSet.make('node', 'node-addons', 'module-sync', 'default');

const EXTENSIONS = ['.js', '.json', '.node'];

const splitPath = EffectString.split('/');

const startsRelative = EffectString.startsWith('./');

const startsParent = EffectString.startsWith('../');

const startsHash = EffectString.startsWith('#');

const containsBackslash = EffectString.includes('\\');

const containsNull = EffectString.includes('\0');

const containsStar = EffectString.includes('*');

const endsSlash = EffectString.endsWith('/');

const isEncodedSeparator = Schema.is(Schema.String.check(Schema.isPattern(/%2f|%5c/i)));

const isInvalidExternalTarget = Schema.is(Schema.String.check(Schema.isPattern(/^(?:[.#/]|[a-z][a-z\d+.-]*:)/i)));

const isArrayIndex = Schema.is(
  Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 0xfffffffe })),
);

const urlSuffix = EffectString.search(/[?#]/);

const starIndex = EffectString.indexOf('*');

const lastStarIndex = EffectString.lastIndexOf('*');

const sliceAfterDot = EffectString.slice(2);

const startsScope = EffectString.startsWith('@');

const startsDot = EffectString.startsWith('.');

const doesNotStartDot = Predicate.not(startsDot);

const missingIndex = () => -1;

const step = Effect.fnUntraced(function* (budget: Budget): Effect.fn.Return<void, ResolutionLimit> {
  if ((yield* Ref.updateAndGet(budget, Num.decrement)) < 0) return yield* new ResolutionLimit();
});

const unresolved = (reason: string): ImportResolution => ({ kind: 'unresolved', reason });

const insidePackage = (path: string): boolean =>
  path !== '..' && !startsParent(path) && !posix.isAbsolute(path) && !Array.contains(splitPath(path), 'node_modules');

const decodedPath = Effect.fnUntraced(function* (target: string): Effect.fn.Return<string | undefined> {
  if (containsBackslash(target) || containsNull(target) || isEncodedSeparator(target)) return undefined;

  return yield* Effect.try(() => decodeURIComponent(target)).pipe(
    Effect.map((decoded) => (containsNull(decoded) ? undefined : decoded)),
    Effect.catch(() => Effect.succeed(undefined)),
  );
});

const urlPath = Effect.fnUntraced(function* (target: string): Effect.fn.Return<string | undefined, ResolutionLimit> {
  const suffix = Option.getOrUndefined(urlSuffix(target));

  return yield* decodedPath(suffix === undefined ? target : EffectString.slice(0, suffix)(target));
});

const external = (target: string): ImportResolution => {
  // Effect String.split has no limit parameter; retain bounded extraction without allocating discarded subpath segments.
  const [first, second] = target.split('/', 2);
  const name = startsScope(target) ? `${first}/${second ?? ''}` : first;

  return isPackageName(name) ? { kind: 'external', name } : unresolved('Import path could not be resolved');
};

const patternMatch = (candidate: string, key: string): string | undefined => {
  const star = Option.getOrUndefined(starIndex(candidate));

  if (star === undefined || star !== Option.getOrUndefined(lastStarIndex(candidate))) return undefined;
  const prefix = EffectString.slice(0, star)(candidate);
  const suffix = EffectString.slice(Num.increment(star))(candidate);

  if (
    !EffectString.startsWith(prefix)(key) ||
    !EffectString.endsWith(suffix)(key) ||
    EffectString.length(key) <= Num.sum(EffectString.length(prefix), EffectString.length(suffix))
  )
    return undefined;

  return EffectString.slice(star, Num.subtract(EffectString.length(key), EffectString.length(suffix)))(key);
};

const moreSpecific = (candidate: string, current: string): boolean =>
  (Order.Number(
    Option.getOrElse(starIndex(candidate), missingIndex),
    Option.getOrElse(starIndex(current), missingIndex),
  ) || Order.Number(EffectString.length(candidate), EffectString.length(current))) > 0;

// Node map order and pattern precedence: https://nodejs.org/api/packages.html#subpath-patterns
const mapEntry = Effect.fnUntraced(function* (
  map: Schema.JsonObject,
  key: string,
  budget: Budget,
): Effect.fn.Return<Mapping | undefined, ResolutionLimit> {
  if (endsSlash(key) || key === '#') return undefined;
  const exact = map[key];

  if (exact !== undefined && !containsStar(key)) return { value: exact };
  let best: string | undefined;
  let result: Mapping | undefined;

  for (const [candidate, value] of Object.entries(map)) {
    yield* step(budget);
    const pattern = patternMatch(candidate, key);

    if (pattern === undefined) continue;

    if (best !== undefined && !moreSpecific(candidate, best)) continue;
    best = candidate;
    result = { value, pattern };
  }

  return result;
});

const stringTarget = Effect.fnUntraced(function* (
  value: string,
  internal: boolean,
  pattern: string | undefined,
): Effect.fn.Return<Target, ResolutionLimit> {
  const target = pattern === undefined ? value : EffectString.replaceAll('*', pattern)(value);

  if (!startsRelative(target)) return internal && !isInvalidExternalTarget(target) ? { target } : { invalid: true };
  const decoded = yield* decodedPath(target);

  if (!decoded) return { invalid: true };

  const invalid = Array.some(
    splitPath(sliceAfterDot(decoded)),
    (part) => !part || part === '.' || part === '..' || EffectString.toLowerCase(part) === 'node_modules',
  );

  return invalid ? { invalid: true } : { target };
});

const arrayTarget = Effect.fnUntraced(function* (
  values: Schema.JsonArray,
  mode: Mode,
  internal: boolean,
  pattern: string | undefined,
  budget: Budget,
  depth: number,
): Effect.fn.Return<Target, ResolutionLimit> {
  let last: Target = null;

  for (const value of values) {
    const selected = yield* selectTarget(value, mode, internal, pattern, budget, Num.increment(depth));

    if (selected === null || (selected && 'target' in selected)) return selected;

    if (selected !== undefined) last = selected;
  }

  return last;
});

const conditionalTarget = Effect.fnUntraced(function* (
  values: Schema.JsonObject,
  mode: Mode,
  internal: boolean,
  pattern: string | undefined,
  budget: Budget,
  depth: number,
): Effect.fn.Return<Target, ResolutionLimit> {
  for (const [condition, value] of Object.entries(values)) {
    yield* step(budget);

    const index = Num.Number(condition);

    if (isArrayIndex(index) && String(index) === condition) return { invalid: true };

    if (condition !== mode && !MutableHashSet.has(NODE_CONDITIONS, condition)) continue;
    const selected = yield* selectTarget(value, mode, internal, pattern, budget, Num.increment(depth));

    if (selected !== undefined) return selected;
  }

  return undefined;
});

const selectTarget = Effect.fnUntraced(function* (
  value: Schema.Json,
  mode: Mode,
  internal: boolean,
  pattern: string | undefined,
  budget: Budget,
  depth: number = 0,
): Effect.fn.Return<Target, ResolutionLimit> {
  yield* step(budget);

  if (depth > 32) return yield* new ResolutionLimit();

  if (value === null) return null;

  if (Predicate.isString(value)) return yield* stringTarget(value, internal, pattern);

  if (Array.isArray<Schema.Json>(value)) return yield* arrayTarget(value, mode, internal, pattern, budget, depth);

  if (isPackageMap(value)) return yield* conditionalTarget(value, mode, internal, pattern, budget, depth);

  return { invalid: true };
});

const exportsEntry = Effect.fnUntraced(function* (
  exports: Schema.Json | undefined,
  key: string,
  budget: Budget,
): Effect.fn.Return<Mapping | undefined, ResolutionLimit> {
  if (exports === undefined) return undefined;

  if (!isPackageMap(exports)) return key === '.' ? { value: exports } : undefined;

  const keys = Object.keys(exports);

  if (Array.some(keys, startsDot)) {
    if (Array.some(keys, doesNotStartDot)) return undefined;

    return yield* mapEntry(exports, key, budget);
  }

  return key === '.' ? { value: exports } : undefined;
});

const selfReference = (specifier: string, name: Schema.Json | undefined): boolean =>
  Predicate.isString(name) && (specifier === name || EffectString.startsWith(`${name}/`)(specifier));

type ResolverState = {
  files: MutableHashMap.MutableHashMap<string, PublishedFile>;
  sources: MutableHashMap.MutableHashMap<string, string>;
  manifests: MutableHashMap.MutableHashMap<string, Scope>;
  budget: Budget;
};

const manifestAt = Effect.fnUntraced(function* (
  root: string,
  state: ResolverState,
): Effect.fn.Return<Scope, ResolutionLimit> {
  const cached = Option.getOrUndefined(MutableHashMap.get(state.manifests, root));

  if (cached) return cached;

  const path = posix.join(root, 'package.json');
  const source = Option.getOrUndefined(MutableHashMap.get(state.sources, path));

  const scope: Scope =
    Option.getOrUndefined(MutableHashMap.get(state.files, path))?.type !== 'file' ||
    source === undefined ||
    EffectString.length(source) > 256 * 1024
      ? { reason: `Package metadata unavailable or invalid: ${path}` }
      : yield* decodeManifest(source).pipe(
          Effect.map((manifest): Scope => ({ root, manifest })),
          Effect.catch(() => Effect.succeed<Scope>({ reason: `Package metadata unavailable or invalid: ${path}` })),
        );

  MutableHashMap.set(state.manifests, root, scope);

  return scope;
});

const scopeFor = Effect.fnUntraced(function* (
  from: string,
  state: ResolverState,
): Effect.fn.Return<Scope | undefined, ResolutionLimit> {
  let root = posix.dirname(from);

  for (;;) {
    yield* step(state.budget);

    if (MutableHashMap.has(state.files, posix.join(root, 'package.json'))) return yield* manifestAt(root, state);

    if (root === '.') return undefined;

    root = posix.dirname(root);
  }
});

const fileAt = (
  path: string,
  files: MutableHashMap.MutableHashMap<string, PublishedFile>,
): ImportResolution | undefined => {
  if (!insidePackage(path)) return unresolved('Import points outside the package or into a dependency');

  for (let parent = posix.dirname(path); parent !== '.'; parent = posix.dirname(parent)) {
    const ancestor = Option.getOrUndefined(MutableHashMap.get(files, parent));

    if (ancestor && ancestor.type !== 'directory') return unresolved('Linked or non-directory paths were not followed');
  }

  return Match.value(Option.getOrUndefined(MutableHashMap.get(files, path))).pipe(
    Match.when({ type: 'file' }, (): ImportResolution => ({ kind: 'local', path })),
    Match.whenOr({ type: 'symlink' }, { type: 'link' }, () => unresolved('Linked files were not followed')),
    Match.orElse(() => undefined),
  );
};

const requireFile = (
  path: string,
  files: MutableHashMap.MutableHashMap<string, PublishedFile>,
): ImportResolution | undefined =>
  fileAt(path, files) ??
  Option.getOrUndefined(
    Array.findFirst(
      Iterable.map(EXTENSIONS, (extension) => fileAt(`${path}${extension}`, files)),
      Predicate.isNotUndefined,
    ),
  );

const directoryIndex = (
  path: string,
  files: MutableHashMap.MutableHashMap<string, PublishedFile>,
): ImportResolution | undefined =>
  Option.getOrUndefined(
    Array.findFirst(
      Iterable.map(EXTENSIONS, (extension) => fileAt(posix.join(path, `index${extension}`), files)),
      Predicate.isNotUndefined,
    ),
  );

const directoryMain = Effect.fnUntraced(function* (
  path: string,
  state: ResolverState,
): Effect.fn.Return<ImportResolution | undefined, ResolutionLimit> {
  if (!MutableHashMap.has(state.files, posix.join(path, 'package.json'))) return undefined;

  const scope = yield* manifestAt(path, state);

  if ('reason' in scope) return unresolved(scope.reason);

  const main = scope.manifest.main;

  if (!Predicate.isString(main) || !main) return undefined;

  if (containsBackslash(main) || containsNull(main)) return unresolved('Package entry path could not be resolved');

  const target = posix.normalize(posix.join(path, main));

  return requireFile(target, state.files) ?? directoryIndex(target, state.files);
});

const loadFile = Effect.fnUntraced(function* (
  path: string,
  mode: Mode,
  state: ResolverState,
): Effect.fn.Return<ImportResolution, ResolutionLimit> {
  if (mode === 'import') return fileAt(path, state.files) ?? unresolved('Imported file was not found');

  return (
    requireFile(path, state.files) ??
    (yield* directoryMain(path, state)) ??
    directoryIndex(path, state.files) ??
    unresolved('Imported file was not found')
  );
});

const relativeImport = Effect.fnUntraced(function* (
  specifier: string,
  from: string,
  mode: Mode,
  state: ResolverState,
): Effect.fn.Return<ImportResolution, ResolutionLimit> {
  const path = mode === 'import' ? yield* urlPath(specifier) : specifier;

  if (path === undefined) return unresolved('Import path could not be resolved');

  return yield* loadFile(posix.normalize(posix.join(posix.dirname(from), path)), mode, state);
});

const mappedImport = Effect.fnUntraced(function* (
  scope: PackageScope,
  specifier: string,
  mode: Mode,
  state: ResolverState,
): Effect.fn.Return<ImportResolution, ResolutionLimit> {
  const internal = startsHash(specifier);
  let entry: Mapping | undefined;

  if (internal) {
    if (isPackageMap(scope.manifest.imports)) entry = yield* mapEntry(scope.manifest.imports, specifier, state.budget);
  } else {
    const name = scope.manifest.name;

    if (!Predicate.isString(name)) return unresolved('Package name unavailable');

    const key = specifier === name ? '.' : `.${EffectString.slice(EffectString.length(name))(specifier)}`;
    entry = yield* exportsEntry(scope.manifest.exports, key, state.budget);
  }

  if (!entry) return unresolved('Package import mapping is missing or invalid');

  const selected = yield* selectTarget(entry.value, mode, internal, entry.pattern, state.budget);

  if (!selected || 'invalid' in selected)
    return unresolved('Import mapping is blocked, invalid, or has no matching condition');

  const from = posix.join(scope.root, 'package.json');

  if (startsRelative(selected.target)) return yield* relativeImport(selected.target, from, 'import', state);

  return yield* resolve(selected.target, from, mode, state);
});

const resolve = Effect.fnUntraced(function* (
  specifier: string,
  from: string,
  mode: Mode,
  state: ResolverState,
): Effect.fn.Return<ImportResolution, ResolutionLimit> {
  if (isBuiltin(specifier)) return { kind: 'builtin' };

  yield* step(state.budget);

  if (startsRelative(specifier) || startsParent(specifier)) return yield* relativeImport(specifier, from, mode, state);

  const scope = yield* scopeFor(from, state);

  if (!scope)
    return startsHash(specifier) ? unresolved('Package metadata needed to resolve this import') : external(specifier);

  if ('reason' in scope) return unresolved(scope.reason);

  if (!startsHash(specifier) && !selfReference(specifier, scope.manifest.name)) return external(specifier);

  return yield* mappedImport(scope, specifier, mode, state);
});

export const createImportResolver = Effect.fnUntraced(function* (
  files: MutableHashMap.MutableHashMap<string, PublishedFile>,
  sources: MutableHashMap.MutableHashMap<string, string>,
): Effect.fn.Return<ImportResolver> {
  const state: ResolverState = { files, sources, manifests: MutableHashMap.empty(), budget: yield* Ref.make(8192) };

  return (specifier, from, mode) =>
    resolve(specifier, from, mode, state).pipe(
      Effect.catchTag('ResolutionLimit', () => Effect.succeed(unresolved('Import resolution limit reached'))),
    );
});
