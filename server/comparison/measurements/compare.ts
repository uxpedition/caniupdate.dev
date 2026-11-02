import { Array, Match, MutableHashMap, Number as Num, Option, Order, Predicate, Result, Schema } from 'effect';

import type {
  AdvisoryComparison,
  AdvisoryGroup,
  ComparisonVersion,
  MeasurementComparison,
  PackageComparison,
  SizeComparison,
} from '#shared/comparison/comparison.defs';
import type { PackageAdvisory, PackageVulnerabilities } from '#shared/comparison/evidence/osv.defs';

import { compareInstallImplementation } from '../installScripts/compare';

type UnpackedSize = { value: number | null; source: 'registry' | 'tarball' | null };

const isDeclaredSize = Schema.is(Schema.Natural);

function unpackedSize(version: ComparisonVersion): UnpackedSize {
  const declared = version.dist.unpackedSize;

  if (isDeclaredSize(declared)) return { value: declared, source: 'registry' };

  // Partial tarballs have a complete inventory; only captured changelog text is partial.
  if (version.tarball.status !== 'unavailable') {
    return {
      value: Array.reduce(version.tarball.files, 0, (sum, file) => Num.sum(sum, file.type === 'file' ? file.size : 0)),
      source: 'tarball',
    };
  }

  return { value: null, source: null };
}

const sizeComparison = Match.fn((from: number | null, to: number | null, reasons?: string[]) => ({
  from,
  to,
  comparable: reasons === undefined || Array.isArrayEmpty(reasons),
})).pipe(
  Match.when({ from: Predicate.isNumber, to: Predicate.isNumber, comparable: true }, ({ from, to }): SizeComparison => {
    const delta = Num.subtract(to, from);

    return {
      status: 'available',
      from,
      to,
      delta,
      percent: from === 0 ? null : Num.multiply(Num.divideUnsafe(delta, from), 100),
      reasons: [],
    };
  }),
  Match.orElse(({ from, to }, _from, _to, reasons = []): SizeComparison => ({
    status: from === null && to === null ? 'unavailable' : 'partial',
    from,
    to,
    delta: null,
    percent: null,
    reasons: Array.appendAll(
      reasons,
      Array.filterMap(
        [
          [from, 'from measurement unavailable'],
          [to, 'to measurement unavailable'],
        ] as const,
        ([value, reason]) => (value === null ? Result.succeed(reason) : Result.failVoid),
      ),
    ),
  })),
);

const advisoryAliases = Match.type<PackageAdvisory>().pipe(
  Match.when({ detailsStatus: 'available' }, ({ aliases }) => aliases ?? []),
  Match.orElse(() => []),
);

function advisoryRoot(parents: MutableHashMap.MutableHashMap<string, string>, id: string): string {
  let current = id;
  let parent = Option.getOrUndefined(MutableHashMap.get(parents, current));

  while (parent !== undefined) {
    current = parent;
    parent = Option.getOrUndefined(MutableHashMap.get(parents, current));
  }

  let next = id;
  parent = Option.getOrUndefined(MutableHashMap.get(parents, next));

  while (parent !== undefined && parent !== current) {
    MutableHashMap.set(parents, next, current);
    next = parent;
    parent = Option.getOrUndefined(MutableHashMap.get(parents, next));
  }

  return current;
}

function groupsByAdvisoryIdentity(
  parents: MutableHashMap.MutableHashMap<string, string>,
  from: PackageVulnerabilities,
  to: PackageVulnerabilities,
): AdvisoryGroup[] {
  const groups = MutableHashMap.empty<string, AdvisoryGroup>();

  Array.forEach(
    [
      ['from', from],
      ['to', to],
    ] as const,
    ([side, evidence]) =>
      Array.forEach(evidence.advisories, (record) => {
        const key = advisoryRoot(parents, record.id);

        const group = MutableHashMap.get(groups, key).pipe(
          Option.getOrElse((): AdvisoryGroup => {
            const created: AdvisoryGroup = { ids: [], aliases: [], from: [], to: [] };
            MutableHashMap.set(groups, key, created);

            return created;
          }),
        );

        group[side].push(record);
      }),
  );

  return Array.fromIterable(MutableHashMap.values(groups));
}

const localeOrder = Order.make<string>((left, right) => {
  const compared = left.localeCompare(right);

  return compared < 0 ? -1 : compared > 0 ? 1 : 0;
});

const advisoryIdOrder = Order.mapInput(localeOrder, (record: PackageAdvisory) => record.id);

