import type * as Cloudflare from '@cloudflare/workers-types';
import { Clock, Effect, Number, Result, type Types } from 'effect';

import { readBriefingConfig } from '../../server/comparison/briefing/generation';
import { isBriefingStoreFailure, saveBriefing } from '../../server/comparison/briefing/store';
import type {
  AvailablePackageBriefing,
  BriefingEvidence,
  BriefingUnavailableReason,
  PackageBriefing,
} from '../../shared/comparison/briefing/briefing.defs';
import type { BriefingJobEvent } from '../../shared/comparison/briefing/briefingJob.defs';
import { runWithTelemetry, type TelemetryWaitUntil } from '../../shared/telemetry/telemetry';
import { telemetryDecimal } from '../../shared/telemetry/telemetryFields';
import { awaitJobPromise, runJobPromise, type JobFailure } from './jobRuntime';
import { JOB_KEY, terminalJobRecord, unavailableEvent } from './jobState';
import type {
  BriefingEnv,
  BriefingJobMessage,
  BriefingQueueDelivery,
  JobRecord,
  StoredLookup,
  TerminalOutcome,
} from './jobState';
import {
  briefingTelemetryOptions,
  flowCorrelation,
  runTracedGeneration,
  type BriefingFlowCorrelation,
  type BriefingFlowEvent,
  type BriefingFlowFields,
  type BriefingOutcome,
  type BriefingSettlement,
  type BriefingTrigger,
  type GenerationTraceResult,
  type GenerationTraceEvent,
  type RunningLease,
} from './jobTrace';

/** The object owns SDK reads, the original lock and synchronous hibernating-socket publication. */
export type BriefingLifecycleOwner = {
  readonly env: () => BriefingEnv;
  readonly read: () => Promise<JobRecord | undefined>;
  readonly lookupStored: (hash: string) => Promise<StoredLookup>;
  readonly locked: <A>(section: () => Promise<A>) => Promise<A>;
  readonly ensureTraceContext: (
    record: JobRecord,
    event: GenerationTraceEvent,
  ) => Promise<GenerationTraceResult<JobRecord>>;
  readonly storage: () => Pick<Cloudflare.DurableObjectStorage, 'put' | 'setAlarm' | 'deleteAlarm'>;
  readonly emit: (event: BriefingFlowEvent, fields: BriefingFlowFields) => void;
  readonly publish: (event: BriefingJobEvent) => void;
  readonly dispatch: () => Promise<void>;
  readonly waitUntil: TelemetryWaitUntil;
};

/** 75-second provider deadline plus 15 seconds for persistence. Never shorten the recovery lease. */
const LEASE_MS = 90_000;

export const runBriefingJob = (
  owner: BriefingLifecycleOwner,
  message: BriefingJobMessage,
): Promise<BriefingQueueDelivery> => runJobPromise(run(owner, message));

const run = Effect.fnUntraced(function* (
  owner: BriefingLifecycleOwner,
  message: BriefingJobMessage,
): Effect.fn.Return<BriefingQueueDelivery, JobFailure> {
  const record = yield* awaitJobPromise(owner.read);
  const flow = flowCorrelation(record);

  if (
    record === undefined ||
    record.hash !== message.hash ||
    record.generationId !== message.generationId ||
    record.state !== 'queued'
  ) {
    const sameGeneration =
      record !== undefined && record.hash === message.hash && record.generationId === message.generationId;

    return {
      delivery: sameGeneration ? 'duplicate' : 'stale',
      flow,
      event: yield* awaitJobPromise(() => reconciledBriefingSnapshot(owner)),
    };
  }

  return {
    delivery: 'current',
    flow,
    event: yield* awaitJobPromise(() => runJobPromise(generate(owner, record, message))),
  };
});

