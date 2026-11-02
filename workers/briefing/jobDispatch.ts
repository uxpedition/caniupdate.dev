import type * as Cloudflare from '@cloudflare/workers-types';
import { Clock, Effect, Number, type Cause } from 'effect';

import type { BriefingJobEvent } from '../../shared/comparison/briefing/briefingJob.defs';
import { telemetryDecimal } from '../../shared/telemetry/telemetryFields';
import { awaitJobPromise, runJobPromise } from './jobRuntime';
import { JOB_KEY, type BriefingJobMessage, type JobRecord } from './jobState';
import { flowCorrelation } from './jobTrace';
import type { BriefingFlowCorrelation, BriefingFlowFields, BriefingTrigger } from './jobTrace';

export const DISPATCH_RECOVERY_MS = 30_000;

const MAX_DISPATCH_ATTEMPTS = 3;

// Number.Order puts NaN below finite numbers, so these upper-bound checks retain
// native > / >= behavior for NaN, infinities and fractional attempt counts.
const exceedsDispatchAttempts = Number.isGreaterThan(MAX_DISPATCH_ATTEMPTS);

const reachesDispatchAttempts = Number.isGreaterThanOrEqualTo(MAX_DISPATCH_ATTEMPTS);

/** The job keeps the lock and terminal writer; dispatch owns only durable attempt bookkeeping and Queue sending. */
export type BriefingDispatchOwner = {
  readonly storage: Pick<Cloudflare.DurableObjectStorage, 'put' | 'setAlarm'>;
  readonly queue: Cloudflare.Queue<BriefingJobMessage>;
  readonly read: () => Promise<JobRecord | undefined>;
  readonly locked: <A>(section: () => Promise<A>) => Promise<A>;
  readonly settle: () => Promise<BriefingJobEvent>;
  readonly emit: (fields: BriefingFlowFields) => void;
};

type SendPlan = {
  readonly action: 'send';
  readonly hash: string;
  readonly generationId: number;
  readonly attempts: number;
  readonly flow: BriefingFlowCorrelation;
};

type DispatchPlan = { readonly action: 'skip' } | { readonly action: 'exhausted' } | SendPlan;

/** Persist attempts and arm recovery under the existing job lock, then send outside it. */
export const dispatchBriefingJob = (owner: BriefingDispatchOwner, trigger: BriefingTrigger): Promise<void> =>
  runJobPromise(dispatch(owner, trigger));

const dispatch = Effect.fnUntraced(function* (owner: BriefingDispatchOwner, trigger: BriefingTrigger) {
  // The native lock callback receives the entire program's Promise, never an unstarted Effect.
  const plan = yield* awaitJobPromise(() => owner.locked(() => runJobPromise(planDispatch(owner, trigger))));

  if (plan.action === 'skip') return;

  if (plan.action === 'exhausted') {
    yield* awaitJobPromise(() => owner.settle());

    return;
  }

  yield* awaitJobPromise(() => runJobPromise(sendDispatch(owner, plan, trigger)));
});

/** Decide under the lock whether this trigger sends, recording the attempt and arming recovery before any send. */
const planDispatch = Effect.fnUntraced(function* (
  owner: BriefingDispatchOwner,
  trigger: BriefingTrigger,
): Effect.fn.Return<DispatchPlan, Cause.UnknownError> {
  const record = yield* awaitJobPromise(() => owner.read());
  const flow = flowCorrelation(record);

  if (record === undefined || record.state !== 'queued') {
    owner.emit({ ...flow, operation: 'dispatch', trigger, outcome: 'ignored' });

    return { action: 'skip' };
  }

  const attempts = Number.increment(record.dispatchAttempts);

  if (exceedsDispatchAttempts(attempts)) {
    owner.emit({
      ...flow,
      operation: 'dispatch',
      trigger,
      outcome: 'exhausted',
      attempt: telemetryDecimal(attempts),
      reason: 'dispatch-exhausted',
    });

    return { action: 'exhausted' };
  }

  // Attempt bookkeeping never advances the browser-visible revision.
  yield* awaitJobPromise(() => owner.storage.put(JOB_KEY, { ...record, dispatchAttempts: attempts }));
  const clock = yield* Clock.Clock;
  yield* awaitJobPromise(() =>
    owner.storage.setAlarm(Number.sum(clock.currentTimeMillisUnsafe(), DISPATCH_RECOVERY_MS)),
  );

  return { action: 'send', hash: record.hash, generationId: record.generationId, attempts, flow };
});

/** Outside the lock: a refused send is a retry, and the last refused attempt exhausts the job. */
const sendDispatch = Effect.fnUntraced(function* (
  owner: BriefingDispatchOwner,
  plan: SendPlan,
  trigger: BriefingTrigger,
) {
  yield* Effect.gen(function* () {
    yield* awaitJobPromise(() => owner.queue.send({ hash: plan.hash, generationId: plan.generationId }));
    owner.emit({
      ...plan.flow,
      operation: 'dispatch',
      trigger,
      outcome: 'sent',
      attempt: telemetryDecimal(plan.attempts),
    });
  }).pipe(
    Effect.catchCause(() =>
      Effect.gen(function* () {
        const last = reachesDispatchAttempts(plan.attempts);
        owner.emit({
          ...plan.flow,
          operation: 'dispatch',
          trigger,
          outcome: last ? 'exhausted' : 'retry',
          attempt: telemetryDecimal(plan.attempts),
          reason: 'transport',
        });

        if (last) yield* awaitJobPromise(() => owner.settle());
      }),
    ),
  );
});
