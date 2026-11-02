import {
  Array as Arr,
  Function as Fn,
  HashSet,
  Iterable,
  Match,
  Number as Num,
  Option,
  Predicate,
  Record as Rec,
  Schema,
  String as Str,
} from 'effect';

import type {
  DeclaredPackageVersion,
  MeasuredPackageVersion,
  PackageDeclarationsResponse,
  PackageMeasurementsResponse,
  SizeComparison,
} from '#shared/comparison/comparison.defs';
import type { ComparisonRow } from '~/pages/[packageName]/comparisonView';

import { MEASUREMENT_SOURCE_IDS, MEASUREMENTS_UNAVAILABLE_VALUE, MEASURING_VALUE } from './comparisonView';

// Intl retains native en-US rounding, negative zero and non-finite formatting.
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

// Number.Order places NaN below numbers; native size thresholds must reject it.
const isNaN = (value: number) => Num.Equivalence(value, NaN);

const belowKilobyte = Predicate.and(Predicate.not(isNaN), Num.isLessThan(1000));

const belowMegabyte = Predicate.and(Predicate.not(isNaN), Num.isLessThan(1_000_000));

const isPositive = Num.isGreaterThan(0);

const isZero = (value: number | null) => Predicate.isNumber(value) && Num.Equivalence(value, 0);

const isNonzero = Predicate.not(isZero);

const isNotNull = Predicate.isNotNull;

const absolute = Match.type<number>().pipe(
  Match.when(0, () => 0),
  Match.when(Num.isLessThan(0), Num.multiply(-1)),
  Match.orElse(Fn.identity<number>),
);

export const readableSize = Match.type<number | null>().pipe(
  Match.when(null, () => 'Unavailable'),
  Match.when(belowKilobyte, (bytes) => `${number.format(bytes)} B`),
  Match.when(belowMegabyte, (bytes) => `${number.format(Num.divideUnsafe(bytes, 1000))} kB`),
  Match.orElse((bytes) => `${number.format(Num.divideUnsafe(bytes, 1_000_000))} MB`),
);

const changeSign = Match.type<number>().pipe(
  Match.when(isPositive, () => '+'),
  Match.orElse(() => '−'),
);

const noComparableSize = () => 'Not comparable: incomplete build';

const percentageLabel = Match.fn((_percent: number | null, _sign: string) => _percent).pipe(
  Match.when(null, () => ''),
  Match.orElse((percent, _original, sign) => ` (${sign}${number.format(absolute(percent))}%)`),
);

const completeSizeChange = Match.fn((delta: number, _percent: number | null) => delta).pipe(
  Match.when(0, () => 'No size change'),
  Match.orElse((delta, _original, percent) => {
    const sign = changeSign(delta);
    const percentage = percentageLabel(percent, sign);

    return `${sign}${readableSize(absolute(delta))}${percentage}`;
  }),
);

export const sizeChange = Match.type<SizeComparison>().pipe(
  Match.when(
    Predicate.and(
      (size: SizeComparison) => Predicate.isNull(size.from),
      (size) => Predicate.isNull(size.to),
    ),
    () => 'Sizes unavailable',
  ),
  Match.when(
    Predicate.or(
      (size: SizeComparison) => Predicate.isNull(size.from),
      (size) => Predicate.isNull(size.to),
    ),
    () => 'Size missing for one version',
  ),
  Match.orElse((size) =>
    Option.match(Option.fromNullOr(size.delta), {
      onNone: noComparableSize,
      onSome: (delta) => completeSizeChange(delta, size.percent),
    }),
  ),
);

const joinModule = Arr.join(' · ');

const truthyText = (value: string | undefined): value is string => Predicate.isTruthy(value);

const moduleSummary = Match.type<DeclaredPackageVersion['moduleFormat']>().pipe(
  Match.when(
    Predicate.or(
      (format: DeclaredPackageVersion['moduleFormat']) => Predicate.isTruthy(format.types),
      (format) => Predicate.isTruthy(format.typings),
    ),
    () => 'Types entry declared',
  ),
  Match.when(
    (format) => Predicate.isTruthy(format.typesVersions),
    () => 'Versioned types declared',
  ),
  Match.orElse(() => 'None declared'),
);

const dependencyCountLabel = Match.type<number>().pipe(
  Match.when(0, () => 'None declared'),
  Match.orElse((count) => `${count} dependencies`),
);

const peerCountLabel = Match.type<number>().pipe(
  Match.when(0, () => 'None declared'),
  Match.when(1, () => '1 peer'),
  Match.orElse((count) => `${count} peers`),
);

const scriptCountLabel = Match.type<number>().pipe(
  Match.when(0, () => 'None declared'),
  Match.when(1, () => '1 install script'),
  Match.orElse((count) => `${count} install scripts`),
);

const exportSummary = Match.type<DeclaredPackageVersion['moduleFormat']['exports']>().pipe(
  Match.whenOr(null, undefined, () => 'Not declared'),
  Match.orElse(() => 'Declared'),
);

