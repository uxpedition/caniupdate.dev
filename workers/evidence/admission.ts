import { Effect, Option, Result, Schema, Semaphore } from 'effect';

import { ArchiveCapacityError, ResponseCapacityError } from '../../server/comparison/evidence/errors';
import type { ArchiveAdmission } from '../../server/comparison/evidence/services';

export { ArchiveCapacityError, ResponseCapacityError };

export const MAX_ACTIVE_ARCHIVE_INSPECTIONS = 2;

export const MAX_ACTIVE_EVIDENCE_RESPONSES = 2;

type ArchiveCapacityFailure = InstanceType<typeof ArchiveCapacityError>;

type ResponseCapacityFailure = InstanceType<typeof ResponseCapacityError>;

type AdmissionOperation = 'archive' | 'collection' | 'request';

const isAdmissionLimit = Schema.is(Schema.Int.check(Schema.isGreaterThan(0)));

/** Runs work through one isolate-scoped, reject-fast semaphore. */
class BoundedAdmission<Failure> {
  readonly #take: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<Option.Option<A>, E, R>;
  readonly #refusal: Effect.Effect<never, Failure>;

  readonly #complete = <A>(value: Option.Option<A>): Effect.Effect<A, Failure> =>
    Option.isSome(value) ? Effect.succeed(value.value) : this.#refusal;

  constructor(
    limit: number,
    private readonly capacityError: () => Failure,
    label: string,
    private readonly operation: AdmissionOperation,
  ) {
    Result.liftPredicate(
      isAdmissionLimit,
      () => new RangeError(`${label} admission limit must be positive`),
    )(limit).pipe(Result.getOrThrow);
    this.#take = Semaphore.makeUnsafe(limit).withPermitsIfAvailable(1);
    // Reuse owner-scoped operators, but construct a fresh capacity error only when work is refused.
    this.#refusal = Effect.suspend(() =>
      Effect.logInfo('evidence.admission.refused').pipe(
        Effect.annotateLogs({ operation: this.operation, outcome: 'failure', reason: 'capacity' }),
        Effect.andThen(Effect.fail(this.capacityError())),
      ),
    );
  }

  withPermit<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | Failure, R> {
    return Effect.flatMap(this.#take(effect), this.#complete);
  }
}

/** Bounds archive inspections without waiting or sharing another object's I/O promise. */
export class BoundedArchiveAdmission extends BoundedAdmission<ArchiveCapacityFailure> implements ArchiveAdmission {
  constructor(limit = MAX_ACTIVE_ARCHIVE_INSPECTIONS) {
    super(limit, () => new ArchiveCapacityError({ capacity: limit }), 'Archive', 'archive');
  }
}

/** Bounds evidence collections or incoming requests without queueing; `operation` names what was refused. */
export class BoundedResponseAdmission extends BoundedAdmission<ResponseCapacityFailure> {
  constructor(limit = MAX_ACTIVE_EVIDENCE_RESPONSES, operation: 'collection' | 'request' = 'collection') {
    super(limit, () => new ResponseCapacityError({ capacity: limit }), 'Response', operation);
  }
}
