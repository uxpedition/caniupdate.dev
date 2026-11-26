import { Buffer } from 'node:buffer';

import type { DurableObjectStorage } from '@cloudflare/workers-types';
import { and, asc, eq, inArray, isNotNull, lte } from 'drizzle-orm';
import { drizzle, type DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';
import { migrate } from 'drizzle-orm/durable-sqlite/migrator';
import {
  Array,
  Cause,
  Clock,
  Effect,
  Exit,
  MutableHashMap,
  Number,
  Option,
  Predicate,
  Result,
  Schema,
  String,
} from 'effect';

import {
  EvidenceCacheError,
  EvidenceCacheMiss,
  EvidenceStorageCorruptionError,
  EvidenceStorageError,
} from '../../server/comparison/evidence/errors';
import type {
  ComparisonEvidenceCache,
  ComparisonEvidenceCacheDecision,
  ComparisonEvidenceCacheOptions,
} from '../../server/comparison/evidence/services';
import { evidenceChunks, evidenceRecords } from '../../shared/db/evidenceSchema';
import evidenceMigrations from './migrations.generated.json' with { type: 'json' };

export { EvidenceStorageCorruptionError, EvidenceStorageError };

// 43,690 UTF-16 units fit 128 KiB even at three UTF-8 bytes per unit.
const CHUNK_UTF16_UNITS = 43_690;

type RecordRow = typeof evidenceRecords.$inferSelect;

type CachedValue = { found: true; value: unknown } | { found: false };

const isHighSurrogate = Number.between({ minimum: 0xd800, maximum: 0xdbff });

const isLowSurrogate = Number.between({ minimum: 0xdc00, maximum: 0xdfff });

// Clock defects retain the original native failure at this synchronous storage/Promise boundary.
const currentTimeMillis = Clock.currentTimeMillis.pipe(Effect.catchDefect(Effect.fail));

/** Persisted chunk payloads stay strings; anything else on the row is corruption. */
const isScalarString = Schema.is(Schema.String);

const isValidMetadata = Schema.is(
  Schema.Struct({
    chunkCount: Schema.Int.check(Schema.isGreaterThan(0)),
    byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    expiresAt: Schema.NullOr(Schema.Int),
  }),
);

const validateMetadata = Result.liftPredicate(
  isValidMetadata,
  () => new EvidenceStorageCorruptionError({ detail: 'Evidence metadata is invalid' }),
);

const unwrapCacheFailure = Effect.mapError((failure: InstanceType<typeof EvidenceCacheError>) => failure.cause);

function observeCacheDecision<T>(
  options: ComparisonEvidenceCacheOptions<T>,
  decision: ComparisonEvidenceCacheDecision,
): Effect.Effect<void> {
  // Read and call the diagnostic method together so accessors and its receiver retain their behavior.
  return Effect.try({ try: () => options.observe?.(decision), catch: (cause) => cause }).pipe(Effect.ignore);
}

// Effect.tryPromise calls .then directly; await must instead consume the caller's native Promise.
// Resume with the reference, not an async return value: resolving it here would precede cacheability.
function awaitCachePromise<T>(evaluate: () => Promise<T>): Effect.Effect<T, InstanceType<typeof EvidenceCacheError>> {
  return Effect.callback((resume) => {
    void (async () => {
      try {
        resume(Effect.succeed(await evaluate()));
      } catch (cause) {
        resume(Effect.fail(new EvidenceCacheError({ cause })));
      }
    })();
  });
}

// runPromise adds completion continuations. Resolve at the Effect's completion instead, preserving
// synchronous hits and the separate populate/loadMissing/public native Promise resolution stages.
function runCachePromise<T>(
  effect: Effect.Effect<T | Promise<T>, InstanceType<typeof EvidenceCacheError>>,
): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  Effect.runCallback(effect.pipe(unwrapCacheFailure), {
    onExit: (exit) => Exit.match(exit, { onSuccess: resolve, onFailure: (cause) => reject(Cause.squash(cause)) }),
  });

  return promise;
}

/** SQLite-backed cache used by one PackageEvidence object. Rows and chunks are replaced atomically. */
export class SqlEvidenceCache implements ComparisonEvidenceCache {
  private readonly inFlight = MutableHashMap.empty<string, Promise<unknown>>();
  private readonly db: DrizzleSqliteDODatabase;

