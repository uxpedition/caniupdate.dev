import { Effect, Number, Schema } from 'effect';

import { briefingEvidenceHash, readBriefingConfig } from '../../server/comparison/briefing/generation';
import { BriefingEvidenceSchema } from '../../shared/comparison/briefing/briefing.defs';
import type { AvailablePackageBriefing, BriefingEvidence } from '../../shared/comparison/briefing/briefing.defs';
import type { BriefingServiceResult } from '../../shared/comparison/briefing/briefingService.defs';
import type { RateLimitCaller } from '../../shared/request/rateLimit.defs';
import type { TraceContext } from '../../shared/telemetry/traceContext.defs';
import { checkGenerationAllowance, decodeSubmissionCaller } from './jobAdmission';
import { awaitJobPromise, runJobPromise, type JobFailure } from './jobRuntime';
import { availableSubmission, BriefingSubmissionError, pendingSubmission } from './jobState';
import type { BriefingEnv, JobRecord, StoredLookup } from './jobState';
import type { ensureGenerationTraceContext, GenerationTraceEvent } from './jobTrace';

/** The durable owner retains its lock, native storage, trace writes and dispatch. SDK reads stay lazy. */
export type BriefingSubmissionOwner = {
  readonly objectName: () => string | undefined;
  readonly env: () => BriefingEnv;
  readonly read: () => Promise<JobRecord | undefined>;
  readonly locked: <A>(section: () => Promise<A>) => Promise<A>;
  readonly lookupStored: (hash: string) => Promise<StoredLookup>;
  readonly ensureTraceContext: (
    record: JobRecord,
    event: GenerationTraceEvent,
  ) => ReturnType<typeof ensureGenerationTraceContext<JobRecord>>;
  readonly dispatch: () => Promise<void>;
};

type Accepted =
  | { record: JobRecord; created: boolean; generationContext?: TraceContext }
  | { briefing: AvailablePackageBriefing };

const decodeEvidence = Schema.decodeUnknownSync(BriefingEvidenceSchema, { errors: 'all' });

export const submitBriefingJob = (
  owner: BriefingSubmissionOwner,
  packet: BriefingEvidence,
  caller: RateLimitCaller,
): Promise<BriefingServiceResult> => runJobPromise(submit(owner, packet, caller));

const submit = Effect.fnUntraced(function* (
  owner: BriefingSubmissionOwner,
  packet: BriefingEvidence,
  caller: RateLimitCaller,
): Effect.fn.Return<BriefingServiceResult, JobFailure> {
  const { evidence, hash } = yield* verifiedPacket(owner, packet);
  caller = decodeSubmissionCaller(caller);

  // D1 remains authoritative even when provider settings have gone away.
  const stored = yield* awaitJobPromise(() => owner.lookupStored(hash));

  if (stored.outcome === 'failed') return yield* Effect.fail(new BriefingSubmissionError('cache-error'));

  if (stored.outcome === 'found') return { submission: availableSubmission(evidence, stored.briefing) };

  const config = readBriefingConfig(owner.env());

  if (config.status !== 'configured') return yield* Effect.fail(new BriefingSubmissionError(config.status));

  const accepted = yield* awaitJobPromise(() => accept(owner, hash, evidence, caller));

  if ('briefing' in accepted) return { submission: availableSubmission(evidence, accepted.briefing) };

  // A pending join never dispatches another message.
  if (accepted.created) yield* awaitJobPromise(() => owner.dispatch());

  const submission = pendingSubmission(accepted.record, evidence, owner.env().BRIEFING_PUBLIC_URL);

  return accepted.generationContext === undefined
    ? { submission }
    : { submission, generationContext: accepted.generationContext };
});

/** Decode and hash before observing the addressed object or caller; only these refusals are invalid-response. */
const verifiedPacket = Effect.fnUntraced(function* (owner: BriefingSubmissionOwner, packet: BriefingEvidence) {
  const evidence = yield* Effect.try({
    try: () => decodeEvidence(packet),
    catch: () => new BriefingSubmissionError('invalid-response'),
  });

  const hash = briefingEvidenceHash(evidence);

  if (owner.objectName() !== hash) return yield* Effect.fail(new BriefingSubmissionError('invalid-response'));

  return { evidence, hash };
});

// The native lock callback receives the complete program's Promise. Retain its
// async return/await stage so lock release and concurrent submit completion do not move.
const accept = async (
  owner: BriefingSubmissionOwner,
  hash: string,
  evidence: BriefingEvidence,
  caller: RateLimitCaller,
): Promise<Accepted> => await owner.locked(() => runJobPromise(acceptLocked(owner, hash, evidence, caller)));

const acceptLocked = Effect.fnUntraced(function* (
  owner: BriefingSubmissionOwner,
  hash: string,
  evidence: BriefingEvidence,
  caller: RateLimitCaller,
): Effect.fn.Return<Accepted, JobFailure> {
  const current = yield* awaitJobPromise(() => owner.read());

  if (current !== undefined && (current.state === 'queued' || current.state === 'running')) {
    const attached = yield* awaitJobPromise(() =>
      owner.ensureTraceContext(current, 'briefing.generation.trace_context.attached'),
    );

    return { ...attached, created: false };
  }

  // A generation may settle between the outer D1 read and lock acquisition.
  const stored = yield* awaitJobPromise(() => owner.lookupStored(hash));

  if (stored.outcome === 'failed') return yield* Effect.fail(new BriefingSubmissionError('cache-error'));

  if (stored.outcome === 'found') return { briefing: stored.briefing };

  // Charge only new work under the same lock. Refusal leaves prior state untouched.
  yield* awaitJobPromise(() => checkGenerationAllowance(owner.env().BRIEFING_GENERATION_LIMITER, caller));

  const created: JobRecord = {
    hash,
    generationId: Number.increment(current?.generationId ?? 0),
    revision: Number.increment(current?.revision ?? 0),
    state: 'queued',
    dispatchAttempts: 0,
    packet: evidence,
  };

  const accepted = yield* awaitJobPromise(() => owner.ensureTraceContext(created, 'briefing.generation.accepted'));

  return { ...accepted, created: true };
});
