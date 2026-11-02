import {
  Array as Arr,
  Boolean as Bool,
  Function as Fn,
  Match,
  Number as Num,
  Option,
  Predicate,
  String as Str,
} from 'effect';

import type {
  DeclarationComparison,
  DeclaredPackageVersion,
  MeasuredPackageVersion,
  PackageDeclarationsResponse,
  PackageMeasurementsResponse,
  SizeComparison,
} from '#shared/comparison/comparison.defs';

import { citationAnchorId } from './comparisonCitations';
import {
  formatEntries,
  formatJson,
  formatModule,
  formatPeers,
  formatRequirements,
  formatScripts,
  formatTypes,
} from './comparisonDeclarationValues';

export type ComparisonRow = {
  id: string;
  sourceId: string;
  label: string;
  from: string;
  to: string;
  changed: boolean;
  detail: string;
  explanation: string;
};

// Intl and toFixed retain native en-US rounding, signs and non-finite formatting.
const number = new Intl.NumberFormat('en-US');

const formatNumber = (value: number): string => number.format(value);

const engineLabel = Match.type<string | null | undefined>().pipe(
  Match.whenOr(null, undefined, () => 'Not declared'),
  Match.orElse(Fn.identity<string>),
);

const formatBytes = Match.type<number | null>().pipe(
  Match.when(null, () => 'Unavailable'),
  Match.orElse((value) => `${formatNumber(value)} bytes`),
);

const joinLines = Arr.join('\n');

const joinReasons = Arr.join('; ');

const advisoryCount = Match.type<number | null>().pipe(
  Match.when(null, () => 'count unavailable'),
  Match.when(1, () => '1 advisory'),
  Match.orElse((count) => `${count} advisories`),
);

const formatAdvisories = (version: MeasuredPackageVersion): string =>
  `${advisoryCount(version.vulnerabilities.count)} · coverage ${version.vulnerabilities.status}`;

const changelogLabel = Match.type<number>().pipe(
  Match.when(0, () => 'no shipped changelog'),
  Match.orElse(() => 'shipped changelog'),
);

const formatTarball = (version: MeasuredPackageVersion): string =>
  `${version.tarball.status} · ${formatNumber(version.tarball.fileCount)} files · ${changelogLabel(version.tarball.changelogCount)}`;

const isPositive = Num.isGreaterThan(0);

const isNonzero = Predicate.not((value: number | null) => Predicate.isNumber(value) && Num.Equivalence(value, 0));

const isDefined = Predicate.isNotUndefined;

const positiveSign = Match.type<number>().pipe(
  Match.when(isPositive, () => '+'),
  Match.orElse(() => ''),
);

const percentLabel = Match.type<number | null>().pipe(
  Match.when(null, () => ''),
  Match.orElse((percent) => ` (${positiveSign(percent)}${percent.toFixed(1)}%)`),
);

const missingDelta = Match.type<SizeComparison>().pipe(
  Match.when(
    Predicate.or(
      (size: SizeComparison) => Predicate.isNull(size.from),
      (size) => Predicate.isNull(size.to),
    ),
    () => 'A size comparison needs a measurement for both versions.',
  ),
  Match.orElse(
    () =>
      'Bundlephobia omitted dependencies from at least one build. The size difference would not be a like-for-like comparison.',
  ),
);

const formatDelta = (size: SizeComparison): string =>
  Option.match(Option.fromNullOr(size.delta), {
    onNone: () => missingDelta(size),
    onSome: (delta) =>
      `${positiveSign(delta)}${formatNumber(delta)} bytes${percentLabel(size.percent)}${Arr.isReadonlyArrayEmpty(size.reasons) ? '' : ` · ${joinReasons(size.reasons)}`}`,
  });

