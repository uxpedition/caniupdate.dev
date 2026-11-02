import { Buffer } from 'node:buffer';
import { createHash, timingSafeEqual } from 'node:crypto';

import { Array as Arr, Boolean as Bool, Effect, Exit, flow, Number as Num, Schema, String as Str } from 'effect';

import type { RegistryVersionManifest } from '../../../shared/comparison/package/package.defs';
import { awaitNativeTarballOperation, toTarballError } from './tarballStreaming';

const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

const supportedAlgorithms = [
  { name: 'sha512', isToken: Str.startsWith('sha512-') },
  { name: 'sha384', isToken: Str.startsWith('sha384-') },
  { name: 'sha256', isToken: Str.startsWith('sha256-') },
] as const;

const isIntegrityToken = Schema.is(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/)));

const isShasum = Schema.is(Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/i)));

const splitIntegrity = flow(Str.trim, Str.split(/\s+/));

// Every supported SRI algorithm label, including its separator, occupies seven characters.
const integrityDigest = Str.slice(7);

const normalizeDefects = Effect.catchDefect((cause) => Effect.fail(toTarballError(cause)));

const hasResponseBody = (response: Response): response is Response & { body: ReadableStream<Uint8Array> } =>
  Bool.Boolean(response.body);

const matchesDigest = (token: string, digest: Buffer): boolean => {
  const encoded = integrityDigest(token);

  if (!isIntegrityToken(encoded)) return false;
  // Crypto and Buffer own binary decoding and constant-time comparison.
  const expected = Buffer.from(encoded, 'base64');

  return Num.Equivalence(expected.length, digest.length) && timingSafeEqual(expected, digest);
};

export const verifyIntegrity = Effect.fnUntraced(function* (
  body: Buffer,
  dist: Pick<RegistryVersionManifest['dist'], 'integrity' | 'shasum'>,
): Effect.fn.Return<void, Error> {
  if (dist.integrity !== undefined) {
    const tokens = splitIntegrity(dist.integrity);

    for (const algorithm of supportedAlgorithms) {
      if (!Arr.some(tokens, algorithm.isToken)) continue;

      const digest = yield* Effect.try({
        try: () => createHash(algorithm.name).update(body).digest(),
        catch: toTarballError,
      });

      const matched = yield* Effect.try({
        try: () => Arr.some(tokens, (token) => algorithm.isToken(token) && matchesDigest(token, digest)),
        catch: toTarballError,
      });

      // The first supported algorithm is authoritative, even when a weaker digest matches.
      if (!matched) return yield* Effect.fail(new Error('Tarball integrity mismatch'));

      return;
    }

    return yield* Effect.fail(new Error('Unsupported or malformed tarball integrity'));
  }

  if (!isShasum(dist.shasum)) return yield* Effect.fail(new Error('Tarball shasum mismatch'));
  const digest = yield* Effect.try({ try: () => createHash('sha1').update(body).digest('hex'), catch: toTarballError });

  if (!Str.Equivalence(digest, Str.toLowerCase(dist.shasum)))
    return yield* Effect.fail(new Error('Tarball shasum mismatch'));
}, normalizeDefects);

export const normalizeSafeTarballUrl = Effect.fnUntraced(function* (url: string): Effect.fn.Return<string, Error> {
  const parsed = yield* Effect.try({ try: () => new URL(url), catch: toTarballError });

  if (
    !Str.Equivalence(parsed.origin, 'https://registry.npmjs.org') ||
    Bool.Boolean(parsed.username) ||
    Bool.Boolean(parsed.password) ||
    Bool.Boolean(parsed.hash)
  ) {
    return yield* Effect.fail(new Error('Tarball URL must use the public npm HTTPS registry'));
  }

  return parsed.href;
}, normalizeDefects);

const consumeBody = Effect.fnUntraced(function* (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Effect.fn.Return<{ chunks: Uint8Array[]; size: number }, Error> {
  const chunks: Uint8Array[] = [];
  const read = awaitNativeTarballOperation(() => reader.read());
  let size = 0;

  for (;;) {
    yield* Effect.try({ try: () => signal.throwIfAborted(), catch: toTarballError });
    const { done, value } = yield* read;

    if (done) break;
    size = Num.sum(size, value.byteLength);

    if (Num.isGreaterThan(size, MAX_DOWNLOAD_BYTES))
      return yield* Effect.fail(new Error('Tarball exceeds download byte limit'));
    chunks.push(value);
  }

  return { chunks, size };
}, normalizeDefects);

type Restore = <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>;

const cancelBody = Effect.fnUntraced(function* (
  cancel: () => Promise<void> | undefined,
  release: () => void,
  controller: AbortController,
  restore: Restore,
): Effect.fn.Return<void, Error> {
  // Await the SDK cancellation without returning its opaque value through another Promise.
  const pending = yield* Effect.sync(async () => {
    await cancel();
  });

  yield* restore(Effect.tryPromise({ try: () => pending, catch: toTarballError })).pipe(
    Effect.onInterrupt(() =>
      Effect.sync(() => controller.abort()).pipe(
        Effect.andThen(Effect.promise(() => pending.then(release, () => undefined))),
      ),
    ),
  );
  yield* Effect.try({ try: release, catch: toTarballError });
});

const noRelease = (): void => {};

const readTarballBody = (body: ReadableStream<Uint8Array>, controller: AbortController): Effect.Effect<Buffer, Error> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const reader = yield* Effect.try({ try: () => body.getReader(), catch: toTarballError });

      const outcome = yield* Effect.exit(
        restore(consumeBody(reader, controller.signal)).pipe(
          Effect.onInterrupt(() => Effect.sync(() => controller.abort())),
        ),
      );

      // Keep native finally precedence: failed cancellation skips releaseLock and replaces a read failure.
      yield* cancelBody(
        () => reader.cancel(),
        () => reader.releaseLock(),
        controller,
        restore,
      );

      if (Exit.isFailure(outcome)) return yield* Effect.failCause(outcome.cause);

      return yield* Effect.try({
        try: () => Buffer.concat(outcome.value.chunks, outcome.value.size),
        catch: toTarballError,
      });
    }),
  );

export const downloadTarball = Effect.fnUntraced(function* (url: string): Effect.fn.Return<Buffer, Error> {
  const normalized = yield* normalizeSafeTarballUrl(url);
  const controller = new AbortController();

  // Keep one request signal alive through body consumption, not only until fetch resolves.
  const response = yield* awaitNativeTarballOperation(() =>
    fetch(normalized, { signal: controller.signal, redirect: 'manual' }),
  ).pipe(Effect.onInterrupt(() => Effect.sync(() => controller.abort())));

  if (!response.ok || !hasResponseBody(response)) {
    yield* Effect.uninterruptibleMask((restore) =>
      cancelBody(() => response.body?.cancel(), noRelease, controller, restore),
    );

    return yield* Effect.fail(new Error('Tarball request failed'));
  }

  // Effect exposes the native constructor: null/empty become 0, hex is accepted, Infinity exceeds the limit.
  if (Num.isGreaterThan(Num.Number(response.headers.get('content-length')), MAX_DOWNLOAD_BYTES)) {
    yield* Effect.uninterruptibleMask((restore) =>
      cancelBody(() => response.body.cancel(), noRelease, controller, restore),
    );

    return yield* Effect.fail(new Error('Tarball exceeds download byte limit'));
  }

  return yield* readTarballBody(response.body, controller);
}, normalizeDefects);
