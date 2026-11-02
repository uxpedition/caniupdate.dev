import {
  Array as Arr,
  Boolean as Bool,
  Equal,
  HashSet,
  Iterable,
  Match,
  Number as Num,
  Order,
  Record as Rec,
  String as Str,
} from 'effect';
import { UrlParams } from 'effect/http';

import type { DeclarationChange, DeclaredPackageVersion } from '#shared/comparison/comparison.defs';

type DependencyChange = DeclarationChange<{ range: string }>;

type DependencyChangeGroups = [
  { kind: 'changed'; label: 'updated'; entries: DependencyChange[] },
  { kind: 'removed'; label: 'removed'; entries: DependencyChange[] },
  { kind: 'added'; label: 'added'; entries: DependencyChange[] },
];

type DependencyRow = { name: string; range: string; optional: boolean };

// Order requires normalized signs; localeCompare only guarantees a negative, zero or positive result.
const localeOrder: Order.Order<string> = (left, right) => {
  const compared = left.localeCompare(right);

  return Num.Number.isNaN(compared) ? 0 : Num.Order(compared, 0);
};

const rowOrder = Order.mapInput(localeOrder, (row: DependencyRow) => row.name);

const sortRows = Arr.sort(rowOrder);

const dependencyName = ([name]: readonly [string, string]) => name;

export const dependencyRows = (version: DeclaredPackageVersion, peers: boolean) => {
  // Entry construction retains spread's own-key order, including overwritten and numeric keys.
  const requirements = Bool.match(peers, {
    onTrue: () => version.peerDependencies,
    onFalse: () =>
      Rec.fromEntries(
        Iterable.appendAll(
          Iterable.fromRecord(version.dependencies),
          Iterable.fromRecord(version.optionalDependencies),
        ),
      ),
  });

  const optionalNames = Bool.match(peers, {
    onTrue: () => version.optionalPeers,
    onFalse: () => Iterable.map(Iterable.fromRecord(version.optionalDependencies), dependencyName),
  });

  const optional = HashSet.fromIterable(optionalNames);

  // Lazy projection lets sort materialize the only row array; every row belongs to this calculation.
  return sortRows(
    Iterable.map(Iterable.fromRecord(requirements), ([name, range]) => ({
      name,
      range,
      optional: HashSet.has(optional, name),
    })),
  );
};

const changedEntries = Arr.filter<DependencyChange>((change) => Str.Equivalence(change.kind, 'changed'));

const removedEntries = Arr.filter<DependencyChange>((change) => Str.Equivalence(change.kind, 'removed'));

const addedEntries = Arr.filter<DependencyChange>((change) => Str.Equivalence(change.kind, 'added'));

export const dependencyChangeGroups = (changes: readonly DependencyChange[]): DependencyChangeGroups => [
  { kind: 'changed', label: 'updated', entries: changedEntries(changes) },
  { kind: 'removed', label: 'removed', entries: removedEntries(changes) },
  { kind: 'added', label: 'added', entries: addedEntries(changes) },
];

export const dependencyDisclosure = Match.type<{ current: string | null; group: string; open: boolean }>().pipe(
  Match.when({ open: true }, ({ group }) => group),
  Match.when(
    ({ current, group }) => Equal.equals(current, group),
    () => null,
  ),
  Match.orElse(({ current }) => current),
);

export const dependencyComparisonDestination = (name: string, from: string, to: string): string => {
  // Effect URL setters do not encode a path segment or preserve encodeURIComponent's lone-surrogate URIError.
  const encodedName = encodeURIComponent(name);

  const query = UrlParams.toString(
    UrlParams.make([
      ['from', from],
      ['to', to],
    ]),
  );

  return `/resolve/${encodedName}?${query}`;
};