const generate = Effect.fnUntraced(function* (
  owner: BriefingLifecycleOwner,
  record: JobRecord,
  message: BriefingJobMessage,
): Effect.fn.Return<BriefingJobEvent, JobFailure> {
  // A read failure is never a miss and must not reach paid work.
  const stored = yield* awaitJobPromise(() => owner.lookupStored(message.hash));

  if (stored.outcome === 'failed') {
    return yield* awaitJobPromise(() => commitBriefingUnavailable(owner, 'cache-error', 'storage-failure'));
  }

  if (stored.outcome === 'found') {
    return yield* awaitJobPromise(() => commitAvailable(owner, stored.briefing, 'persisted-result'));
  }

  const packet = record.packet;

  if (packet === undefined) {
    return yield* awaitJobPromise(() => commitBriefingUnavailable(owner, 'cache-error', 'storage-failure'));
  }

  const config = readBriefingConfig(owner.env());

  if (config.status !== 'configured') {
    return yield* awaitJobPromise(() => commitBriefingUnavailable(owner, config.status, config.status));
  }

  return yield* generateConfigured(owner, packet, config, message);
});

const generateConfigured = Effect.fnUntraced(function* (
  owner: BriefingLifecycleOwner,
  packet: BriefingEvidence,
  config: Extract<ReturnType<typeof readBriefingConfig>, { status: 'configured' }>,
  message: BriefingJobMessage,
): Effect.fn.Return<BriefingJobEvent, JobFailure> {
  // Read the clock before entering the claim lock, not after acquiring it.
  const generationId = message.generationId;
  const expiresAt = Number.sum(yield* Clock.currentTimeMillis, LEASE_MS);
  const lease = yield* awaitJobPromise(() => claimRunning(owner, generationId, expiresAt));

  if (lease === undefined) return yield* awaitJobPromise(() => reconciledBriefingSnapshot(owner));

  const generated = yield* awaitJobPromise(() =>
    runWithTelemetry(
      runTracedGeneration(packet, config.value, lease.generationContext),
      briefingTelemetryOptions(owner.env().OTEL_EXPORTER_OTLP_ENDPOINT, owner.env().OTEL_EXPORTER_OTLP_HEADERS),
      owner.waitUntil,
    ),
  );

  return yield* awaitJobPromise(() => runJobPromise(commitIfCurrent(owner, lease.fence, generated)));
});

// These return-await stages belong to the original native lock's acquisition/release protocol.
export const reconciledBriefingSnapshot = async (owner: BriefingLifecycleOwner): Promise<BriefingJobEvent> =>
  await owner.locked(async () => await currentBriefingEvent(owner));

export const currentBriefingEvent = (owner: BriefingLifecycleOwner): Promise<BriefingJobEvent> =>
  runJobPromise(currentEvent(owner));

const currentEvent = Effect.fnUntraced(function* (
  owner: BriefingLifecycleOwner,
): Effect.fn.Return<BriefingJobEvent, JobFailure> {
  const record = yield* awaitJobPromise(owner.read);

  if (record === undefined) return yield* Effect.die(new Error('No briefing job for this evidence hash'));

  if (record.state === 'queued' || record.state === 'running')
    return { status: record.state, revision: record.revision };

  if (record.state === 'unavailable') return unavailableEvent(record);
  const stored = yield* awaitJobPromise(() => owner.lookupStored(record.hash));

  if (stored.outcome === 'failed') return yield* Effect.die(new Error('Briefing store is unavailable'));

  if (stored.outcome === 'missing') {
    // First-writer-wins still applies: the terminal event errors if D1 disappeared.
    return yield* awaitJobPromise(() =>
      runJobPromise(commitTerminalLocked(owner, { state: 'unavailable', reason: 'cache-error' }, 'storage-failure')),
    );
  }

  return { status: 'available', revision: record.revision, briefing: stored.briefing };
});

export const alarmBriefingJob = (owner: BriefingLifecycleOwner): Promise<void> => runJobPromise(alarm(owner));

const alarm = Effect.fnUntraced(function* (owner: BriefingLifecycleOwner): Effect.fn.Return<void, JobFailure> {
  const record = yield* awaitJobPromise(owner.read);

  if (record === undefined || record.state === 'available' || record.state === 'unavailable') return;

  if (record.state === 'queued') {
    yield* awaitJobPromise(owner.dispatch);

    return;
  }

  yield* awaitJobPromise(() => runJobPromise(settleExpiredLease(owner, record)));
});

