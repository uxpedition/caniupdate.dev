import {
  Array as Arr,
  Boolean as Bool,
  HashSet,
  Iterable,
  Match,
  MutableHashMap,
  Option,
  Predicate,
  String as Str,
} from 'effect';

import type { SurfaceComparison, SurfaceEntry } from './packageSurface.defs';

const pathParts = Str.split('/');

const lastSlash = Str.lastIndexOf('/');

const noSlash = () => -1;

const appendPath = (parent: string, part: string) => `${parent}/${part}`;

function parentKey(key: string): string {
  return Str.slice(0, Option.getOrElse(lastSlash(key), noSlash))(key);
}

function pathPrefixes(parts: Arr.NonEmptyReadonlyArray<string>): Iterable<string> {
  return Iterable.scan(Iterable.drop(parts, 1), parts[0], appendPath);
}

const declaredPrefixes = (key: string) => pathPrefixes(pathParts(key));

const hasDepth = (entry: SurfaceEntry) => Predicate.isTruthy(entry.depth);

const retainLastChild = (children: MutableHashMap.MutableHashMap<string, string>, entry: SurfaceEntry) =>
  MutableHashMap.set(children, parentKey(entry.key), entry.key);

type ChangeInput = {
  entry: SurfaceEntry;
  side: 'from' | 'to';
  before: HashSet.HashSet<string>;
  after: HashSet.HashSet<string>;
  available: boolean;
};

const noChange = (): '' => '';

const changed = (): 'Changed' => 'Changed';

const added = (): 'New' => 'New';

const removed = (): 'Removed' => 'Removed';

const signatureLabels = { onTrue: noChange, onFalse: changed };

const changeLabel = Match.type<ChangeInput>().pipe(
  Match.when(({ available }) => !available, noChange),
  Match.when(
    ({ entry, before, after }) => HashSet.has(before, entry.key) && HashSet.has(after, entry.key),
    ({ entry }) => Bool.match(entry.from.signature === entry.to.signature, signatureLabels),
  ),
  Match.when(({ entry, side, after }) => side === 'to' && HashSet.has(after, entry.key), added),
  Match.when(({ entry, side, before }) => side === 'from' && HashSet.has(before, entry.key), removed),
  Match.orElse(noChange),
);

function branches(key: string, children: MutableHashMap.MutableHashMap<string, string>) {
  return Arr.fromIterable(
    Iterable.map(Iterable.drop(pathPrefixes(pathParts(key)), 1), (prefix, index) => ({
      level: index + 1,
      last: Option.contains(MutableHashMap.get(children, parentKey(prefix)), prefix),
    })),
  );
}

function populatedVersionNodes(surface: SurfaceComparison, side: 'from' | 'to', current: SurfaceComparison['from']) {
  const declared = HashSet.fromIterable(current.declaredKeys);
  const visible = HashSet.add(HashSet.fromIterable(Iterable.flatMap(declared, declaredPrefixes)), '.');
  const before = HashSet.fromIterable(surface.from.exportKeys);
  const after = HashSet.fromIterable(surface.to.exportKeys);
  const entries = Arr.filter(surface.entries, (entry) => HashSet.has(visible, entry.key));

  const children = Iterable.reduce(
    Iterable.filter(entries, hasDepth),
    MutableHashMap.empty<string, string>(),
    retainLastChild,
  );

  return Arr.map(entries, (entry) => ({
    entry,
    group: !HashSet.has(declared, entry.key) && !(entry.key === '.' && current.declaredKeys.length === 0),
    change: changeLabel({ entry, side, before, after, available: surface.summary.status === 'available' }),
    branches: branches(entry.key, children),
    hasChildren: MutableHashMap.has(children, entry.key),
  }));
}

const emptyNodes = () => [];

export function surfaceVersionNodes(surface: SurfaceComparison, side: 'from' | 'to') {
  const current = surface[side];

  return Bool.match(current.declaredKeys.length === 0 && current.exportCount === 0, {
    onTrue: emptyNodes,
    onFalse: () => populatedVersionNodes(surface, side, current),
  });
}
