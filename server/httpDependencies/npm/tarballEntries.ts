import { Buffer } from 'node:buffer';
import { createHash, type Hash } from 'node:crypto';
import { posix } from 'node:path';

import { Array as Arr, Effect, flow, MutableHashMap, Number as Num, Schema, String as Str } from 'effect';
import type { Header } from 'tar-stream';

import type { PublishedFile, ShippedChangelog } from '../../../shared/comparison/evidence/tarball.defs';
import { awaitNativeTarballOperation, toTarballError } from './tarballStreaming';

const isEntryType = Schema.is(Schema.Literals(['file', 'directory', 'symlink', 'link']));

const isEntrySize = Schema.is(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 32 * 1024 * 1024 })));

const isPathText = Schema.is(
  Schema.String.check(Schema.isMaxLength(4096), Schema.isPattern(/^[^\x00-\x1f\x7f\\]*$(?![\s\S])/)),
);

const normalizeDefects = Effect.catchDefect((cause) => Effect.fail(toTarballError(cause)));

const noNextArguments = [] as const;

const isUnsafePart = Schema.is(Schema.Literals(['', '.', '..']));

const hasTrailingSlash = Str.endsWith('/');

const withoutTrailingSlash = Str.slice(0, -1);

const decodeContentChunk = flow(
  Schema.decodeUnknownEffect(Schema.declare(Buffer.isBuffer)),
  Effect.mapError(() => new Error('Invalid tarball content chunk')),
);

// Bind root-relative operators once per archive, rather than once per entry.
export type ArchivePathRoot = {
  readonly name: string;
  readonly isChild: (path: string) => boolean;
  readonly relativePath: (path: string) => string;
};

const archivePath = Effect.fnUntraced(function* (
  name: string,
  directory: boolean,
  root: ArchivePathRoot,
): Effect.fn.Return<string, Error> {
  const path = directory && hasTrailingSlash(name) ? withoutTrailingSlash(name) : name;

  if (
    !isPathText(path) ||
    Arr.some(Str.split(path, '/'), isUnsafePart) ||
    (path !== root.name && !root.isChild(path))
  ) {
    return yield* Effect.fail(new Error('Unsafe or unsupported tarball path'));
  }

  if (path === root.name && !directory) return yield* Effect.fail(new Error('Invalid tarball root'));

  return root.relativePath(path);
});

const inspectLink = Effect.fnUntraced(function* (
  header: Header,
  root: ArchivePathRoot,
): Effect.fn.Return<string, Error> {
  const target = header.linkname;

  if (!target || Num.isGreaterThan(target.length, 4096) || posix.isAbsolute(target) || !isPathText(target)) {
    return yield* Effect.fail(new Error('Unsafe tarball link'));
  }

  // Hardlinks are archive-root-relative; symlinks are relative to their containing directory.
  const resolved = header.type === 'link' ? target : posix.join(posix.dirname(header.name), target);
  yield* archivePath(resolved, false, root);

  return target;
});

const validateEntrySize = Effect.fnUntraced(function* ({ size, type }: Header): Effect.fn.Return<void, Error> {
  if (!isEntrySize(size)) return yield* Effect.fail(new Error('Invalid tarball entry size'));

  if (type !== 'file' && size !== 0) return yield* Effect.fail(new Error('Invalid non-file tarball entry size'));
});

export const inspectHeader = Effect.fnUntraced(function* (
  header: Header,
  state: { packageRoot: string; archiveRoot: ArchivePathRoot | undefined },
): Effect.fn.Return<PublishedFile, Error> {
  const { type, size } = header;

  if (!isEntryType(type)) return yield* Effect.fail(new Error('Unsupported tarball entry type'));
  yield* validateEntrySize(header);
  const headerName = header.name;
  const existingRoot = state.archiveRoot;
  const rootName = existingRoot?.name ?? Str.split(headerName, '/')[0] ?? '';

  if (rootName !== 'package' && rootName !== state.packageRoot)
    return yield* Effect.fail(new Error('Unsupported tarball root'));

  const root = existingRoot ?? {
    name: rootName,
    isChild: Str.startsWith(`${rootName}/`),
    relativePath: Str.slice(Num.increment(rootName.length)),
  };

  const file: PublishedFile = {
    path: yield* archivePath(header.name, type === 'directory', root),
    type,
    size,
    sha256: null,
  };

  state.archiveRoot = root;

  if (type === 'link' || type === 'symlink') return { ...file, linkTarget: yield* inspectLink(header, root) };

  return file;
}, normalizeDefects);