const moduleDeclarationLabel = Match.type<string>().pipe(
  Match.when('', () => 'None declared'),
  Match.orElse(Fn.identity<string>),
);

const declarationSummaries = {
  'comparison.dependencies': (version: DeclaredPackageVersion) => {
    const count = HashSet.size(
      HashSet.fromIterable(Iterable.appendAll(Rec.keys(version.dependencies), Rec.keys(version.optionalDependencies))),
    );

    return dependencyCountLabel(count);
  },
  'comparison.peers': (version: DeclaredPackageVersion) => {
    const count = Rec.size(version.peerDependencies);

    return peerCountLabel(count);
  },
  'comparison.moduleFormat': (version: DeclaredPackageVersion) =>
    moduleDeclarationLabel(
      joinModule(
        Arr.filter(
          [
            version.moduleFormat.type,
            Predicate.isTruthy(version.moduleFormat.main) ? 'main entry' : '',
            Predicate.isTruthy(version.moduleFormat.module) ? 'module entry' : '',
          ],
          truthyText,
        ),
      ),
    ),
  'comparison.exports': (version: DeclaredPackageVersion) => exportSummary(version.moduleFormat.exports),
  'comparison.types': (version: DeclaredPackageVersion) => moduleSummary(version.moduleFormat),
  'comparison.installScripts': (version: DeclaredPackageVersion) => {
    const count = Rec.size(version.installScriptCommands);

    return scriptCountLabel(count);
  },
};

const isMeasuredVersion = (
  version: MeasuredPackageVersion | DeclaredPackageVersion,
): version is MeasuredPackageVersion => Predicate.hasProperty(version, 'vulnerabilities');

const coverageUnavailable = () => 'Coverage unavailable';

const coverageSuffix = Match.type<string>().pipe(
  Match.when('available', () => ''),
  Match.orElse(() => ' · partial coverage'),
);

const hasSizeChange = Predicate.and(
  (size: SizeComparison) => isNotNull(size.delta),
  (size) => isNonzero(size.delta),
);

const advisoryLabel = (vulnerabilities: MeasuredPackageVersion['vulnerabilities']): string =>
  Option.match(Option.fromNullOr(vulnerabilities.count), {
    onNone: coverageUnavailable,
    onSome: (count) => `${count} matched${coverageSuffix(vulnerabilities.status)}`,
  });

const tarballLabel = Match.type<MeasuredPackageVersion['tarball']>().pipe(
  Match.when({ status: 'unavailable' }, () => 'Unavailable'),
  Match.orElse(({ fileCount, status }) => `${fileCount} files${coverageSuffix(status)}`),
);

const evidenceSummaries = {
  ...declarationSummaries,
  'comparison.advisories': (version: MeasuredPackageVersion | DeclaredPackageVersion, original: string) =>
    isMeasuredVersion(version) ? advisoryLabel(version.vulnerabilities) : original,
  'comparison.tarball': (version: MeasuredPackageVersion | DeclaredPackageVersion, original: string) =>
    isMeasuredVersion(version) ? tarballLabel(version.tarball) : original,
} satisfies Record<string, (version: MeasuredPackageVersion | DeclaredPackageVersion, original: string) => string>;

const isSummarySource = Schema.is(Schema.Literals(Rec.keys(evidenceSummaries)));

const evidenceSummary = (
  version: MeasuredPackageVersion | DeclaredPackageVersion,
  sourceId: string,
  original: string,
): string => (isSummarySource(sourceId) ? evidenceSummaries[sourceId](version, original) : original);

export type ComparisonSummaryInput = {
  declarations: PackageDeclarationsResponse;
  measurements: PackageMeasurementsResponse | undefined;
  measurementsUnavailable: boolean;
};

const sizePresentation = (size: SizeComparison) => ({
  from: readableSize(size.from),
  to: readableSize(size.to),
  changed: hasSizeChange(size),
  note: sizeChange(size),
  showNote: isNonzero(size.delta),
});

const isEvidenceSource = Match.type<string>().pipe(
  Match.whenOr('comparison.advisories', 'comparison.tarball', () => true),
  Match.orElse(() => false),
);

const declarationChangeLabel = Match.type<string>().pipe(
  Match.when('', () => 'Declaration changed'),
  Match.orElse(Fn.identity<string>),
);

const declarationNote = Match.type<ComparisonRow>().pipe(
  Match.when({ changed: false }, () => ''),
  Match.orElse((row) => declarationChangeLabel(row.detail)),
);

function rowPresentation(row: ComparisonRow, input: ComparisonSummaryInput, size: SizeComparison | undefined) {
  return Option.match(Option.fromUndefinedOr(size), {
    onSome: sizePresentation,
    onNone: () => {
      const versions = isEvidenceSource(row.sourceId)
        ? Option.getOrElse(Option.fromUndefinedOr(input.measurements), () => input.declarations)
        : input.declarations;

      return {
        from: evidenceSummary(versions.from, row.sourceId, row.from),
        to: evidenceSummary(versions.to, row.sourceId, row.to),
        changed: row.changed,
        note: declarationNote(row),
        showNote: row.changed,
      };
    },
  });
}