  constructor(storage: DurableObjectStorage) {
    try {
      const db = drizzle(storage);
      migrate(db, { migrations: evidenceMigrations });
      this.db = db;
    } catch (cause) {
      throw new EvidenceStorageError({ operation: 'initialize', cause });
    }
  }

  /** A committed, fresh snapshot only: never clean up, join, or execute a loader. */
  readonly cacheOnly: ComparisonEvidenceCache = {
    load: <T>(key: string, _loader: () => Promise<T>, options: ComparisonEvidenceCacheOptions<T>): Promise<T> =>
      runCachePromise(
        Effect.gen({ self: this }, function* () {
          const cached = yield* currentTimeMillis.pipe(
            Effect.flatMap((now) => Effect.try({ try: () => this.read(key, now, false), catch: (cause) => cause })),
            Effect.mapError((cause) => new EvidenceCacheError({ cause })),
          );

          if (!cached.found) {
            yield* observeCacheDecision(options, 'miss');

            return yield* new EvidenceCacheError({ cause: new EvidenceCacheMiss() });
          }

          const value = yield* validateValue(cached.value, options);
          yield* observeCacheDecision(options, 'hit');

          return value;
        }),
      ),
  };

  load<T>(key: string, loader: () => Promise<T>, options: ComparisonEvidenceCacheOptions<T>): Promise<T> {
    const lookup = Effect.gen({ self: this }, function* () {
      const existing = MutableHashMap.get(this.inFlight, key);

      if (Option.isSome(existing)) {
        const shared = yield* awaitCachePromise(() => existing.value);

        const value = yield* validateValue(shared, options);
        yield* observeCacheDecision(options, 'coalesced');

        return value;
      }

      yield* Effect.try({ try: () => this.cleanupExpired(), catch: (cause) => new EvidenceCacheError({ cause }) });

      // Expiry cleanup precedes the separate wall-clock read immediately before synchronous SQLite lookup.
      const cached = yield* currentTimeMillis.pipe(
        Effect.flatMap((now) => Effect.try({ try: () => this.read(key, now), catch: (cause) => cause })),
        Effect.mapError((cause) => new EvidenceCacheError({ cause })),
      );

      if (cached.found) {
        const value = yield* validateValue(cached.value, options);
        yield* observeCacheDecision(options, 'hit');

        return value;
      }

      yield* observeCacheDecision(options, 'miss');

      return this.loadMissing(key, loader, options);
    });

    return runCachePromise<T>(lookup);
  }