const recovery = Effect.fnUntraced(function* (
  owner: BriefingLifecycleOwner,
  record: JobRecord | undefined,
  trigger: BriefingTrigger,
  outcome: BriefingOutcome,
) {
  const fields: Types.Mutable<BriefingFlowFields> = {
    ...flowCorrelation(record),
    operation: 'reconcile',
    trigger,
    outcome,
  };

  if (record !== undefined) fields.revision = telemetryDecimal(record.revision);
  yield* Effect.sync(() => owner.emit('briefing.job.recovery', fields));
});

const settleExpiredLease = Effect.fnUntraced(function* (
  owner: BriefingLifecycleOwner,
  record: JobRecord,
): Effect.fn.Return<void, JobFailure> {
  const expiresAt = record.leaseUntil ?? 0;
  const now = yield* Clock.currentTimeMillis;

  // Number.Order places NaN below finite values; a native clock NaN never means the lease is still live.
  if (!Number.Number.isNaN(now) && Number.isLessThan(now, expiresAt)) {
    yield* awaitJobPromise(() => owner.storage().setAlarm(expiresAt));
    yield* recovery(owner, record, 'alarm', 'running');

    return;
  }

  const stored = yield* awaitJobPromise(() => owner.lookupStored(record.hash));

  switch (stored.outcome) {
    case 'found':
      yield* awaitJobPromise(() => commitAvailable(owner, stored.briefing, 'persisted-result'));
      yield* recovery(owner, record, 'alarm', 'hit');

      return;
    case 'missing':
      yield* awaitJobPromise(() => commitBriefingUnavailable(owner, 'timeout', 'lease-expired'));
      yield* recovery(owner, record, 'alarm', 'miss');

      return;
    case 'failed':
      yield* awaitJobPromise(() => commitBriefingUnavailable(owner, 'cache-error', 'storage-failure'));
      yield* recovery(owner, record, 'alarm', 'failure');

      return;
  }
});

const commitAvailable = async (
  owner: BriefingLifecycleOwner,
  briefing: AvailablePackageBriefing,
  settlement: BriefingSettlement,
): Promise<BriefingJobEvent> => await commitTerminal(owner, { state: 'available', briefing }, settlement);

export const commitBriefingUnavailable = async (
  owner: BriefingLifecycleOwner,
  reason: BriefingUnavailableReason,
  settlement: BriefingSettlement,
): Promise<BriefingJobEvent> => await commitTerminal(owner, { state: 'unavailable', reason }, settlement);

const claimRunning = async (
  owner: BriefingLifecycleOwner,
  generationId: number,
  expiresAt: number,
): Promise<RunningLease | undefined> =>
  await owner.locked(() => runJobPromise(claimLocked(owner, generationId, expiresAt)));

const claimLocked = Effect.fnUntraced(function* (
  owner: BriefingLifecycleOwner,
  generationId: number,
  expiresAt: number,
): Effect.fn.Return<RunningLease | undefined, JobFailure> {
  const record = yield* awaitJobPromise(owner.read);

  if (record === undefined || record.state !== 'queued' || record.generationId !== generationId) {
    yield* recovery(owner, record, 'queue', 'ignored');

    return undefined;
  }

  const traced = yield* awaitJobPromise(() =>
    owner.ensureTraceContext(record, 'briefing.generation.trace_context.attached'),
  );

  const fence = Number.increment(traced.record.fence ?? 0);
  yield* awaitJobPromise(() =>
    owner.storage().put(JOB_KEY, {
      ...traced.record,
      state: 'running',
      fence,
      leaseUntil: expiresAt,
      revision: Number.increment(traced.record.revision),
    }),
  );
  yield* awaitJobPromise(() => owner.storage().setAlarm(expiresAt));

  return traced.generationContext === undefined ? { fence } : { fence, generationContext: traced.generationContext };
});