const hasAvailableBundle = (
  version: MeasuredPackageVersion,
): version is MeasuredPackageVersion & {
  bundleSize: Extract<MeasuredPackageVersion['bundleSize'], { status: 'available' }>;
} => Str.Equivalence(version.bundleSize.status, 'available');

const incompleteEstimate = Match.type<MeasuredPackageVersion>().pipe(
  Match.when(
    (version) =>
      hasAvailableBundle(version) && Predicate.isTruthy(version.bundleSize.ignoredMissingDependencies?.length),
    () => 'Incomplete estimate',
  ),
  Match.orElse(() => ''),
);

type MeasurementSizes = Partial<ReturnType<typeof measuredSizes>>;

const noMeasurementSizes = (): MeasurementSizes => ({});

const measuredSizes = (measurements: PackageMeasurementsResponse) => ({
  'comparison.sizes-unpacked': measurements.comparison.sizes.unpacked,
  'comparison.sizes-minified': measurements.comparison.sizes.bundle.minified,
  'comparison.sizes-gzip': measurements.comparison.sizes.bundle.gzip,
});

const sizeOptions = { onNone: noMeasurementSizes, onSome: measuredSizes };

const measurementSizes = (measurements: PackageMeasurementsResponse | undefined): MeasurementSizes =>
  Option.match(Option.fromUndefinedOr(measurements), sizeOptions);

const pendingPresentation = Match.type<ComparisonRow>().pipe(
  Match.when({ from: MEASURING_VALUE, to: MEASURING_VALUE }, () =>
    Option.some({ from: MEASURING_VALUE, to: MEASURING_VALUE, changed: false, note: '', showNote: false }),
  ),
  Match.orElse(() => Option.none<ReturnType<typeof sizePresentation>>()),
);

const rowPresentationWithState = (
  row: ComparisonRow,
  input: ComparisonSummaryInput,
  sizes: Readonly<Record<string, SizeComparison | undefined>>,
) => {
  const size = sizes[row.sourceId];

  if (input.measurementsUnavailable && Arr.contains(MEASUREMENT_SOURCE_IDS, row.sourceId)) {
    return {
      from: MEASUREMENTS_UNAVAILABLE_VALUE,
      to: MEASUREMENTS_UNAVAILABLE_VALUE,
      changed: false,
      note: '',
      showNote: false,
    };
  }

  return Option.getOrElse(pendingPresentation(row), () => rowPresentation(row, input, size));
};

const isBundleRow = Match.type<ComparisonRow>().pipe(
  Match.whenOr({ sourceId: 'comparison.sizes-minified' }, { sourceId: 'comparison.sizes-gzip' }, () => true),
  Match.orElse(() => false),
);

const emptyEstimateNotes = () => ({ fromNote: '', toNote: '' });

const measuredEstimateNotes = (measurements: PackageMeasurementsResponse) => ({
  fromNote: incompleteEstimate(measurements.from),
  toNote: incompleteEstimate(measurements.to),
});

const estimateOptions = { onNone: emptyEstimateNotes, onSome: measuredEstimateNotes };

const estimateNotes = (row: ComparisonRow, measurements: PackageMeasurementsResponse | undefined) =>
  isBundleRow(row) ? Option.match(Option.fromUndefinedOr(measurements), estimateOptions) : emptyEstimateNotes();

const summaryAnchor = Match.type<ComparisonRow>().pipe(
  Match.when({ sourceId: 'comparison.sizes-unpacked' }, () => 'comparison-sizes'),
  Match.orElse((row) => row.id),
);

const hasLineBreak = Str.includes('\n');

function isExpandable(row: ComparisonRow, presentation: { from: string; to: string }): boolean {
  if (Str.Equivalence(row.sourceId, 'comparison.sizes-unpacked')) return false;

  if (Str.Equivalence(row.sourceId, 'comparison.tarball')) return false;

  if (isBundleRow(row)) return false;

  if (!Str.Equivalence(presentation.from, row.from)) return true;

  if (!Str.Equivalence(presentation.to, row.to)) return true;

  if (Str.isNonEmpty(row.detail)) return true;

  if (hasLineBreak(row.from)) return true;

  return hasLineBreak(row.to);
}

export function buildComparisonSummaries(input: ComparisonSummaryInput, rows: readonly ComparisonRow[]) {
  const sizes = measurementSizes(input.measurements);

  return Arr.map(rows, (row) => {
    const presentation = rowPresentationWithState(row, input, sizes);

    return {
      row,
      ...presentation,
      ...estimateNotes(row, input.measurements),
      anchor: summaryAnchor(row),
      expandable: isExpandable(row, presentation),
    };
  });
}
