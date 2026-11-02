import type { Buffer } from 'node:buffer';
import { posix } from 'node:path';

import {
  Array as Arr,
  Effect,
  Exit,
  MutableHashMap,
  MutableHashSet,
  Number as Num,
  Order,
  Predicate,
  Schema,
  String as Str,
} from 'effect';
import { type Header } from 'tar-stream';

import type { InstallInspection } from '../../../shared/comparison/evidence/installScripts.defs';
import type { PackageTarball, PublishedFile, ShippedChangelog } from '../../../shared/comparison/evidence/tarball.defs';
import type { RegistryVersionManifest } from '../../../shared/comparison/package/package.defs';
import { ArchiveSources } from './archiveSources';
import { downloadTarball, normalizeSafeTarballUrl, verifyIntegrity } from './tarballDownload';
import { type ArchivePathRoot, decodeChangelog, inspectContent, inspectHeader } from './tarballEntries';
import { inspectTarball, toTarballError, type TarParser } from './tarballStreaming';

const MAX_ENTRIES = 10_000;

const MAX_CHANGELOG_BYTES = 256 * 1024;

const MAX_CHANGELOG_TOTAL_BYTES = 1024 * 1024;

const TIMEOUT_MS = 10_000;

const isChangelogName = Schema.is(
  Schema.String.check(Schema.isPattern(/^(changelog|changes|history)(\.(md|markdown|txt|rst))?$/i)),
);

const byPath = Order.mapInput(Order.String, (file: PublishedFile | ShippedChangelog) => file.path);

type InstallInspector = (
  files: readonly PublishedFile[],
  sources: MutableHashMap.MutableHashMap<string, string>,
) => Effect.Effect<InstallInspection>;

type InspectedTarball = Omit<PackageTarball, 'url'>;

type InspectionResult = Omit<InspectedTarball, 'status'>;

type Outcome<T> = { ok: true; value: T } | { ok: false; cause: unknown };

type TarEntry = AsyncIterable<unknown> & { header: Header };

type EntryResult = {
  file: PublishedFile;
  text: Buffer;
  isChangelog: boolean;
};

type EntryInspectionState = {
  packageRoot: string;
  archiveRoot: ArchivePathRoot | undefined;
  files: PublishedFile[];
  changelogs: ShippedChangelog[];
  paths: MutableHashSet.MutableHashSet<string>;
  reasons: MutableHashMap.MutableHashMap<string, true>;
  tasks: Array<Promise<Outcome<EntryResult>>>;
  changelogBytes: number;
  firstTaskFailure: unknown;
  sources: ArchiveSources;
};

function createEntryState(packageRoot: string): EntryInspectionState {
  return {
    packageRoot,
    archiveRoot: undefined,
    files: [],
    changelogs: [],
    paths: MutableHashSet.empty(),
    reasons: MutableHashMap.empty(),
    tasks: [],
    changelogBytes: 0,
    firstTaskFailure: undefined,
    sources: new ArchiveSources(),
  };
}

function changelogAllowance(file: PublishedFile, isChangelog: boolean, reserved: number): number {
  if (!isChangelog) return 0;

  return Num.min(Num.min(MAX_CHANGELOG_BYTES, Num.subtract(MAX_CHANGELOG_TOTAL_BYTES, reserved)), file.size);
}

const inspectEntry = Effect.fnUntraced(function* (
  entry: TarEntry,
  state: EntryInspectionState,
  parser: TarParser,
  signal: AbortSignal,
): Effect.fn.Return<Promise<Outcome<EntryResult>>, Error> {
  yield* Effect.try({ try: () => signal.throwIfAborted(), catch: toTarballError });

  if (Num.isGreaterThanOrEqualTo(MutableHashSet.size(state.paths), MAX_ENTRIES))
    return yield* Effect.fail(new Error('Tarball exceeds entry limit'));
  const header = yield* Effect.try({ try: () => entry.header, catch: toTarballError });
  const file = yield* inspectHeader(header, state);

  if (MutableHashSet.has(state.paths, file.path)) return yield* Effect.fail(new Error('Duplicate tarball path'));
  MutableHashSet.add(state.paths, file.path);

  const isChangelog = Str.Equivalence(file.type, 'file') && isChangelogName(posix.basename(file.path));

  const allowance = Num.max(
    changelogAllowance(file, isChangelog, state.changelogBytes),
    yield* state.sources.allowance(file),
  );

  if (isChangelog) state.changelogBytes = Num.sum(state.changelogBytes, allowance);

  // Entry reads start immediately and settle as native Promises; failure destroys the parser before joining tasks.
  const task: Promise<Outcome<EntryResult>> = Effect.runPromise(inspectContent(entry, file, allowance, signal)).then(
    ({ text, sha256 }): Outcome<EntryResult> => ({
      ok: true,
      value: { file: { ...file, sha256 }, text, isChangelog },
    }),
    (cause): Outcome<EntryResult> => {
      state.firstTaskFailure ??= cause;
      parser.destroy(toTarballError(cause));

      return { ok: false, cause };
    },
  );

  return task;
});