const rowExplanations = {
  'comparison.dependencies':
    'Runtime and optional dependencies declared by the package. Changes here compare version ranges, not the exact versions installed in your project.',
  'comparison.peers':
    'Packages expected from your project, with their supported version ranges. Optional peers are marked in the details.',
  'comparison.node':
    'The Node.js versions this package declares it supports. No declaration does not guarantee compatibility with every Node.js version.',
  'comparison.moduleFormat':
    'How the package declares its JavaScript module format and entry points. These declarations help tools choose between ESM and CommonJS.',
  'comparison.exports':
    'The public import paths and conditions declared in package.json. Changes can affect which files your application can import.',
  'comparison.types':
    'TypeScript declaration entry points and version mappings declared in package.json. This does not compare the types themselves.',
  'comparison.licenses':
    'License identifiers declared in the published package metadata. Review the license terms before deciding whether they fit your project.',
  'comparison.installScripts':
    'Lifecycle scripts that may run during installation, depending on your package manager and settings. Expand to inspect the commands.',
  'comparison.sizes-unpacked':
    'The total size of the published package files before compression. Dependencies are not included. This is not your application bundle size.',
  'comparison.sizes-minified':
    'Bundlephobia’s minified build of the package and its bundled dependencies. Your application may include different code. Builds with omitted dependencies are not comparable.',
  'comparison.sizes-gzip':
    'The gzip-compressed size of Bundlephobia’s minified build, not its installed size or your application’s download size. Builds with omitted dependencies are not comparable.',
  'comparison.advisories':
    'Known security advisories matched by OSV for each version. No matches is not a guarantee of safety, and incomplete coverage cannot establish that an issue was fixed.',
  'comparison.tarball':
    'Evidence from inspecting the published npm archive, including file count and shipped changelogs. Availability indicates inspection coverage, not a security or provenance guarantee.',
};

const row = (
  sourceId: keyof typeof rowExplanations,
  label: string,
  from: string,
  to: string,
  changed: boolean,
  detail = '',
): ComparisonRow => ({
  id: citationAnchorId(sourceId),
  sourceId,
  label,
  from,
  to,
  changed,
  detail,
  explanation: rowExplanations[sourceId],
});

const packageDeclarationRows = (
  from: DeclaredPackageVersion,
  to: DeclaredPackageVersion,
  comparison: DeclarationComparison,
): readonly ComparisonRow[] => [
  row(
    'comparison.dependencies',
    'Dependencies',
    formatRequirements(from),
    formatRequirements(to),
    Arr.isReadonlyArrayNonEmpty(comparison.dependencies),
    Arr.isReadonlyArrayNonEmpty(comparison.dependencies)
      ? `${comparison.dependencies.length} declaration changes`
      : 'No declaration changes',
  ),
  row(
    'comparison.peers',
    'Peer dependencies',
    formatPeers(from),
    formatPeers(to),
    Arr.isReadonlyArrayNonEmpty(comparison.peers),
    Arr.isReadonlyArrayNonEmpty(comparison.peers)
      ? `${comparison.peers.length} declaration changes`
      : 'No declaration changes',
  ),
  row(
    'comparison.node',
    'Node engine',
    engineLabel(from.engines.node),
    engineLabel(to.engines.node),
    comparison.node.changed,
  ),
];

const moduleDeclarationRows = (
  from: DeclaredPackageVersion,
  to: DeclaredPackageVersion,
  comparison: DeclarationComparison,
): readonly ComparisonRow[] => [
  row(
    'comparison.moduleFormat',
    'Module format',
    formatModule(from),
    formatModule(to),
    comparison.moduleFormat.changed,
  ),
  row(
    'comparison.exports',
    'Exports',
    formatJson(from.moduleFormat.exports),
    formatJson(to.moduleFormat.exports),
    comparison.exports.changed,
  ),
  row('comparison.types', 'Type declarations', formatTypes(from), formatTypes(to), comparison.types.changed),
  row(
    'comparison.licenses',
    'Licenses',
    formatEntries(from.licenses),
    formatEntries(to.licenses),
    comparison.licenses.changed,
  ),
  row(
    'comparison.installScripts',
    'Install scripts',
    formatScripts(from),
    formatScripts(to),
    Arr.isReadonlyArrayNonEmpty(comparison.installScripts),
    Arr.isReadonlyArrayNonEmpty(comparison.installScripts)
      ? `${comparison.installScripts.length} script changes`
      : 'No lifecycle scripts',
  ),
];

const declarationRows = (
  from: DeclaredPackageVersion,
  to: DeclaredPackageVersion,
  comparison: DeclarationComparison,
): readonly ComparisonRow[] => [
  ...packageDeclarationRows(from, to, comparison),
  ...moduleDeclarationRows(from, to, comparison),
];

const nonemptyDependencies = Option.filter(Arr.isReadonlyArrayNonEmpty<string>);

const isAvailableBundle = (
  build: MeasuredPackageVersion['bundleSize'],
): build is Extract<MeasuredPackageVersion['bundleSize'], { status: 'available' }> =>
  Str.Equivalence(build.status, 'available');