const commitIfCurrent = Effect.fnUntraced(function* (
  owner: BriefingLifecycleOwner,
  lease: number,
  result: PackageBriefing,
): Effect.fn.Return<BriefingJobEvent, JobFailure> {
  const record = yield* awaitJobPromise(owner.read);

  if (record === undefined || record.state !== 'running' || record.fence !== lease) {
    yield* recovery(owner, record, 'execution', 'ignored');

    return yield* awaitJobPromise(() => reconciledBriefingSnapshot(owner));
  }

  if (result.status === 'unavailable') {
    const providerFailed = result.reason === 'provider-error' || result.reason === 'invalid-response';

    return yield* awaitJobPromise(() =>
      commitBriefingUnavailable(owner, result.reason, providerFailed ? 'provider-failure' : 'generation'),
    );
  }

  // Catch only save/read-back failures, not terminal commit/diagnostic failures.
  const stored = yield* awaitJobPromise(() => saveBriefing(owner.env().BRIEFINGS_DB, record.hash, result)).pipe(
    Effect.result,
  );

  if (Result.isFailure(stored)) {
    if (!isBriefingStoreFailure(stored.failure.cause)) return yield* Effect.fail(stored.failure);

    return yield* awaitJobPromise(() => commitBriefingUnavailable(owner, 'cache-error', 'storage-failure'));
  }

  return yield* awaitJobPromise(() => commitAvailable(owner, stored.success, 'generation'));
});

const commitTerminal = async (
  owner: BriefingLifecycleOwner,
  outcome: TerminalOutcome,
  settlement: BriefingSettlement,
): Promise<BriefingJobEvent> =>
  await owner.locked(async () => await runJobPromise(commitTerminalLocked(owner, outcome, settlement)));

const commitTerminalLocked = Effect.fnUntraced(function* (
  owner: BriefingLifecycleOwner,
  outcome: TerminalOutcome,
  settlement: BriefingSettlement,
): Effect.fn.Return<BriefingJobEvent, JobFailure> {
  const record = yield* awaitJobPromise(owner.read);

  if (record === undefined) return yield* Effect.die(new Error(`No briefing job to settle as ${outcome.state}`));

  if (record.state === 'available' || record.state === 'unavailable') {
    return yield* awaitJobPromise(() => runJobPromise(terminalEvent(owner, record)));
  }

  const flow = flowCorrelation(record);
  const settled = terminalJobRecord(record, outcome);
  yield* awaitJobPromise(() => runJobPromise(putSettled(owner, flow, record, settled)));

  const fields: Types.Mutable<BriefingFlowFields> = {
    ...flow,
    operation: 'generation',
    outcome: outcome.state,
    settlement,
    revision: telemetryDecimal(settled.revision),
  };

  if (outcome.state === 'unavailable') fields.reason = outcome.reason;
  owner.emit('briefing.job.settled', fields);
  yield* awaitJobPromise(() => owner.storage().deleteAlarm());

  const event: BriefingJobEvent =
    outcome.state === 'available'
      ? { status: 'available', revision: settled.revision, briefing: outcome.briefing }
      : unavailableEvent(settled);

  owner.publish(event);

  return event;
});

const putSettled = Effect.fnUntraced(function* (
  owner: BriefingLifecycleOwner,
  flow: BriefingFlowCorrelation,
  pending: JobRecord,
  settled: JobRecord,
): Effect.fn.Return<void, JobFailure> {
  const result = yield* awaitJobPromise(() => owner.storage().put(JOB_KEY, settled)).pipe(Effect.result);

  if (Result.isFailure(result)) {
    owner.emit('briefing.job.recovery', {
      ...flow,
      operation: 'write',
      outcome: 'failure',
      reason: 'storage-write',
      settlement: 'storage-failure',
      revision: telemetryDecimal(pending.revision),
    });

    return yield* Effect.fail(result.failure);
  }
});

const terminalEvent = Effect.fnUntraced(function* (
  owner: BriefingLifecycleOwner,
  record: JobRecord,
): Effect.fn.Return<BriefingJobEvent, JobFailure> {
  if (record.state === 'unavailable') return unavailableEvent(record);
  const stored = yield* awaitJobPromise(() => owner.lookupStored(record.hash));

  if (stored.outcome !== 'found') return yield* Effect.die(new Error('The stored briefing for this job disappeared'));

  return { status: 'available', revision: record.revision, briefing: stored.briefing };
});