  private loadMissing<T>(
    key: string,
    loader: () => Promise<T>,
    options: ComparisonEvidenceCacheOptions<T>,
  ): Promise<T> {
    const missing = Effect.gen({ self: this }, function* () {
      // populate starts the loader synchronously before installation, including synchronous reentrancy.
      const pending = yield* Effect.sync(() => this.populate(key, loader, options));
      MutableHashMap.set(this.inFlight, key, pending);

      // Attach cleanup only after installation: even a synchronous loader throw must not poison the map.
      return yield* awaitCachePromise(() => pending).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (Option.exists(MutableHashMap.get(this.inFlight, key), (current) => current === pending))
              MutableHashMap.remove(this.inFlight, key);
          }),
        ),
      );
    });

    return runCachePromise<T>(missing);
  }

  cleanupExpired(now: number | undefined = undefined): void {
    Effect.gen({ self: this }, function* () {
      const current = Predicate.isUndefined(now) ? yield* currentTimeMillis : now;

      // Drizzle requires a synchronous transaction callback; run its composed statements before returning.
      yield* storageOperation('cleanup', () =>
        this.db.transaction((tx) =>
          Effect.gen(function* () {
            const expired = yield* storageOperation('cleanup', () =>
              and(isNotNull(evidenceRecords.expiresAt), lte(evidenceRecords.expiresAt, current)),
            );

            // Keep this SELECT unexecuted: SQLite uses it as the chunk deletion's subquery.
            const keys = yield* storageOperation('cleanup', () =>
              tx.select({ key: evidenceRecords.key }).from(evidenceRecords).where(expired),
            );

            yield* storageOperation('cleanup', () =>
              tx.delete(evidenceChunks).where(inArray(evidenceChunks.key, keys)).run(),
            );
            yield* storageOperation('cleanup', () => tx.delete(evidenceRecords).where(expired).run());
          }).pipe(Effect.result, Effect.runSync, Result.getOrThrow),
        ),
      );
    }).pipe(Effect.result, Effect.runSync, Result.getOrThrow);
  }

  private populate<T>(key: string, loader: () => Promise<T>, options: ComparisonEvidenceCacheOptions<T>): Promise<T> {
    const population = Effect.gen({ self: this }, function* () {
      const value = yield* awaitCachePromise(loader);

      const cacheable = yield* Effect.try({
        try: () => options.cacheable(value),
        catch: (cause) => new EvidenceCacheError({ cause }),
      });

      if (cacheable) {
        yield* Effect.try({
          try: () => this.write(key, value, options.ttlMs),
          catch: (cause) => new EvidenceCacheError({ cause }),
        });
      }

      return value;
    });

    return runCachePromise<T>(population);
  }

  private read(key: string, now: number, deleteExpired = true): CachedValue {
    return Effect.gen({ self: this }, function* () {
      const row = yield* storageOperation('read', () =>
        this.db.select().from(evidenceRecords).where(eq(evidenceRecords.key, key)).get(),
      );

      if (row === undefined) return { found: false } as const;
      yield* Effect.fromResult(validateMetadata(row));

      if (!Predicate.isNull(row.expiresAt) && Number.isLessThanOrEqualTo(row.expiresAt, now)) {
        if (deleteExpired) yield* Effect.try({ try: () => this.delete(key), catch: (cause) => cause });

        return { found: false } as const;
      }

      const serialized = yield* Effect.try({ try: () => this.readSerialized(row), catch: (cause) => cause });

      // Native JSON parsing preserves its value categories and original syntax-error cause.
      // The caller's isValid predicate, not this generic cache, owns domain decoding.
      return yield* Effect.fromResult(
        Result.try({
          try: (): CachedValue => {
            const value: unknown = JSON.parse(serialized);

            return { found: true, value };
          },
          catch: (cause) => new EvidenceStorageCorruptionError({ detail: 'Evidence payload is not valid JSON', cause }),
        }),
      );
    }).pipe(Effect.result, Effect.runSync, Result.getOrThrow);
  }

  private readSerialized(row: RecordRow): string {
    const chunks = storageOperation('read', () =>
      this.db
        .select({ chunkIndex: evidenceChunks.chunkIndex, payload: evidenceChunks.payload })
        .from(evidenceChunks)
        .where(eq(evidenceChunks.key, row.key))
        .orderBy(asc(evidenceChunks.chunkIndex))
        .all(),
    ).pipe(Effect.result, Effect.runSync, Result.getOrThrow);

    return Effect.gen(function* () {
      if (!Number.Equivalence(chunks.length, row.chunkCount))
        return yield* Effect.fail(new EvidenceStorageCorruptionError({ detail: 'Evidence chunks are incomplete' }));

      // Effect.reduce visits numeric positions, including holes, without copying the SQL row array.
      const serialized = yield* Effect.reduce(
        chunks,
        () => '',
        (value, chunk, index) => {
          if (chunk === undefined || !Number.Equivalence(chunk.chunkIndex, index) || !isScalarString(chunk.payload)) {
            return Effect.fail(new EvidenceStorageCorruptionError({ detail: 'Evidence chunk order is invalid' }));
          }

          return Effect.succeed(String.concat(value, chunk.payload));
        },
      );

      if (!Number.Equivalence(Buffer.byteLength(serialized, 'utf8'), row.byteLength)) {
        return yield* Effect.fail(new EvidenceStorageCorruptionError({ detail: 'Evidence payload length is invalid' }));
      }

      return serialized;
    }).pipe(Effect.result, Effect.runSync, Result.getOrThrow);
  }

  private write<T>(key: string, value: T, ttlMs: number | null): void {
    Effect.gen({ self: this }, function* () {
      const serialized = yield* storageOperation('serialize', () => JSON.stringify(value));

      if (serialized === undefined)
        return yield* Effect.fail(
          new EvidenceStorageError({
            operation: 'serialize',
            cause: new TypeError('Evidence value cannot be serialized'),
          }),
        );
      const chunks = yield* Effect.try({ try: () => splitUtf8(serialized), catch: (cause) => cause });

      // Clock/coercion failures remain outside the serialize/write storage-error boundaries.
      const expiresAt = Predicate.isNull(ttlMs) ? null : Number.sum(yield* currentTimeMillis, ttlMs);

      const byteLength = yield* Effect.try({
        try: () => Buffer.byteLength(serialized, 'utf8'),
        catch: (cause) => cause,
      });

      yield* storageOperation('write', () =>
        this.db.transaction((tx) =>
          Effect.gen(function* () {
            yield* storageOperation('write', () => tx.delete(evidenceChunks).where(eq(evidenceChunks.key, key)).run());
            yield* storageOperation('write', () =>
              tx.delete(evidenceRecords).where(eq(evidenceRecords.key, key)).run(),
            );
            yield* storageOperation('write', () =>
              tx.insert(evidenceRecords).values({ key, expiresAt, chunkCount: chunks.length, byteLength }).run(),
            );
            // Discard results while traversing the existing dense chunk array, without entries/payload copies.
            yield* Effect.forEach(
              chunks,
              (payload, chunkIndex) =>
                storageOperation('write', () => tx.insert(evidenceChunks).values({ key, chunkIndex, payload }).run()),
              { discard: true },
            );
          }).pipe(Effect.result, Effect.runSync, Result.getOrThrow),
        ),
      );
    }).pipe(Effect.result, Effect.runSync, Result.getOrThrow);
  }

  private delete(key: string): void {
    storageOperation('delete', () =>
      this.db.transaction((tx) =>
        Effect.gen(function* () {
          yield* storageOperation('delete', () => tx.delete(evidenceChunks).where(eq(evidenceChunks.key, key)).run());
          yield* storageOperation('delete', () => tx.delete(evidenceRecords).where(eq(evidenceRecords.key, key)).run());
        }).pipe(Effect.result, Effect.runSync, Result.getOrThrow),
      ),
    ).pipe(Effect.result, Effect.runSync, Result.getOrThrow);
  }
}