const collectEntryResults = Effect.fnUntraced(function* (
  parser: TarParser,
  signal: AbortSignal,
  state: EntryInspectionState,
): Effect.fn.Return<Array<Outcome<EntryResult>>, Error> {
  const iterator = parser[Symbol.asyncIterator]();

  for (;;) {
    const next = yield* Effect.tryPromise({ try: () => iterator.next(), catch: toTarballError });

    if (next.done) break;
    state.tasks.push(yield* inspectEntry(next.value, state, parser, signal));
  }

  return yield* Effect.tryPromise({ try: () => Promise.all(state.tasks), catch: toTarballError });
});

const finalizeEntries = Effect.fnUntraced(function* (
  results: Array<Outcome<EntryResult>>,
  state: EntryInspectionState,
): Effect.fn.Return<Omit<InspectionResult, 'installInspection'>, Error> {
  for (const result of results) {
    if (!result.ok) return yield* Effect.fail(toTarballError(result.cause));
    const { file, text, isChangelog } = result.value;

    if (Str.isNonEmpty(file.path)) state.files.push(file);
    yield* state.sources.capture(file, text);

    if (isChangelog) {
      const changelog = yield* decodeChangelog(file, text, state.reasons);

      if (changelog) state.changelogs.push(changelog);
    }
  }

  return {
    // Effect Array.sort copies; these completed, privately owned builders can sort in place with the same Effect order.
    files: state.files.sort(byPath),
    changelogs: state.changelogs.sort(byPath),
    reasons: Arr.fromIterable(MutableHashMap.keys(state.reasons)),
  };
});

const inspectEntries = Effect.fnUntraced(function* (
  parser: TarParser,
  signal: AbortSignal,
  packageRoot: string,
  inspectInstall: InstallInspector,
): Effect.fn.Return<InspectionResult, Error> {
  const state = createEntryState(packageRoot);

  return yield* Effect.gen(function* () {
    const results = yield* collectEntryResults(parser, signal, state);
    const inspected = yield* finalizeEntries(results, state);
    const installInspection = yield* inspectInstall(inspected.files, state.sources.files);

    return { ...inspected, installInspection };
  }).pipe(
    Effect.onExit((exit) => {
      if (Exit.isSuccess(exit)) return Effect.void;

      return Effect.sync(() => parser.destroy(toTarballError(state.firstTaskFailure ?? exit.cause))).pipe(
        Effect.andThen(Effect.promise(() => Promise.all(state.tasks))),
      );
    }),
  );
});

const unavailableTarball = (url: string, cause: unknown): PackageTarball => ({
  url,
  status: 'unavailable',
  reasons: [Predicate.isError(cause) ? cause.message : 'Tarball inspection failed'],
  files: [],
  changelogs: [],
  installInspection: {
    analysis: {
      status: 'unavailable',
      reasons: ['The package archive could not be inspected'],
      uninspectedPackages: [],
      scripts: [],
      findings: [],
    },
    files: [],
  },
});

const inspectPackageTarball = (
  url: string,
  dist: RegistryVersionManifest['dist'],
  packageRoot: string,
  inspectInstall: InstallInspector,
): Effect.Effect<InspectedTarball, Error> =>
  downloadTarball(url).pipe(
    Effect.tap((body) => verifyIntegrity(body, dist)),
    Effect.flatMap((body) =>
      // The stream lifecycle adapter accepts a Promise callback, not an Effect.
      inspectTarball(body, (parser, signal) =>
        Effect.runPromise(inspectEntries(parser, signal, packageRoot, inspectInstall), { signal }),
      ),
    ),
    Effect.map((result): InspectedTarball => ({
      status: Arr.isReadonlyArrayNonEmpty(result.reasons) ? 'partial' : 'available',
      ...result,
    })),
    Effect.timeout(TIMEOUT_MS),
  );

export const getPackageTarball = Effect.fnUntraced(function* (
  manifest: RegistryVersionManifest,
  inspectInstall: InstallInspector,
): Effect.fn.Return<PackageTarball> {
  const url = manifest.dist.tarball;

  return yield* normalizeSafeTarballUrl(url).pipe(
    Effect.flatMap((normalizedUrl) =>
      inspectPackageTarball(normalizedUrl, manifest.dist, posix.basename(manifest.name), inspectInstall),
    ),
    Effect.map((result) => ({ ...result, url })),
    Effect.catch((cause) => Effect.succeed(unavailableTarball(url, cause))),
  );
});
