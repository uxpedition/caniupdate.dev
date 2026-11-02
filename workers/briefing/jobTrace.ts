import { Cause, Effect, Option, Predicate, Record as Rec, Result, Schema, Tracer } from 'effect';
import { FetchHttpClient, HttpClient } from 'effect/http';

import { generateBriefing } from '../../server/comparison/briefing/generation';
import type { BriefingEvidence } from '../../shared/comparison/briefing/briefing.defs';
import {
  runWithTelemetry,
  type TelemetryRuntimeOptions,
  type TelemetryWaitUntil,
} from '../../shared/telemetry/telemetry';
import type { TelemetryFailureReasonSchema } from '../../shared/telemetry/telemetry.schema';
import { comparisonTelemetryAttributes } from '../../shared/telemetry/telemetryComparison';
import { decodeTelemetryHeaders } from '../../shared/telemetry/telemetryConfig.defs';
import type {
  TelemetryOperationSchema,
  TelemetryOutcomeSchema,
  TelemetrySettlementSchema,
  TelemetryTriggerSchema,
} from '../../shared/telemetry/telemetryFields';
import { decodeTraceContext } from '../../shared/telemetry/traceContext.defs';
import type { TraceContext } from '../../shared/telemetry/traceContext.defs';

export interface GenerationTraceStorage {
  put<T>(key: string, value: T): Promise<void>;
}

type TraceableRecord = { traceContext?: TraceContext; packet?: BriefingEvidence };

export type GenerationTraceResult<T extends TraceableRecord> = {
  readonly record: Omit<T, 'traceContext'> & { traceContext?: TraceContext };
  readonly generationContext?: TraceContext;
};

export type BriefingFlowEvent =
  | 'briefing.job.settled'
  | 'briefing.job.recovery'
  | 'briefing.dispatch.decision'
  | 'briefing.queue.decision';

export type BriefingSettlement = typeof TelemetrySettlementSchema.Type;

export type BriefingTrigger = typeof TelemetryTriggerSchema.Type;

export type BriefingOutcome = typeof TelemetryOutcomeSchema.Type;

/** Resolved comparison identity plus the generation root, linked rather than parented: flow records run off-span. */
export type BriefingFlowCorrelation = Partial<
  Record<
    'comparison.package.name' | 'comparison.version.from' | 'comparison.version.to' | 'linkedTraceId' | 'linkedSpanId',
    string
  >
>;

/** Every field is a fixed enum or a bounded decimal; anything else is discarded by the shared allowlist. */
export type BriefingFlowFields = BriefingFlowCorrelation & {
  readonly outcome?: BriefingOutcome;
  readonly operation?: typeof TelemetryOperationSchema.Type;
  readonly reason?: typeof TelemetryFailureReasonSchema.Type;
  readonly trigger?: BriefingTrigger;
  readonly settlement?: BriefingSettlement;
  readonly attempt?: string;
  readonly revision?: string;
};

const emptyCorrelation = (): BriefingFlowCorrelation => ({});

const attributesOrEmpty = Option.getOrElse(emptyCorrelation);

const packetAttributes = (record: TraceableRecord): BriefingFlowCorrelation =>
  attributesOrEmpty(
    Option.gen(function* () {
      yield* Option.fromUndefinedOr(record.packet);
      // Preserve the conditional's second live read, including a getter that changes to undefined.
      const packet = yield* Option.fromUndefinedOr(record.packet);

      return comparisonTelemetryAttributes(packet);
    }),
  );

const correlationFromRecord = (record: TraceableRecord): BriefingFlowCorrelation => {
  const identity = packetAttributes(record);

  return Option.fromUndefinedOr(decodeTraceContext(record.traceContext)).pipe(
    Option.match({
      onNone: () => identity,
      onSome: (generation) => ({ ...identity, linkedTraceId: generation.traceId, linkedSpanId: generation.spanId }),
    }),
  );
};

const correlationOrEmpty = Option.match({ onNone: emptyCorrelation, onSome: correlationFromRecord });

/** Identity from the packet and the generation root from the trace context; each is absent when not resolvable. */
export const flowCorrelation = (record: TraceableRecord | undefined): BriefingFlowCorrelation =>
  correlationOrEmpty(Option.fromUndefinedOr(record));

/**
 * Best-effort diagnostic record. It is never awaited, so the job lock and the Queue ack do not wait on the exporter,
 * and a sink or runtime failure is swallowed. `waitUntil` keeps the flush alive past the response when available.
 */
export const emitBriefingFlowEvent = (
  event: BriefingFlowEvent,
  fields: BriefingFlowFields,
  options: TelemetryRuntimeOptions,
  waitUntil?: TelemetryWaitUntil,
): void => {
  // The native runner's own .then and optional lifecycle call are intentional: assimilating its result through
  // Effect would change getter/receiver behavior and waitUntil scheduling. Result isolates synchronous failures.
  Result.try(() => {
    const emission = runWithTelemetry(Effect.logInfo(event).pipe(Effect.annotateLogs(fields)), options, waitUntil).then(
      () => undefined,
      () => undefined,
    );

    waitUntil?.(emission);
  });
};

type WritableTelemetryOptions = { -readonly [K in keyof TelemetryRuntimeOptions]: TelemetryRuntimeOptions[K] };

type GenerationLogAnnotations = { traceId: string; spanId: string; parentSpanId?: string };

