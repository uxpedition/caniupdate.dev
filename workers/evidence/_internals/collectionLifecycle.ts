import { Cause, Context, Effect, Exit, Tracer } from 'effect';

import { evidenceFailureReason, type PackageEvidenceFailure } from '../../../server/comparison/evidence/errors';
import type { ArchiveAdmission } from '../../../server/comparison/evidence/services';
import type { BriefingEvidence } from '../../../shared/comparison/briefing/briefing.defs';
import type { PackageMeasurementsResponse } from '../../../shared/comparison/comparison.defs';
import { comparisonTelemetryAttributes } from '../../../shared/telemetry/telemetryComparison';
import type { TraceContext } from '../../../shared/telemetry/traceContext.defs';

export type Collection = PackageMeasurementsResponse | BriefingEvidence;

export type InFlightValue = { readonly pending: Promise<Collection>; readonly context: TraceContext | undefined };

// Diagnostics never replace a collection result or rejection.
export const bestEffort = Effect.catchCause(() => Effect.void);

const unwrapCollectionFailure = Effect.mapError((failure: Cause.UnknownError) => failure.cause);

// Native await ignores an own then accessor on a same-realm Promise and resumes with its value by reference.
export function awaitCollectionPromise(
  evaluate: () => Promise<Collection>,
): Effect.Effect<Collection, Cause.UnknownError> {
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

// Resolve once at the join/lead boundary, before the entrypoint's separate native async #coalesce return.
// Only typed adapter failures are unwrapped; native defects and subsequent Promise assimilation stay unchanged.
export function runCollectionPromise(effect: Effect.Effect<Collection, Cause.UnknownError>): Promise<Collection> {
  const { promise, resolve, reject } = Promise.withResolvers<Collection>();
  Effect.runCallback(unwrapCollectionFailure(effect), {
    onExit: (exit) => Exit.match(exit, { onSuccess: resolve, onFailure: (cause) => reject(Cause.squash(cause)) }),
  });

  return promise;
}

/** The root descriptor lives only in its pending entry; joiners can read it once the root span exists. */
export function startSharedCollection(
  load: Effect.Effect<Collection, PackageEvidenceFailure>,
  context: Context.Context<never>,
  admission: ArchiveAdmission,
): InFlightValue {
  let sharedContext: TraceContext | undefined;

  const collection = load.pipe(
    Effect.tap((result) =>
      bestEffort(
        Effect.gen(function* () {
          const identity = comparisonTelemetryAttributes(result);
          yield* Effect.annotateCurrentSpan(identity);
          yield* Effect.logInfo('evidence.collection.completed').pipe(
            Effect.annotateLogs({ ...identity, operation: 'collection', outcome: 'success' }),
          );
        }),
      ),
    ),
    Effect.tapError((cause) =>
      bestEffort(
        Effect.logInfo('evidence.collection.completed').pipe(
          Effect.annotateLogs({ operation: 'collection', outcome: 'failure', reason: evidenceFailureReason(cause) }),
        ),
      ),
    ),
  );

  const pending = Effect.runPromiseWith(context)(
    Effect.gen(function* () {
      const root = yield* Effect.currentSpan;
      sharedContext = { traceId: root.traceId, spanId: root.spanId };

      return yield* admission.withPermit(collection);
    }).pipe(Effect.withSpan('evidence.collection', { root: true })),
  );

  return {
    pending,
    get context() {
      return sharedContext;
    },
  };
}

/** Link every requesting operation to the independent shared root, including failed work. */
export function linkSharedCollection(
  context: Context.Context<never>,
  annotations: Record<string, string>,
  flight: InFlightValue,
  outcome?: 'joined',
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const shared = flight.context;

    if (shared === undefined) return;

    annotations.linkedTraceId = shared.traceId;
    annotations.linkedSpanId = shared.spanId;
    const requestSpan = yield* Effect.currentSpan;
    requestSpan.addLinks([
      {
        span: Tracer.externalSpan({ ...shared, sampled: true }),
        attributes: { relationship: 'shared-collection' },
      },
    ]);

    if (outcome !== undefined)
      yield* Effect.logInfo('evidence.cache.decision').pipe(
        Effect.annotateLogs({
          operation: 'collection',
          outcome,
          relationship: 'shared-collection',
          linkedTraceId: shared.traceId,
          linkedSpanId: shared.spanId,
        }),
      );
  }).pipe(Effect.provideContext(context), bestEffort);
}