const formatBundleSize = (bytes: number | null, version: MeasuredPackageVersion): string => {
  const build = version.bundleSize;
  const omitted = isAvailableBundle(build) ? build.ignoredMissingDependencies : undefined;

  return Option.match(nonemptyDependencies(Option.fromUndefinedOr(omitted)), {
    onNone: () => formatBytes(bytes),
    onSome: (dependencies) =>
      `${formatBytes(bytes)}\nIncomplete estimate. Bundlephobia omitted:\n${joinLines(dependencies)}`,
  });
};

export const MEASUREMENT_SOURCE_IDS: readonly string[] = [
  'comparison.sizes-unpacked',
  'comparison.sizes-minified',
  'comparison.sizes-gzip',
  'comparison.advisories',
  'comparison.tarball',
];

export const MEASURING_VALUE = 'Measuring…';

export const MEASUREMENTS_UNAVAILABLE_VALUE = 'Unavailable';

const pendingMeasurement = () => MEASURING_VALUE;

const emptyDetail = () => '';

const measured = (
  measurements: PackageMeasurementsResponse | undefined,
  measurementsUnavailable: boolean,
  read: (value: PackageMeasurementsResponse) => string,
) =>
  measurementsUnavailable
    ? MEASUREMENTS_UNAVAILABLE_VALUE
    : Option.match(Option.fromUndefinedOr(measurements), {
        onNone: pendingMeasurement,
        onSome: read,
      });

const measurementChanged = (measurementsUnavailable: boolean, changed: boolean): boolean =>
  Bool.and(Bool.not(measurementsUnavailable), changed);

const measurementDetail = (
  measurements: PackageMeasurementsResponse | undefined,
  measurementsUnavailable: boolean,
  read: (value: PackageMeasurementsResponse) => string,
): string =>
  measurementsUnavailable
    ? ''
    : Option.match(Option.fromUndefinedOr(measurements), {
        onNone: emptyDetail,
        onSome: read,
      });

const unpackedFrom = (value: PackageMeasurementsResponse) => formatBytes(value.comparison.sizes.unpacked.from);

const unpackedTo = (value: PackageMeasurementsResponse) => formatBytes(value.comparison.sizes.unpacked.to);

const unpackedDetail = (value: PackageMeasurementsResponse) => formatDelta(value.comparison.sizes.unpacked);

const minifiedFrom = (value: PackageMeasurementsResponse) =>
  formatBundleSize(value.comparison.sizes.bundle.minified.from, value.from);

const minifiedTo = (value: PackageMeasurementsResponse) =>
  formatBundleSize(value.comparison.sizes.bundle.minified.to, value.to);

const minifiedDetail = (value: PackageMeasurementsResponse) =>
  `${formatDelta(value.comparison.sizes.bundle.minified)} · provider estimate`;

const gzipFrom = (value: PackageMeasurementsResponse) =>
  formatBundleSize(value.comparison.sizes.bundle.gzip.from, value.from);

const gzipTo = (value: PackageMeasurementsResponse) =>
  formatBundleSize(value.comparison.sizes.bundle.gzip.to, value.to);

const gzipDetail = (value: PackageMeasurementsResponse) =>
  `${formatDelta(value.comparison.sizes.bundle.gzip)} · provider estimate`;

const advisoriesFrom = (value: PackageMeasurementsResponse) => formatAdvisories(value.from);

const advisoriesTo = (value: PackageMeasurementsResponse) => formatAdvisories(value.to);

const advisoryDetail = (value: PackageMeasurementsResponse) => `Coverage ${value.comparison.advisories.status}`;

const tarballFrom = (value: PackageMeasurementsResponse) => formatTarball(value.from);

const tarballTo = (value: PackageMeasurementsResponse) => formatTarball(value.to);

const sizesUnpackedRow = (
  measurements: PackageMeasurementsResponse | undefined,
  measurementsUnavailable: boolean,
): ComparisonRow => {
  const sizes = measurements?.comparison.sizes;

  return row(
    'comparison.sizes-unpacked',
    'Unpacked package size',
    measured(measurements, measurementsUnavailable, unpackedFrom),
    measured(measurements, measurementsUnavailable, unpackedTo),
    measurementChanged(measurementsUnavailable, isDefined(sizes) && isNonzero(sizes.unpacked.delta)),
    measurementDetail(measurements, measurementsUnavailable, unpackedDetail),
  );
};