export type GenerationTraceEvent = 'briefing.generation.accepted' | 'briefing.generation.trace_context.attached';

export type RunningLease = { readonly fence: number; readonly generationContext?: TraceContext };

const headersOrAbsent = Option.filter<Record<string, string>>(Predicate.not(Rec.isEmptyRecord));

export const briefingTelemetryOptions = (endpoint?: string, headers?: string): TelemetryRuntimeOptions => {
  const decodedHeaders = headersOrAbsent(Option.some(decodeTelemetryHeaders(headers)));
  const options: WritableTelemetryOptions = { serviceName: 'can-i-update-briefing' };

  Option.map(Option.fromUndefinedOr(endpoint), (value) => {
    options.endpoint = value;
  });
  Option.map(decodedHeaders, (value) => {
    options.headers = value;
  });

  return options;
};

const isAcceptance = Schema.is(Schema.Literal('briefing.generation.accepted'));

const persistGenerationRoot = Effect.fnUntraced(function* <T extends TraceableRecord>(
  storage: GenerationTraceStorage,
  key: string,
  record: T,
  event: GenerationTraceEvent,
  identityAttributes: BriefingFlowCorrelation,
) {
  const span = yield* Effect.currentSpan;
  const generationContext = decodeTraceContext({ traceId: span.traceId, spanId: span.spanId });

  if (generationContext === undefined) {
    if (isAcceptance(event)) {
      yield* Effect.tryPromise({
        try: () => storage.put(key, record),
        catch: (cause) => new Cause.UnknownError(cause),
      });
    }

    return { record };
  }

  const tracedRecord = { ...record, traceContext: generationContext };
  yield* Effect.tryPromise({
    try: () => storage.put(key, tracedRecord),
    catch: (cause) => new Cause.UnknownError(cause),
  });
  yield* Effect.logInfo(event).pipe(
    Effect.annotateLogs({ ...generationContext, ...identityAttributes }),
    Effect.ignore,
  );

  return { record: tracedRecord, generationContext };
});

/** Called under the Durable Object lock so submitters and a Queue run adopt one persisted root context. */
export const ensureGenerationTraceContext = async <T extends TraceableRecord>(
  storage: GenerationTraceStorage,
  key: string,
  record: T,
  event: GenerationTraceEvent,
  options: TelemetryRuntimeOptions = briefingTelemetryOptions(),
  waitUntil?: TelemetryWaitUntil,
): Promise<GenerationTraceResult<T>> => {
  const existing = Option.fromUndefinedOr(decodeTraceContext(record.traceContext));

  // Keep the native async boundary: reuse returns without awaiting a runtime or reading packet/snapshot getters.
  if (Option.isSome(existing)) return { record, generationContext: existing.value };

  // A native spread snapshots every enumerable getter before deletion; Struct.omit would skip traceContext's getter.
  const withoutTraceContext = { ...record };
  delete withoutTraceContext.traceContext;
  const identityAttributes = packetAttributes(record);

  const eventProgram = persistGenerationRoot(storage, key, withoutTraceContext, event, identityAttributes).pipe(
    // Unwrap only this persistence adapter's typed failures before the span/runner observes them.
    // Defects, including an original UnknownError, retain their original cause and failure category.
    Effect.mapError((failure) => (Cause.isUnknownError(failure) ? failure.cause : failure)),
    Effect.withSpan(event, { root: true, attributes: identityAttributes }),
  );

  try {
    return await runWithTelemetry(eventProgram, options, waitUntil);
  } catch {
    // Native await preserves Promise assimilation and raw rejection identity for the mandatory fallback write.
    if (isAcceptance(event)) await storage.put(key, withoutTraceContext);

    return { record: withoutTraceContext };
  }
};

const generateInSpan = Effect.fnUntraced(function* (
  packet: BriefingEvidence,
  config: Parameters<typeof generateBriefing>[1],
  generationContext: TraceContext | undefined,
  identityAttributes: BriefingFlowCorrelation,
) {
  const span = yield* Effect.currentSpan;
  const annotations: GenerationLogAnnotations = { traceId: span.traceId, spanId: span.spanId };

  Option.map(Option.fromUndefinedOr(generationContext), (context) => {
    annotations.parentSpanId = context.spanId;
  });

  yield* Effect.logInfo('briefing.generation.started').pipe(
    Effect.annotateLogs({ ...annotations, ...identityAttributes }),
    Effect.ignore,
  );

  return yield* generateBriefing(packet, config).pipe(
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provide(FetchHttpClient.layer),
  );
});

/** Run one provider call as a child of the durable root without keeping a span alive across Queue delivery. */
export const runTracedGeneration = (
  packet: BriefingEvidence,
  config: Parameters<typeof generateBriefing>[1],
  generationContext?: TraceContext,
) => {
  const generationParent = Option.map(Option.fromUndefinedOr(generationContext), (context) =>
    Tracer.externalSpan({ ...context, sampled: true }),
  );

  const identityAttributes = comparisonTelemetryAttributes(packet);

  const spanOptions = Option.match(generationParent, {
    onNone: () => ({ root: true, attributes: identityAttributes }),
    onSome: (parent) => ({ parent, attributes: identityAttributes }),
  });

  return generateInSpan(packet, config, generationContext, identityAttributes).pipe(
    Effect.withSpan('briefing.generation', spanOptions),
  );
};
