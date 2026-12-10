import { Array, Data, DateTime, Effect, Exit, Number, Option, Schema, String } from 'effect';
import { FetchHttpClient } from 'effect/http';

import { PackageNameSchema } from '../../../shared/comparison/package/package.defs';
import { ExactReleaseSchema } from '../../../shared/comparison/package/publicationTimes.defs';

const MAX_BYTES = 64 * 1024;

const validContentLength = Schema.is(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_BYTES })));

const ISO_INSTANT = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const TimestampSchema = Schema.String.check(
  Schema.isPattern(ISO_INSTANT),
  Schema.makeFilter((value) => {
    const date = String.slice(0, 10)(value);

    return Option.exists(DateTime.make(`${date}T00:00:00Z`), (parsed) =>
      String.startsWith(date)(DateTime.formatIso(parsed)),
    );
  }),
);

const decodeRelease = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      versionKey: Schema.Struct({
        system: Schema.Literal('NPM'),
        name: PackageNameSchema,
        version: ExactReleaseSchema,
      }),
      publishedAt: Schema.optionalKey(TimestampSchema),
    }),
  ),
);

class PublicationTimesError extends Data.TaggedError('PublicationTimesError')<{
  readonly reason: 'transport' | 'size' | 'decode' | 'identity' | 'timeout';
}> {}

const failure = (reason: PublicationTimesError['reason']) => new PublicationTimesError({ reason });

const readText = Effect.fnUntraced(function* (reader: ReadableStreamDefaultReader<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let done = false;

  yield* Effect.whileLoop({
    while: () => !done,
    body: () =>
      Effect.gen(function* () {
        const chunk = yield* Effect.tryPromise({ try: () => reader.read(), catch: () => failure('transport') });

        if (chunk.done) {
          done = true;

          return;
        }

        total = Number.sum(total, chunk.value.byteLength);

        if (Number.isGreaterThan(total, MAX_BYTES)) return yield* Effect.fail(failure('size'));
        chunks.push(chunk.value);
      }),
    step: () => {},
  });

  // Buffer allocation and UTF-8 decoding use the native byte-stream representation.
  const bytes = new Uint8Array(total);
  Array.reduce(chunks, 0, (offset, chunk) => {
    bytes.set(chunk, offset);

    return Number.sum(offset, chunk.byteLength);
  });

  return yield* Effect.try({
    try: () => new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    catch: () => failure('decode'),
  });
});

const cancelBody = (body: ReadableStream<Uint8Array> | null) =>
  Effect.promise(async () => {
    await body?.cancel().catch(() => {});
  });

const readBody = Effect.fnUntraced(function* (response: Response) {
  const body = response.body;
  const length = Option.map(Option.fromNullishOr(response.headers.get('content-length')), Number.Number);

  if (Option.exists(length, (value) => !validContentLength(value))) {
    yield* cancelBody(body);

    return yield* Effect.fail(failure('size'));
  }

  if (body === null) return yield* Effect.fail(failure('transport'));

  // The Web Stream reader must be cancelled on early exit and have its lock released on every exit.
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => body.getReader()),
    readText,
    (reader, exit) =>
      Effect.promise(async () => {
        if (Exit.isFailure(exit)) await reader.cancel().catch(() => {});
        reader.releaseLock();
      }),
  );
});

/** deps.dev reports the npm authority's publication time for one exact release, when indexed. */
export const getReleasePublishedAt = Effect.fn('DepsDev.getReleasePublishedAt')(
  function* (packageName: string, version: string) {
    const fetch = yield* FetchHttpClient.Fetch;

    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(
          `https://api.deps.dev/v3/systems/npm/packages/${encodeURIComponent(packageName)}/versions/${encodeURIComponent(version)}`,
          {
            headers: { accept: 'application/json' },
            redirect: 'manual',
            credentials: 'omit',
            signal,
          },
        ),
      catch: () => failure('transport'),
    });

    if (!response.ok) {
      yield* cancelBody(response.body);

      if (Number.Equivalence(response.status, 404)) return Option.none<string>();

      return yield* Effect.fail(failure('transport'));
    }

    const text = yield* readBody(response);
    const release = yield* decodeRelease(text).pipe(Effect.mapError(() => failure('decode')));

    if (
      !String.Equivalence(release.versionKey.name, packageName) ||
      !String.Equivalence(release.versionKey.version, version)
    ) {
      return yield* Effect.fail(failure('identity'));
    }

    return Option.fromUndefinedOr(release.publishedAt).pipe(
      Option.flatMap(DateTime.make),
      Option.map(DateTime.formatIso),
    );
  },
  Effect.timeoutOrElse({ duration: '10 seconds', orElse: () => Effect.fail(failure('timeout')) }),
);