type StorageOperation = 'read' | 'write' | 'cleanup' | 'delete' | 'serialize';

function storageOperation<T>(
  operation: StorageOperation,
  run: () => T,
): Effect.Effect<T, InstanceType<typeof EvidenceStorageError> | InstanceType<typeof EvidenceStorageCorruptionError>> {
  return Effect.try({
    try: run,
    catch: (cause) =>
      cause instanceof EvidenceStorageError || cause instanceof EvidenceStorageCorruptionError
        ? cause
        : new EvidenceStorageError({ operation, cause }),
  });
}

// Only hits and joiners validate; the predicate keeps its options receiver and original thrown failure.
function validateValue<T, V>(
  value: V,
  options: ComparisonEvidenceCacheOptions<T>,
): Effect.Effect<T, InstanceType<typeof EvidenceCacheError>> {
  return Effect.flatMap(
    Effect.try({
      try: () =>
        Result.liftPredicate(
          (candidate: V): candidate is V & T => options.isValid(candidate),
          () =>
            new EvidenceCacheError({
              cause: new EvidenceStorageCorruptionError({ detail: 'Evidence value does not match its schema' }),
            }),
        )(value),
      catch: (cause) => new EvidenceCacheError({ cause }),
    }),
    Effect.fromResult,
  );
}

function splitUtf8(value: string): string[] {
  if (String.isEmpty(value)) return [''];

  return Array.unfold(0, (start) => {
    if (Number.isGreaterThanOrEqualTo(start, String.length(value))) return Option.none();
    let end = Number.min(Number.sum(start, CHUNK_UTF16_UNITS), String.length(value));

    if (
      Number.isLessThan(end, String.length(value)) &&
      Number.isGreaterThan(end, start) &&
      Option.exists(String.charCodeAt(value, Number.subtract(end, 1)), isHighSurrogate) &&
      Option.exists(String.charCodeAt(value, end), isLowSurrogate)
    ) {
      end = Number.subtract(end, 1);
    }

    // Effect slice is curried-only; a native slice avoids constructing an operator for every storage chunk.
    return Option.some([value.slice(start, end), end] as const);
  });
}
