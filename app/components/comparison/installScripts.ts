import {
  Array as Arr,
  Function as Fn,
  Iterable,
  Match,
  Number as Num,
  Option,
  Order,
  Record as Rec,
  Result,
  String,
  Struct,
} from 'effect';

import type {
  DeclarationChange,
  DeclaredPackageVersion,
  PackageDeclarationsResponse,
  PackageMeasurementsResponse,
} from '#shared/comparison/comparison.defs';
import type { InstallAnalysis, InstallFinding } from '#shared/comparison/evidence/installScripts.defs';

export const installActionLabels: Record<InstallFinding['kind'], string> = {
  network: 'Network requests',
  process: 'Runs other programs',
  'file-read': 'Reads files',
  'file-open': 'Opens files',
  'file-write': 'Writes or changes files',
  'file-delete': 'Deletes files',
  environment: 'Reads environment settings',
  'dynamic-code': 'Creates code at runtime',
  'native-build': 'Builds native code',
};

export function matchingInstallMeasurements(
  declarations: PackageDeclarationsResponse,
  measurements: PackageMeasurementsResponse | undefined,
): PackageMeasurementsResponse | undefined {
  return Option.fromNullishOr(measurements).pipe(
    Option.filter(
      (value) =>
        String.Equivalence(value.packageName, declarations.packageName) &&
        String.Equivalence(value.from.name, declarations.from.name) &&
        String.Equivalence(value.to.name, declarations.to.name) &&
        String.Equivalence(value.from.version, declarations.from.version) &&
        String.Equivalence(value.to.version, declarations.to.version),
    ),
    Option.getOrUndefined,
  );
}

// Effect exposes URI-component encoding as a schema getter, not a string utility.
// Keep the direct per-segment primitive, including its synchronous URIError contract.
export function installSourceLink(packageName: string, version: string, path: string, line: number): string {
  const name = Arr.join(Arr.map(String.split(packageName, '/'), encodeURIComponent), '/');
  const file = Arr.join(Arr.map(String.split(path, '/'), encodeURIComponent), '/');

  return `https://npmx.dev/package-code/${name}/v/${encodeURIComponent(version)}/${file}#L${line}`;
}

export interface InstallVersionReaders {
  declared(side: 'from' | 'to'): DeclaredPackageVersion;
  analysis(side: 'from' | 'to'): InstallAnalysis | undefined;
  unavailable(this: void): boolean;
}

export interface InstallScriptReaders {
  version(): DeclaredPackageVersion;
  analysis(): InstallAnalysis | undefined;
  changes(): readonly DeclarationChange<string>[];
}

type InstallScript = InstallAnalysis['scripts'][number];

type InstallCommand = { name: string; command: string; implicit: boolean };

type CommandCounts = { added: number; removed: number; changed: number; total: number };

const commandLabel = Match.type<number>().pipe(
  Match.when(0, () => 'None declared'),
  Match.when(1, () => '1 install script'),
  Match.orElse((count) => `${count} install scripts`),
);

const rowCoverage = Match.type<InstallAnalysis['status'] | undefined>().pipe(
  Match.when('partial', () => 'Code partly checked'),
  Match.when('unavailable', () => 'Code check unavailable'),
  Match.orElse(() => undefined),
);

export const installCoverage = Match.type<InstallAnalysis['status'] | undefined>().pipe(
  Match.when('unavailable', () => 'Install code unavailable.'),
  Match.when('partial', () => 'Install code partly checked.'),
  Match.orElse(() => 'Package files checked for supported code patterns.'),
);

const isImplicit = (script: InstallScript) => String.Equivalence(script.origin, 'implicit');

const hasImplicit = Arr.some<InstallScript>(isImplicit);

export const hasFollowedInstallFiles = Arr.some<InstallScript>((script) => Arr.isReadonlyArrayNonEmpty(script.files));

const scriptsOrEmpty = Match.type<readonly InstallScript[] | null | undefined>().pipe(
  Match.whenOr(null, undefined, () => []),
  Match.orElse(Fn.identity<readonly InstallScript[]>),
);

const findingsOrEmpty = Match.type<readonly InstallFinding[] | null | undefined>().pipe(
  Match.whenOr(null, undefined, () => []),
  Match.orElse(Fn.identity<readonly InstallFinding[]>),
);

const pendingCoverage = Match.type<boolean>().pipe(
  Match.when(true, () => 'Code check unavailable'),
  Match.orElse(() => 'Checking code…'),
);