const sizesMinifiedRow = (
  measurements: PackageMeasurementsResponse | undefined,
  measurementsUnavailable: boolean,
): ComparisonRow => {
  const sizes = measurements?.comparison.sizes;

  return row(
    'comparison.sizes-minified',
    'Estimated minified bundle',
    measured(measurements, measurementsUnavailable, minifiedFrom),
    measured(measurements, measurementsUnavailable, minifiedTo),
    measurementChanged(measurementsUnavailable, isDefined(sizes) && isNonzero(sizes.bundle.minified.delta)),
    measurementDetail(measurements, measurementsUnavailable, minifiedDetail),
  );
};

const sizesGzipRow = (
  measurements: PackageMeasurementsResponse | undefined,
  measurementsUnavailable: boolean,
): ComparisonRow => {
  const sizes = measurements?.comparison.sizes;

  return row(
    'comparison.sizes-gzip',
    'Estimated gzip bundle',
    measured(measurements, measurementsUnavailable, gzipFrom),
    measured(measurements, measurementsUnavailable, gzipTo),
    measurementChanged(measurementsUnavailable, isDefined(sizes) && isNonzero(sizes.bundle.gzip.delta)),
    measurementDetail(measurements, measurementsUnavailable, gzipDetail),
  );
};

const measurementSizeRows = (
  measurements: PackageMeasurementsResponse | undefined,
  measurementsUnavailable: boolean,
): readonly ComparisonRow[] => [
  sizesUnpackedRow(measurements, measurementsUnavailable),
  sizesMinifiedRow(measurements, measurementsUnavailable),
  sizesGzipRow(measurements, measurementsUnavailable),
];

const measurementAdvisoryRow = (
  measurements: PackageMeasurementsResponse | undefined,
  measurementsUnavailable: boolean,
): ComparisonRow =>
  row(
    'comparison.advisories',
    'Security advisories',
    measured(measurements, measurementsUnavailable, advisoriesFrom),
    measured(measurements, measurementsUnavailable, advisoriesTo),
    measurementChanged(
      measurementsUnavailable,
      isDefined(measurements) &&
        (Arr.isReadonlyArrayNonEmpty(measurements.comparison.advisories.fromOnly) ||
          Arr.isReadonlyArrayNonEmpty(measurements.comparison.advisories.toOnly) ||
          Arr.isReadonlyArrayNonEmpty(measurements.comparison.advisories.uncertain)),
    ),
    measurementDetail(measurements, measurementsUnavailable, advisoryDetail),
  );

const measurementTarballRow = (
  measurements: PackageMeasurementsResponse | undefined,
  measurementsUnavailable: boolean,
): ComparisonRow =>
  row(
    'comparison.tarball',
    'Published tarball',
    measured(measurements, measurementsUnavailable, tarballFrom),
    measured(measurements, measurementsUnavailable, tarballTo),
    measurementChanged(
      measurementsUnavailable,
      isDefined(measurements) && !Str.Equivalence(measurements.from.tarball.status, measurements.to.tarball.status),
    ),
  );

const measurementRows = (
  measurements: PackageMeasurementsResponse | undefined,
  measurementsUnavailable: boolean,
): readonly ComparisonRow[] => [
  ...measurementSizeRows(measurements, measurementsUnavailable),
  measurementAdvisoryRow(measurements, measurementsUnavailable),
  measurementTarballRow(measurements, measurementsUnavailable),
];

export function buildComparisonRows(
  declarations: PackageDeclarationsResponse,
  measurements: PackageMeasurementsResponse | undefined,
  measurementsUnavailable = false,
): readonly ComparisonRow[] {
  return [
    ...declarationRows(declarations.from, declarations.to, declarations.comparison),
    ...measurementRows(measurements, measurementsUnavailable),
  ];
}

const emptyVersions = () => ({ from: '', to: '' });

const comparisonVersions = (comparison: { from: { version: string }; to: { version: string } }) => ({
  from: comparison.from.version,
  to: comparison.to.version,
});

const versionOptions = { onNone: emptyVersions, onSome: comparisonVersions };

export function resolvedBriefingVersions(
  comparison: { from: { version: string }; to: { version: string } } | undefined,
): { from: string; to: string } {
  return Option.match(Option.fromUndefinedOr(comparison), versionOptions);
}
