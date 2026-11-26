import { Effect, Match, Number as EffectNumber, Option, Predicate, Tracer } from 'effect';
import { getRequestHeader } from 'h3';
import type { H3Event } from 'h3';

import { runWithTelemetry } from '#shared/telemetry/telemetry';
import { comparisonTelemetryAttributes } from '#shared/telemetry/telemetryComparison';
import { telemetryWaitUntil } from '#shared/telemetry/telemetryContext';
import { telemetryDecimal } from '#shared/telemetry/telemetryFields';
import { parseTraceparent } from '#shared/telemetry/traceContext.defs';
import type { TraceContext } from '#shared/telemetry/traceContext.defs';

import { readServerTelemetryConfig } from '../../../../../telemetry/runtimeConfig';
import type { ServerTelemetryConfig } from '../../../../../telemetry/runtimeConfig';
import { PackageEvidenceCacheMiss, PackageEvidenceClientError } from './evidenceClient';
import type { PackageEvidenceRequest } from './evidenceClient';
import { readComparisonRequest } from './request';

type ResolvedComparison = {
  readonly packageName: string;
  readonly from: { readonly version: string };
  readonly to: { readonly version: string };
};

const isEvidenceClientError = (cause: unknown): cause is PackageEvidenceClientError =>
  cause instanceof PackageEvidenceClientError;

const evidenceFailureReason = Match.type<unknown>().pipe(
  Match.when(isEvidenceClientError, (cause) => cause.reason),
  Match.orElse(() => 'transport'),
);

const hasEvidenceStatus = Predicate.compose(
  isEvidenceClientError,
  (cause): cause is PackageEvidenceClientError & { readonly statusCode: number } => cause.statusCode !== undefined,
);

const evidenceFailureStatus = Match.type<unknown>().pipe(
  // Keep the independent instance check, presence read, then live numeric read.
  // Effect has no integer-floor helper; retain native floor rather than truncation or bounded division.
  Match.when(hasEvidenceStatus, (cause) => `${Math.floor(EffectNumber.divideUnsafe(cause.statusCode, 100))}xx`),
  Match.orElse(() => '5xx'),
);

const evidenceRequestSpan = Effect.withSpan('evidence.request', { kind: 'client' });

/** A successful fetch is not completion until the owning client has decoded and matched its response. */
export const tracedEvidenceRequest = <A>(
  operation: 'measurements' | 'briefing',
  load: (context: TraceContext) => Promise<A>,
) =>
  Effect.gen(function* () {
    const started = Date.now();
    const span = yield* Effect.currentSpan;
    const context = { traceId: span.traceId, spanId: span.spanId };

    const result = yield* Effect.tryPromise({ try: () => load(context), catch: (cause) => cause }).pipe(
      Effect.tapError((cause) => {
        const missed = cause instanceof PackageEvidenceCacheMiss;
        const log = missed ? Effect.logInfo : Effect.logWarning;

        return log('evidence.request.completed').pipe(
          Effect.annotateLogs({
            ...context,
            operation,
            ...(missed
              ? { outcome: 'miss', statusClass: '2xx' }
              : {
                  outcome: 'failure',
                  reason: evidenceFailureReason(cause),
                  statusClass: evidenceFailureStatus(cause),
                }),
            durationMs: telemetryDecimal(EffectNumber.subtract(Date.now(), started)),
          }),
        );
      }),
    );

    yield* Effect.logInfo('evidence.request.completed').pipe(
      Effect.annotateLogs({
        ...context,
        operation,
        outcome: 'success',
        statusClass: '2xx',
        durationMs: telemetryDecimal(EffectNumber.subtract(Date.now(), started)),
      }),
    );

    return result;
  }).pipe(evidenceRequestSpan);

type ComparisonOperation = 'declarations' | 'measurements';

type ComparisonRequestLoad<A extends ResolvedComparison | Response, E> = (
  request: PackageEvidenceRequest,
  context: TraceContext,
) => Effect.Effect<A, E>;