const versionCoverage = Match.fn((analysis: InstallAnalysis | undefined, _unavailable: () => boolean) =>
  rowCoverage(analysis?.status),
).pipe(
  Match.when(undefined, (_coverage, _analysis, unavailable) => pendingCoverage(unavailable())),
  Match.orElse(Fn.identity<string>),
);

function installVersion(
  declared: DeclaredPackageVersion,
  analysis: InstallAnalysis | undefined,
  unavailable: () => boolean,
) {
  return {
    declared,
    analysis,
    commandLabel: commandLabel(Rec.size(declared.installScriptCommands)),
    implicit: hasImplicit(scriptsOrEmpty(analysis?.scripts)),
    coverage: versionCoverage(analysis, unavailable),
  };
}

export function installVersions(source: InstallVersionReaders) {
  // Snapshot both sides before projecting either; Vue reads the fallback only when needed.
  const from = source.declared('from');

  const fromAnalysis = source.analysis('from');

  const to = source.declared('to');

  const toAnalysis = source.analysis('to');

  return [installVersion(from, fromAnalysis, source.unavailable), installVersion(to, toAnalysis, source.unavailable)];
}

const countCommandChange = (counts: CommandCounts, change: DeclarationChange<string>) => {
  const kind = change.kind;
  counts[kind] = Num.increment(counts[kind]);

  return counts;
};

export function installCommandChanges(changes: readonly DeclarationChange<string>[]) {
  return Arr.reduce(changes, { added: 0, removed: 0, changed: 0, total: changes.length }, countCommandChange);
}

const findingKind = (finding: InstallFinding) => finding.kind;

const findingKinds = Arr.map<readonly InstallFinding[], InstallFinding['kind']>(findingKind);

const actionLabel = (kind: InstallFinding['kind']) => installActionLabels[kind];

const actionLabels = Arr.map<readonly InstallFinding['kind'][], string>(actionLabel);

const joinActions = Arr.join(' · ');

export const installActions = Arr.map<readonly { analysis: InstallAnalysis | undefined }[], string>(({ analysis }) =>
  joinActions(actionLabels(Arr.dedupe(findingKinds(findingsOrEmpty(analysis?.findings))))),
);

// Unknown hooks retain indexOf's -1 priority; equal priorities retain the input order.
const hookOrder = Match.type<string>().pipe(
  Match.when('preinstall', () => 0),
  Match.when('install', () => 1),
  Match.when('postinstall', () => 2),
  Match.orElse(() => -1),
);

const commandOrder = (command: InstallCommand) => hookOrder(command.name);

const sortCommands = Arr.sortWith<Iterable<InstallCommand>, number>(commandOrder, Order.Number);

const declaredCommand = (name: string, command: string): InstallCommand => ({ name, command, implicit: false });

const implicitCommand = (script: InstallScript) =>
  isImplicit(script) ? Result.succeed({ name: script.name, command: script.command, implicit: true }) : Result.failVoid;

const implicitCommands = Iterable.filterMap(implicitCommand);

const changeLabel = Option.match({
  onNone: () => 'unchanged',
  onSome: (change: DeclarationChange<string>) => change.kind,
});

export function installCommands(source: InstallScriptReaders) {
  // Snapshot declared values before reading analysis; keep the remaining concatenation lazy.
  const declared = Rec.collect(source.version().installScriptCommands, declaredCommand);

  const commands = Iterable.appendAll(declared, implicitCommands(scriptsOrEmpty(source.analysis()?.scripts)));

  // sortWith buffers and derives every hook key before sorting; labels are resolved only afterwards.
  return Arr.map(sortCommands(commands), (command) => ({
    ...command,
    changeLabel: command.implicit
      ? 'npm default'
      : changeLabel(Arr.findFirst(source.changes(), (change) => String.Equivalence(change.name, command.name))),
  }));
}

export function installFindingGroups(source: InstallScriptReaders) {
  const grouped = Arr.groupBy(findingsOrEmpty(source.analysis()?.findings), findingKind);

  // Finding kinds are non-integer keys, so the record retains their first-seen order.
  return Arr.map(Struct.keys(grouped), (kind) => ({
    kind,
    label: installActionLabels[kind],
    findings: Arr.map(findingsOrEmpty(grouped[kind]), (finding) => ({
      ...finding,
      sourceLink: installSourceLink(source.version().name, source.version().version, finding.path, finding.line),
    })),
  }));
}