type ContentState = {
  hash: Hash | null;
  text: Buffer[];
  captured: number;
  actual: number;
  allowance: number;
};

const consumeContentChunk = Effect.fnUntraced(function* (
  value: Buffer,
  state: ContentState,
  signal: AbortSignal,
): Effect.fn.Return<void, Error> {
  yield* Effect.try({ try: () => signal.throwIfAborted(), catch: toTarballError });
  state.actual = Num.sum(state.actual, value.length);
  yield* Effect.try({ try: () => state.hash?.update(value), catch: toTarballError });

  if (Num.isGreaterThanOrEqualTo(state.captured, state.allowance)) return;
  const part = value.subarray(0, Num.subtract(state.allowance, state.captured));
  state.text.push(part);
  state.captured = Num.sum(state.captured, part.length);
});

const consumeEntry = Effect.fnUntraced(function* (
  entry: AsyncIterable<unknown>,
  state: ContentState,
  signal: AbortSignal,
): Effect.fn.Return<void, Error> {
  const iterator = yield* Effect.try({ try: () => entry[Symbol.asyncIterator](), catch: toTarballError });
  const nextEntry = yield* Effect.try({ try: () => iterator.next, catch: toTarballError });

  const readNext = awaitNativeTarballOperation<IteratorResult<unknown>>(() =>
    Reflect.apply(nextEntry, iterator, noNextArguments),
  );

  const consumeChunk = Effect.flatMap((chunk: Buffer) => consumeContentChunk(chunk, state, signal));

  // Close only on a body failure; next() rejection must not close the iterator.
  const closeOnFailure = Effect.onError<Error, void, never>(() =>
    Effect.tryPromise({
      try: async () => {
        await iterator.return?.();
      },
      catch: toTarballError,
    }).pipe(Effect.ignore),
  );

  for (;;) {
    const next = yield* readNext;

    if (next.done) return;
    yield* decodeContentChunk(next.value).pipe(consumeChunk, closeOnFailure);
  }
});

export const inspectContent = Effect.fnUntraced(function* (
  entry: AsyncIterable<unknown>,
  file: PublishedFile,
  allowance: number,
  signal: AbortSignal,
): Effect.fn.Return<{ text: Buffer; sha256: string | null }, Error> {
  const hash = yield* Effect.try({
    try: () => (Str.Equivalence(file.type, 'file') ? createHash('sha256') : null),
    catch: toTarballError,
  });

  const state: ContentState = { hash, text: [], captured: 0, actual: 0, allowance };
  yield* consumeEntry(entry, state, signal);

  if (state.actual !== file.size) return yield* Effect.fail(new Error('Incomplete tarball entry'));

  return yield* Effect.try({
    try: () => ({ text: Buffer.concat(state.text, state.captured), sha256: state.hash?.digest('hex') ?? null }),
    catch: toTarballError,
  });
}, normalizeDefects);

export const decodeChangelog = Effect.fnUntraced(function* (
  file: PublishedFile,
  text: Buffer,
  reasons: MutableHashMap.MutableHashMap<string, true>,
): Effect.fn.Return<ShippedChangelog | null> {
  const truncated = Num.isLessThan(text.length, file.size);

  if (truncated) MutableHashMap.set(reasons, 'Shipped changelog text exceeded inspection limits', true);

  return yield* Effect.try({
    // Streaming decode drops an incomplete trailing UTF-8 sequence only when deliberately truncated.
    try: () => new TextDecoder('utf-8', { fatal: true }).decode(text, { stream: truncated }),
    catch: toTarballError,
  }).pipe(
    Effect.map((body) => ({ path: file.path, body, truncated })),
    Effect.catch(() => {
      MutableHashMap.set(reasons, 'A shipped changelog was not valid UTF-8 text', true);

      return Effect.succeed(null);
    }),
  );
});