const comparisonFailureBody = Match.type<boolean>().pipe(
  Match.when(true, () => 'comparison.request.completed'),
  Match.orElse(() => 'comparison.request.rejected'),
);

const comparisonFailureReason = Match.type<boolean>().pipe(
  Match.when(true, () => 'upstream'),
  Match.orElse(() => 'invalid-input'),
);

const comparisonFailureStatus = Match.type<boolean>().pipe(
  Match.when(true, () => '5xx'),
  Match.orElse(() => '4xx'),
);

const logComparisonRequestFailure = Effect.fnUntraced(function* (
  operation: ComparisonOperation,
  validated: boolean,
  started: number,
) {
  const span = yield* Effect.currentSpan;
  yield* Effect.logWarning(comparisonFailureBody(validated)).pipe(
    Effect.annotateLogs({
      traceId: span.traceId,
      spanId: span.spanId,
      operation,
      outcome: 'failure',
      reason: comparisonFailureReason(validated),
      statusClass: comparisonFailureStatus(validated),
      durationMs: telemetryDecimal(EffectNumber.subtract(Date.now(), started)),
    }),
  );
});

const comparisonRequestProgram = <A extends ResolvedComparison | Response, E>(
  event: H3Event,
  operation: ComparisonOperation,
  load: ComparisonRequestLoad<A, E>,
  started: number,
) => {
  let validated = false;

  return Effect.gen(function* () {
    const span = yield* Effect.currentSpan;
    const context = { traceId: span.traceId, spanId: span.spanId };

    const request = yield* Effect.tryPromise({
      try: () => readComparisonRequest(event),
      catch: (cause) => cause,
    });

    validated = true;
    const result = yield* load(request, context);
    const missed = result instanceof Response;
    const identity = missed ? {} : comparisonTelemetryAttributes(result);

    if (!missed) yield* Effect.annotateCurrentSpan(identity);
    yield* Effect.logInfo('comparison.request.completed').pipe(
      Effect.annotateLogs({
        ...context,
        ...identity,
        operation,
        outcome: missed ? 'miss' : 'success',
        statusClass: '2xx',
        durationMs: telemetryDecimal(EffectNumber.subtract(Date.now(), started)),
      }),
    );

    return result;
  }).pipe(Effect.tapError(() => logComparisonRequestFailure(operation, validated, started)));
};

const externalParent = Option.map((incoming: TraceContext) => Tracer.externalSpan({ ...incoming, sampled: true }));

const requestSpanOptions = Option.match({
  onNone: (): Tracer.SpanOptions => ({ root: true, kind: 'server' }),
  onSome: (parent: Tracer.ExternalSpan): Tracer.SpanOptions => ({ parent, kind: 'server' }),
});

const requestTelemetryOptions = Match.type<ServerTelemetryConfig>().pipe(
  Match.when(
    (telemetry) => telemetry.enabled,
    (telemetry) => ({
      serviceName: 'can-i-update-nuxt',
      endpoint: telemetry.endpoint,
      headers: telemetry.headers,
    }),
  ),
  Match.orElse(() => ({ serviceName: 'can-i-update-nuxt' })),
);

/** One public operation owns rejection/completion; input identity is attached only after registry resolution. */
export const runComparisonRequest = <A extends ResolvedComparison | Response, E>(
  event: H3Event,
  operation: ComparisonOperation,
  load: ComparisonRequestLoad<A, E>,
): Promise<A> => {
  const incoming = parseTraceparent(getRequestHeader(event, 'traceparent'));
  const parent = externalParent(Option.fromUndefinedOr(incoming));

  const program = comparisonRequestProgram(event, operation, load, Date.now()).pipe(
    Effect.withSpan(`comparison.${operation}`, requestSpanOptions(parent)),
  );

  const telemetry = readServerTelemetryConfig(event);

  return runWithTelemetry(program, requestTelemetryOptions(telemetry), telemetryWaitUntil(event.context));
};