const advisoryGroupOrder = Order.mapInput(localeOrder, (group: AdvisoryGroup) => group.ids[0] ?? '');

function groupAdvisories(from: PackageVulnerabilities, to: PackageVulnerabilities): AdvisoryGroup[] {
  // Union-find joins aliases transitively; `related` records are deliberately not identities.
  const parents = MutableHashMap.empty<string, string>();

  Array.forEach(Array.appendAll(from.advisories, to.advisories), (record) =>
    Array.forEach(advisoryAliases(record), (alias) => {
      const left = advisoryRoot(parents, record.id);
      const right = advisoryRoot(parents, alias);

      if (left !== right) MutableHashMap.set(parents, right, left);
    }),
  );

  const groups = groupsByAdvisoryIdentity(parents, from, to);

  Array.forEach(groups, (group) => {
    const records = Array.appendAll(group.from, group.to);

    // These arrays belong to this comparison; immutable sorts would copy them again.
    group.ids = Array.dedupe(Array.map(records, (record) => record.id)).sort(Order.String);
    group.aliases = Array.dedupe(Array.flatMap(records, advisoryAliases)).sort(Order.String);
    group.from.sort(advisoryIdOrder);
    group.to.sort(advisoryIdOrder);
  });

  return groups.sort(advisoryGroupOrder);
}

const advisoryCategory = Match.fn((group: AdvisoryGroup, complete: boolean) => ({
  from: Array.isArrayNonEmpty(group.from),
  to: Array.isArrayNonEmpty(group.to),
  complete,
})).pipe(
  Match.when({ from: true, to: true }, () => 'both' as const),
  Match.when({ complete: false }, () => 'uncertain' as const),
  Match.when({ from: true }, () => 'fromOnly' as const),
  Match.orElse(() => 'toOnly' as const),
);

const advisoryCoverage = Match.fn((from: PackageVulnerabilities, to: PackageVulnerabilities) => ({
  from: from.status,
  to: to.status,
})).pipe(
  Match.when({ from: 'available', to: 'available' }, () => 'available' as const),
  Match.when({ from: 'unavailable', to: 'unavailable' }, () => 'unavailable' as const),
  Match.orElse(() => 'partial' as const),
);

function compareAdvisories(from: PackageVulnerabilities, to: PackageVulnerabilities): AdvisoryComparison {
  const complete = from.status === 'available' && to.status === 'available';

  const result: AdvisoryComparison = {
    status: advisoryCoverage(from, to),
    coverage: { from: from.status, to: to.status },
    reasons: Array.filterMap(
      [
        ['from', from],
        ['to', to],
      ] as const,
      ([side, evidence]) =>
        evidence.status === 'available'
          ? Result.failVoid
          : Result.succeed(`${side} advisory coverage ${evidence.status}; absence is not proof of resolution`),
    ),
    fromOnly: [],
    both: [],
    toOnly: [],
    uncertain: [],
  };

  return Array.reduce(groupAdvisories(from, to), result, (comparison, group) => {
    comparison[advisoryCategory(group, complete)].push(group);

    return comparison;
  });
}

function compareSizes(from: ComparisonVersion, to: ComparisonVersion): PackageComparison['sizes'] {
  const oldSize = unpackedSize(from);
  const newSize = unpackedSize(to);

  // Missing dependencies change what was measured. Do not present those builds as comparable.
  const bundleReasons = Array.some([from.bundleSize, to.bundleSize], (build) => {
    if (build.status !== 'available') return false;
    const ignored = build.ignoredMissingDependencies;

    return ignored != null && Array.isReadonlyArrayNonEmpty(ignored);
  })
    ? ['Provider build omitted dependencies; estimates are not comparable']
    : [];

  return {
    unpacked: {
      ...sizeComparison(oldSize.value, newSize.value),
      sources: { from: oldSize.source, to: newSize.source },
    },
    bundle: {
      provider: 'bundlephobia',
      methodology: 'provider-estimate',
      minified: sizeComparison(from.bundleSize.size, to.bundleSize.size, bundleReasons),
      gzip: sizeComparison(from.bundleSize.gzip, to.bundleSize.gzip, bundleReasons),
    },
  };
}

export function compareMeasurements(from: ComparisonVersion, to: ComparisonVersion): MeasurementComparison {
  return {
    sizes: compareSizes(from, to),
    advisories: compareAdvisories(from.vulnerabilities, to.vulnerabilities),
    installImplementation: compareInstallImplementation(from.tarball.installInspection, to.tarball.installInspection),
  };
}
