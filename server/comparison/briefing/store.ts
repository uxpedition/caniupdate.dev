import type { D1Database } from '@cloudflare/workers-types';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Cause, Data, Effect, Exit, Predicate, Schema, flow } from 'effect';

import {
  AvailablePackageBriefingSchema,
  type AvailablePackageBriefing,
} from '../../../shared/comparison/briefing/briefing.defs';
import { packageBriefings } from '../../../shared/db/briefingSchema';
import type {} from '../../../shared/db/d1.types';

// Schema.decodeUnknownSync wraps parser defects this way (Effect Schema's runSchemaErrorSync).
// Preserve that cause boundary while decoding in the typed Effect workflow.
const preserveSyncSchemaFailure = Effect.catchCause((cause: Cause.Cause<Schema.SchemaError>) =>
  Cause.hasDies(cause)
    ? Effect.fail(new Error('Sync adapter can only throw schema errors', { cause }))
    : Effect.failCause(cause),
);

const decodeBriefing = flow(Schema.decodeUnknownEffect(AvailablePackageBriefingSchema), preserveSyncSchemaFailure);

const responseSelection = { responseJson: packageBriefings.responseJson };

export const BriefingStoreError = Data.TaggedError('BriefingStoreError')<{
  readonly operation: 'read' | 'write';
  readonly cause: unknown;
}>;

export const BriefingStoreCorruptionError = Data.TaggedError('BriefingStoreCorruptionError')<{
  readonly cause: unknown;
}>;

export const BriefingStoreValidationError = Data.TaggedError('BriefingStoreValidationError')<{
  readonly cause: unknown;
}>;

export type BriefingStoreFailure =
  | InstanceType<typeof BriefingStoreError>
  | InstanceType<typeof BriefingStoreCorruptionError>
  | InstanceType<typeof BriefingStoreValidationError>;

export const isBriefingStoreFailure: (cause: unknown) => cause is BriefingStoreFailure = Predicate.or(
  Predicate.or(
    (cause: unknown): cause is InstanceType<typeof BriefingStoreError> => cause instanceof BriefingStoreError,
    (cause: unknown): cause is InstanceType<typeof BriefingStoreCorruptionError> =>
      cause instanceof BriefingStoreCorruptionError,
  ),
  (cause: unknown): cause is InstanceType<typeof BriefingStoreValidationError> =>
    cause instanceof BriefingStoreValidationError,
);

const isScalarString = Schema.is(Schema.String);

// Like the evidence store bridge, native await preserves thenable assimilation and ignores an own
// throwing .then on a same-realm Promise. Effect.tryPromise calls .then directly instead.
function awaitStorePromise<T>(evaluate: () => PromiseLike<T>): Effect.Effect<T, Cause.UnknownError> {
  return Effect.callback((resume) => {
    void (async () => {
      try {
        resume(Effect.succeed(await evaluate()));
      } catch (cause) {
        resume(Effect.fail(new Cause.UnknownError(cause)));
      }
    })();
  });
}

// Resolve at completion, without runPromise's extra continuation or an async return's assimilation.
function runStorePromise<T>(effect: Effect.Effect<T, BriefingStoreFailure>): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  Effect.runCallback(effect, {
    onExit: (exit) => Exit.match(exit, { onSuccess: resolve, onFailure: (cause) => reject(Cause.squash(cause)) }),
  });

  return promise;
}

// Remove only this adapter's typed carrier; original defects and schema-adapter causes remain untouched.
const unwrapNativeCause = Cause.map<Cause.UnknownError | Schema.SchemaError | Error, unknown>((failure) =>
  Cause.isUnknownError(failure) ? failure.cause : failure,
);

const classifyCorruption = Effect.catchCause((cause: Cause.Cause<Cause.UnknownError | Schema.SchemaError | Error>) =>
  Effect.fail(new BriefingStoreCorruptionError({ cause: Cause.squash(unwrapNativeCause(cause)) })),
);

const classifyValidation = Effect.catchCause((cause) =>
  Effect.fail(new BriefingStoreValidationError({ cause: Cause.squash(cause) })),
);

const classifyRead = Effect.catchCause((cause: Cause.Cause<Cause.UnknownError>) =>
  Effect.fail(new BriefingStoreError({ operation: 'read', cause: Cause.squash(unwrapNativeCause(cause)) })),
);

const classifyWrite = Effect.catchCause((cause: Cause.Cause<Cause.UnknownError>) =>
  Effect.fail(new BriefingStoreError({ operation: 'write', cause: Cause.squash(unwrapNativeCause(cause)) })),
);

// D1 rows are untyped at runtime. Keep the original text error before native JSON parsing and schema decoding.
const decodeRow = Effect.fnUntraced(function* (responseJson: string | undefined) {
  if (!isScalarString(responseJson)) {
    return yield* Effect.fail(new TypeError('Stored briefing is not JSON text'));
  }

  const value = yield* Effect.try({
    try: () => {
      const parsed: unknown = JSON.parse(responseJson);

      return parsed;
    },
    catch: (cause) => new Cause.UnknownError(cause),
  });

  return yield* decodeBriefing(value);
}, classifyCorruption);

export function readStoredBriefing(
  database: D1Database,
  evidenceHash: string,
): Promise<AvailablePackageBriefing | undefined> {
  return runStorePromise(
    Effect.gen(function* () {
      const row = yield* Effect.gen(function* () {
        // Drizzle owns D1 query construction and execution; keep its query thenable at the native await boundary.
        const rows = yield* awaitStorePromise(() =>
          drizzle(database)
            .select(responseSelection)
            .from(packageBriefings)
            .where(eq(packageBriefings.evidenceHash, evidenceHash))
            .limit(1),
        );

        return rows[0];
      }).pipe(classifyRead);

      return row === undefined ? undefined : yield* decodeRow(row.responseJson);
    }),
  );
}

/** Keep the first validated success for a snapshot; the insert/select batch returns that winner to every caller. */
export function saveBriefing(
  database: D1Database,
  evidenceHash: string,
  briefing: AvailablePackageBriefing,
): Promise<AvailablePackageBriefing> {
  return runStorePromise(
    Effect.gen(function* () {
      const validated = yield* Effect.suspend(() => decodeBriefing(briefing)).pipe(classifyValidation);

      const responseJson = yield* Effect.gen(function* () {
        // Drizzle's native batch remains one ordered insert/select; JSON serialization belongs to the write phase.
        const [, selected] = yield* awaitStorePromise(() => {
          const db = drizzle(database);

          return db.batch([
            db
              .insert(packageBriefings)
              .values({ evidenceHash, responseJson: JSON.stringify(validated) })
              .onConflictDoNothing({ target: packageBriefings.evidenceHash }),
            db
              .select(responseSelection)
              .from(packageBriefings)
              .where(eq(packageBriefings.evidenceHash, evidenceHash))
              .limit(1),
          ]);
        });

        return selected[0]?.responseJson;
      }).pipe(classifyWrite);

      return yield* decodeRow(responseJson);
    }),
  );
}
