import { Array as Arr, Equal, Match, Number as Num, Option, Predicate, String as Str } from 'effect';

import type {
  AdvisoryComparison,
  AdvisoryGroup,
  PackageDeclarationsResponse,
  PackageMeasurementsResponse,
} from '#shared/comparison/comparison.defs';
import { findSupportedReviewedComparison } from '#shared/site/reviewedComparisons';

const sides = ['from', 'to'] as const;

const sideLabel = Match.type<(typeof sides)[number]>().pipe(
  Match.when('from', () => 'From'),
  Match.orElse(() => 'To'),
);

export const hasAdvisoryMatches = (count: number | null | undefined) =>
  Option.exists(Option.fromNullishOr(count), Num.isGreaterThan(0));

const splitPackagePath = Str.split('/');

const encodePackageSegments = Arr.map<readonly string[], string>(encodeURIComponent);

const joinPackagePath = Arr.join('/');

// Native URI serialization preserves encodeURIComponent escaping and malformed-surrogate URIError behavior.
const packageVersionUrl = (packageName: string, version: string): string =>
  `https://npmx.dev/package/${joinPackagePath(encodePackageSegments(splitPackagePath(packageName)))}/v/${encodeURIComponent(version)}`;

export const comparisonFactSources = (
  declarations: PackageDeclarationsResponse,
  measurements: PackageMeasurementsResponse | undefined,
) =>
  Arr.map(sides, (side) => {
    const version = declarations[side].version;
    const measured = measurements?.[side];

    return {
      side,
      label: sideLabel(side),
      version,
      versionUrl: packageVersionUrl(declarations.packageName, version),
      bundle: measured?.bundleSize,
      advisories: measured?.vulnerabilities.advisories ?? [],
    };
  });

const registryManifestUrl = (packageName: string, version: string): string =>
  `https://registry.npmjs.org/${encodeURIComponent(packageName)}/${encodeURIComponent(version)}`;

export const reviewedComparisonHighlight = (declarations: PackageDeclarationsResponse) =>
  findSupportedReviewedComparison(declarations).pipe(
    Option.filter((entry) => Predicate.isNotUndefined(entry.highlightLabel)),
    Option.map(({ packageName, rationale }) => ({
      rationale,
      sources: Arr.map(sides, (side) => {
        const { version } = declarations[side];

        return { version, url: registryManifestUrl(packageName, version) };
      }),
    })),
    Option.getOrUndefined,
  );

type AvailableAdvisoryGroups = [
  { kind: 'previous'; label: 'only in From'; entries: AdvisoryGroup[] },
  { kind: 'new'; label: 'only in To'; entries: AdvisoryGroup[] },
  { kind: 'both'; label: 'present in both'; entries: AdvisoryGroup[] },
];

type UncertainAdvisoryGroups = [
  { kind: 'uncertain'; label: 'unconfirmed'; entries: AdvisoryGroup[] },
  { kind: 'both'; label: 'present in both'; entries: AdvisoryGroup[] },
];

export const advisoryChangeGroups = Match.type<AdvisoryComparison>().pipe(
  Match.when(
    { status: 'available' },
    (comparison) =>
      [
        { kind: 'previous', label: 'only in From', entries: comparison.fromOnly },
        { kind: 'new', label: 'only in To', entries: comparison.toOnly },
        { kind: 'both', label: 'present in both', entries: comparison.both },
      ] satisfies AvailableAdvisoryGroups,
  ),
  Match.orElse(
    (comparison) =>
      [
        { kind: 'uncertain', label: 'unconfirmed', entries: comparison.uncertain },
        { kind: 'both', label: 'present in both', entries: comparison.both },
      ] satisfies UncertainAdvisoryGroups,
  ),
);

const closeAdvisoryGroup = Match.fn((current: string | null, kind: string) => Equal.equals(current, kind)).pipe(
  Match.when(true, () => null),
  Match.orElse((_same, current) => current),
);

export const nextAdvisoryGroup = Match.fn((_current: string | null, _kind: string, open: boolean) => open).pipe(
  Match.when(true, (_open, _current, kind) => kind),
  Match.orElse((_open, current, kind) => closeAdvisoryGroup(current, kind)),
);

const joinAdvisoryIds = Arr.join(',');

export const advisoryEntryKey = (entry: AdvisoryGroup): string => joinAdvisoryIds(entry.ids);

// Native URI serialization is the OSV path-segment protocol, including its original URIError behavior.
export const advisoryUrl = (id: string): string => `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;

export const advisorySummaryLabel = Match.type<string | null | undefined>().pipe(
  Match.when(Predicate.isString, (summary) => (Str.isEmpty(summary) ? 'Summary unavailable' : summary)),
  Match.orElse(() => 'Summary unavailable'),
);

export const uncertainAdvisoryLabel = Match.type<AdvisoryGroup>().pipe(
  Match.when(
    ({ from }) => Arr.isReadonlyArrayNonEmpty(from),
    () => 'Matched in From · exclusivity unconfirmed',
  ),
  Match.orElse(() => 'Matched in To · exclusivity unconfirmed'),
);
