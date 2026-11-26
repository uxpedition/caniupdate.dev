import { Array, Data, DateTime, Effect, Exit, Match, Number, Option, Record, Schema, String } from 'effect';
import { FetchHttpClient } from 'effect/http';

import {
  isExactRelease,
  type PackagePublicationTimesIndex,
  RegistryPublicationTimesSchema,
} from '../../../shared/comparison/package/publicationTimes.defs';

const MAX_BYTES = 8 * 1024 * 1024;

const decodeDocument = Schema.decodeUnknownEffect(Schema.fromJsonString(RegistryPublicationTimesSchema));

const ISO_INSTANT = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export class PublicationTimesError extends Data.TaggedError('PublicationTimesError')<{
  readonly reason: 'transport' | 'size' | 'decode' | 'identity' | 'timeout';
}> {}

const failure = (reason: PublicationTimesError['reason']) => new PublicationTimesError({ reason });

const joinChunks = (chunks: readonly Uint8Array[], total: number): Uint8Array => {
  const bytes = new Uint8Array(total);

  Array.reduce(chunks, 0, (offset, chunk) => {
    bytes.set(chunk, offset);

    return Number.sum(offset, chunk.byteLength);
  });

  return bytes;
};

const readBytes = Effect.fnUntraced(function* (reader: ReadableStreamDefaultReader<Uint8Array>) {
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

  return new TextDecoder().decode(joinChunks(chunks, total));
});

const readBody = Effect.fnUntraced(function* (response: Response) {
  const declared = response.headers.get('content-length');
  const body = response.body;
  const length = Option.map(Option.fromNullishOr(declared), Number.Number);

  if (
    Option.exists(
      length,
      (value) => !globalThis.Number.isFinite(value) || !Number.between(value, { minimum: 0, maximum: MAX_BYTES }),
    )
  ) {
    yield* Effect.promise(async () => {
      await body?.cancel().catch(() => {});
    });

    return yield* Effect.fail(failure('size'));
  }

  if (body === null) return yield* Effect.fail(failure('transport'));

  return yield* Effect.acquireUseRelease(
    Effect.sync(() => body.getReader()),
    readBytes,
    (reader, exit) =>
      Effect.promise(async () => {
        if (Exit.isFailure(exit)) await reader.cancel().catch(() => {});
        reader.releaseLock();
      }),
  );
});

const decodeTimestamp = Schema.decodeUnknownOption(Schema.String.check(Schema.isPattern(ISO_INSTANT)));

const validCalendarDate = (value: string): boolean => {
  const date = String.slice(0, 10)(value);

  return Option.exists(DateTime.make(`${date}T00:00:00Z`), (parsed) =>
    String.startsWith(date)(DateTime.formatIso(parsed)),
  );
};

const normalizeTimestamp = Option.flatMap(decodeTimestamp);

const validTimestamp = Option.filter(validCalendarDate);

const parsedTimestamp = Option.flatMap(DateTime.make);

const formattedTimestamp = Option.map(DateTime.formatIso);

const publicationStatus = (expected: number, available: number): PackagePublicationTimesIndex['status'] =>
  Match.value(available).pipe(
    Match.when(0, () => 'unavailable' as const),
    Match.when(expected, () => 'available' as const),
    Match.orElse(() => 'partial' as const),
  );

const project = (
  packageName: string,
  document: typeof RegistryPublicationTimesSchema.Type,
): PackagePublicationTimesIndex => {
  const times = document.time ?? {};

  const result = Record.reduce(
    document.versions,
    { expected: 0, dates: Record.empty<string, string>() },
    (state, _, version) => {
      if (!isExactRelease(version)) return state;

      state.expected = Number.sum(state.expected, 1);

      const timestamp = Record.get(times, version).pipe(
        normalizeTimestamp,
        validTimestamp,
        parsedTimestamp,
        formattedTimestamp,
      );

      Option.match(timestamp, {
        onNone: () => undefined,
        onSome: (value) => {
          state.dates[version] = value;
        },
      });

      return state;
    },
  );

  return {
    packageName,
    status: publicationStatus(result.expected, Record.size(result.dates)),
    publishedAtByVersion: result.dates,
  };
};

export const getPackagePublicationTimes = Effect.fn('PublicationTimes.get')(
  function* (packageName: string) {
    const fetch = yield* FetchHttpClient.Fetch;

    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}`, {
          headers: { accept: 'application/json' },
          redirect: 'manual',
          credentials: 'omit',
          signal,
        }),
      catch: () => failure('transport'),
    });

    if (!response.ok) {
      yield* Effect.promise(async () => {
        await response.body?.cancel().catch(() => {});
      });

      return yield* Effect.fail(failure('transport'));
    }

    const text = yield* readBody(response);
    const document = yield* decodeDocument(text).pipe(Effect.mapError(() => failure('decode')));

    if (!String.Equivalence(document.name, packageName)) return yield* Effect.fail(failure('identity'));

    return project(packageName, document);
  },
  Effect.timeoutOrElse({ duration: '10 seconds', orElse: () => Effect.fail(failure('timeout')) }),
);
