import { Array as Arr, flow, Function as Fn, HashSet, Iterable, Match, Option, String as Str } from 'effect';

import type { PackageBriefing } from '#shared/comparison/briefing/briefing.defs';
import type { PackageDeclarationsResponse, PackageMeasurementsResponse } from '#shared/comparison/comparison.defs';
import { buildComparisonSummaries } from '~/pages/[packageName]/comparisonSummary';
import { buildComparisonRows, type ComparisonRow } from '~/pages/[packageName]/comparisonView';

import { matchingInstallMeasurements } from './installScripts';

export type SummaryRow = {
  row: ComparisonRow;
  from: string;
  to: string;
  changed: boolean;
  note: string;
  showNote: boolean;
  fromNote: string;
  toNote: string;
  anchor: string;
  expandable: boolean;
};

export interface DetailCountReaders {
  declarations(): PackageDeclarationsResponse | undefined;
  measurements(): PackageMeasurementsResponse | undefined;
  rows(): readonly SummaryRow[];
}

export interface SecurityReaders {
  measurements(): PackageMeasurementsResponse | undefined;
  unavailable(): boolean;
}

export interface BriefingReaders {
  declarationsError(): boolean;
  hasError(): boolean;
  briefing(): PackageBriefing | undefined;
}

type DetailGroups = [
  { title: 'Dependencies & runtime'; rows: SummaryRow[] },
  { title: 'Package surface'; rows: SummaryRow[] },
  { title: 'Size & provenance'; rows: SummaryRow[] },
];

export function detailRows(
  declarations: PackageDeclarationsResponse,
  measurements: PackageMeasurementsResponse | undefined,
  measurementsUnavailable: boolean,
): SummaryRow[] {
  return buildComparisonSummaries(
    { declarations, measurements, measurementsUnavailable },
    buildComparisonRows(declarations, measurements, measurementsUnavailable),
  );
}

const declarationDescription = (declarations: PackageDeclarationsResponse) =>
  Option.getOrElse(Option.fromNullishOr(declarations.to.description), () => declarations.from.description);

export const descriptionValue = flow(
  Option.fromUndefinedOr<PackageDeclarationsResponse | undefined>,
  Option.map(declarationDescription),
  Option.getOrUndefined,
);

const declaredDependencyCount = (declarations: PackageDeclarationsResponse) =>
  declarations.comparison.dependencies.length;

export const dependencyChangeCount = flow(
  Option.fromUndefinedOr<PackageDeclarationsResponse | undefined>,
  Option.map(declaredDependencyCount),
  Option.getOrElse(() => 0),
);

const dependencyOverview = Arr.findFirst<SummaryRow>(({ row }) => row.sourceId === 'comparison.dependencies');

const gzipOverview = Arr.findFirst<SummaryRow>(({ row }) => row.sourceId === 'comparison.sizes-gzip');

const advisoryOverview = Arr.findFirst<SummaryRow>(({ row }) => row.sourceId === 'comparison.advisories');

export const detailOverview = (rows: readonly SummaryRow[]) => ({
  dependencies: Option.getOrUndefined(dependencyOverview(rows)),
  gzip: Option.getOrUndefined(gzipOverview(rows)),
  advisories: Option.getOrUndefined(advisoryOverview(rows)),
});

export const detailGroups = (rows: readonly SummaryRow[]): DetailGroups => [
  { title: 'Dependencies & runtime', rows: Arr.take(rows, 3) },
  { title: 'Package surface', rows: Arr.fromIterable(Iterable.take(Iterable.drop(rows, 6), 2)) },
  { title: 'Size & provenance', rows: Arr.drop(rows, 8) },
];

const hasInstallChanges = (value: PackageMeasurementsResponse) =>
  value.comparison.installImplementation.changedFiles.length > 0;

const isChanged = ({ changed }: SummaryRow) => changed;

const isInstallChanged = ({ row, changed }: SummaryRow) => changed || row.sourceId === 'comparison.installScripts';

export function changedDetailCount(source: DetailCountReaders) {
  const checked = Option.flatMap(Option.fromUndefinedOr(source.declarations()), (value) =>
    Option.fromUndefinedOr(matchingInstallMeasurements(value, source.measurements())),
  );

  const installChanged = Option.exists(checked, hasInstallChanges);

  return Arr.countBy(source.rows(), installChanged ? isInstallChanged : isChanged);
}

const measuredSecurity = Match.fn(
  (
    _measured: PackageMeasurementsResponse,
    status: PackageMeasurementsResponse['to']['vulnerabilities']['status'],
    count: number | null,
  ) => status !== 'available' || count === null,
).pipe(
  Match.when(true, () => ({ value: 'Incomplete coverage', detail: 'No safety conclusion can be drawn.' })),
  Match.orElse((_incomplete, measured, _status, count) => ({
    value: `${count} matched ${count === 1 ? 'advisory' : 'advisories'}`,
    detail: `For ${measured.to.version} · not a guarantee of safety`,
  })),
);

const securityForMeasurement = (measured: PackageMeasurementsResponse) => {
  const { status, count } = measured.to.vulnerabilities;

  return measuredSecurity(measured, status, count);
};

export const securityOverview = (source: SecurityReaders) =>
  Option.match(Option.fromUndefinedOr(source.measurements()), {
    onNone: () => ({ value: source.unavailable() ? 'Unavailable' : 'Checking…', detail: '' }),
    onSome: securityForMeasurement,
  });

const availableBriefingState = Match.type<PackageBriefing | undefined>().pipe(
  Match.when({ status: 'unavailable' }, () => 'Unavailable · facts are unaffected'),
  Match.when({ status: 'available' }, (briefing) => `${briefing.bullets.length} evidence-linked notes`),
  Match.orElse(() => 'Preparing evidence-linked notes…'),
);

export const detailBriefingState = Match.type<BriefingReaders>().pipe(
  Match.when(
    (source) => source.declarationsError(),
    () => 'Waiting for package facts',
  ),
  Match.when(
    (source) => source.hasError(),
    () => 'Unavailable · facts are unaffected',
  ),
  Match.orElse((source) => availableBriefingState(source.briefing())),
);

// Native event cancellation must remain in the same synchronous details-toggle dispatch.
export const preventPendingBriefingToggle = Match.fn((pending: boolean, _event: MouseEvent) => pending).pipe(
  Match.when(true, (_pending, _original, event) => event.preventDefault()),
  Match.orElse(Fn.constVoid),
);

export function toggleDetailRow(expanded: HashSet.HashSet<string>, id: string) {
  return HashSet.has(expanded, id) ? HashSet.remove(expanded, id) : HashSet.add(expanded, id);
}

const isSurfaceAnchor = Match.type<string>().pipe(
  Match.whenOr('comparison-exports', 'comparison-module-format', 'comparison-types', () => true),
  Match.orElse(() => false),
);

const isFragment = Option.filter(Str.startsWith('#'));

const fragmentValue = Option.map(Str.slice(1));

export const citationFragment = flow(
  Option.fromNullishOr<string | null | undefined>,
  isFragment,
  fragmentValue,
  Option.getOrUndefined,
);

export const isEvidenceCitation = Str.startsWith('evidence-');

export function expandCitationRow(expanded: HashSet.HashSet<string>, rows: readonly SummaryRow[], id: string) {
  const row = Arr.findFirst(rows, (item) => item.anchor === id);

  const selected = Option.match(row, {
    onNone: () => expanded,
    onSome: (item) => (item.expandable ? HashSet.add(expanded, item.anchor) : expanded),
  });

  return isSurfaceAnchor(id) ? HashSet.add(selected, 'comparison-exports') : selected;
}
