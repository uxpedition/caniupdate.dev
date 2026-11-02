import type * as Cloudflare from '@cloudflare/workers-types';
import { flow, Match, Number, Option, Result, Schema, String, Struct } from 'effect';

import type {
  AvailablePackageBriefing,
  BriefingEvidence,
  BriefingUnavailableReason,
} from '../../shared/comparison/briefing/briefing.defs';
import type { BriefingJobEvent, BriefingSubmission } from '../../shared/comparison/briefing/briefingJob.defs';
import {
  BriefingJobMessageSchema,
  BriefingJobRecordSchema,
} from '../../shared/comparison/briefing/briefingJobState.defs';
import type { BriefingJob } from './job';
import type { BriefingFlowCorrelation } from './jobTrace';

/** The single storage key under which a job object keeps its record. */
export const JOB_KEY = 'job';

/** The Queue message is a pointer, never evidence; the object owns the immutable packet. */
export type BriefingJobMessage = typeof BriefingJobMessageSchema.Type;

/** Pending packet/context are discarded at settlement; generation and fencing remain correctness state. */
export type JobRecord = typeof BriefingJobRecordSchema.Type;

export type WritableJobRecord = { -readonly [K in keyof JobRecord]: JobRecord[K] };

export type BriefingEnv = {
  readonly BRIEFING_JOBS: Cloudflare.DurableObjectNamespace<BriefingJob>;
  readonly BRIEFING_QUEUE: Cloudflare.Queue<BriefingJobMessage>;
  readonly BRIEFINGS_DB: Cloudflare.D1Database;
  readonly BRIEFING_GENERATION_LIMITER: Cloudflare.RateLimit;
  readonly BRIEFING_PUBLIC_URL: string;
  readonly BRIEFING_ALLOWED_ORIGIN: string;
  readonly OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  readonly OTEL_EXPORTER_OTLP_HEADERS?: string;
  readonly AI_BRIEFING_ENDPOINT?: string;
  readonly AI_BRIEFING_API_KEY?: string;
  readonly AI_BRIEFING_MODEL?: string;
};

/** RPC transports only name/message: every message here is a fixed domain reason, never provider prose. */
export class BriefingSubmissionError extends Error {
  readonly _tag = 'BriefingSubmissionError';
  readonly reason: BriefingUnavailableReason | 'generation-rate-limited';

  constructor(reason: BriefingUnavailableReason | 'generation-rate-limited') {
    super(reason);
    this.name = 'BriefingSubmissionError';
    this.reason = reason;
  }
}

/** Corruption is a storage failure, never a miss. Schema errors can contain private packet text: discard them. */
export const decodeJobRecord = flow(
  Schema.decodeUnknownResult(Schema.UndefinedOr(BriefingJobRecordSchema)),
  Result.getOrThrowWith(() => new BriefingSubmissionError('cache-error')),
);

export type TerminalOutcome =
  | { readonly state: 'available'; readonly briefing: AvailablePackageBriefing }
  | { readonly state: 'unavailable'; readonly reason: BriefingUnavailableReason };

const setTerminalReason = Match.fn((outcome: TerminalOutcome, _settled: WritableJobRecord) => outcome).pipe(
  Match.when({ state: 'unavailable' }, ({ reason }, _outcome, settled) => {
    settled.reason = reason;
  }),
  Match.orElse(() => undefined),
);

const pendingStatus = Match.type<JobRecord['state']>().pipe(
  Match.when('running', () => 'running' as const),
  Match.orElse(() => 'queued' as const),
);

const stripTrailingSlashes = String.replace(/\/+$/, '');

const TERMINAL_RECORD_FIELDS = ['hash', 'generationId', 'revision', 'state', 'dispatchAttempts'] as const;

const SUBMISSION_IDENTITY_FIELDS = ['packageName', 'from', 'to'] as const;

const reasonOrCacheError = Option.getOrElse(() => 'cache-error' as const);

/** A terminal record preserves correctness state and deliberately discards the pending packet, trace, and lease. */
export const terminalJobRecord = (record: JobRecord, outcome: TerminalOutcome): JobRecord => {
  const settled: WritableJobRecord = Struct.pick(record, TERMINAL_RECORD_FIELDS);

  settled.revision = Number.increment(record.revision);
  settled.state = outcome.state;

  Option.fromUndefinedOr(record.fence).pipe(
    Option.match({
      onNone: () => undefined,
      onSome: (fence) => {
        settled.fence = fence;
      },
    }),
  );
  setTerminalReason(outcome, settled);

  return settled;
};

/** A miss may generate; failure never means an empty successful lookup. */
export type StoredLookup =
  | { readonly outcome: 'found'; readonly briefing: AvailablePackageBriefing }
  | { readonly outcome: 'missing' }
  | { readonly outcome: 'failed' };

/** Delivery classification travels only over private RPC; no Queue bodies enter diagnostics. */
export type BriefingQueueDelivery = {
  readonly delivery: 'current' | 'duplicate' | 'stale';
  readonly flow: BriefingFlowCorrelation;
  readonly event: BriefingJobEvent;
};

/** The socket and RPC frame of a settled job: its revision and, when unavailable, its fixed reason. */
export const unavailableEvent = (record: JobRecord): BriefingJobEvent => ({
  status: 'unavailable',
  revision: record.revision,
  reason: Option.fromNullishOr(record.reason).pipe(reasonOrCacheError),
});

/** The envelope for a submission still queued or running, addressed by the events URL of the public Worker. */
export const pendingSubmission = (
  record: JobRecord,
  evidence: BriefingEvidence,
  publicUrl: string,
): BriefingSubmission => ({
  status: pendingStatus(record.state),
  packageName: evidence.packageName,
  from: evidence.from,
  to: evidence.to,
  hash: record.hash,
  eventsUrl: `${stripTrailingSlashes(publicUrl)}/api/briefings/${record.hash}/events`,
  revision: record.revision,
});

/** The envelope for a submission answered from D1: the stored briefing is the whole result. */
export const availableSubmission = (
  evidence: BriefingEvidence,
  briefing: AvailablePackageBriefing,
): BriefingSubmission =>
  Object.assign(Struct.pick(evidence, SUBMISSION_IDENTITY_FIELDS), {
    status: 'available' as const,
    briefing,
  });

const decodeJobMessage = Schema.decodeUnknownOption(BriefingJobMessageSchema, { errors: 'all' });

/** The decoded pointer, or undefined. The Queue body is decoded once and only the decoded value is used after this. */
export function decodeQueueJob<Body>(body: Body): BriefingJobMessage | undefined {
  return Option.getOrUndefined(decodeJobMessage(body));
}
