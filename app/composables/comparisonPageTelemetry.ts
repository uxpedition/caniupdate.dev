import { Effect, Match, Number as Num, Option, String as Str, Tracer } from 'effect';

import type { TelemetryRuntime } from '#shared/telemetry/telemetry';
import { comparisonTelemetryAttributes } from '#shared/telemetry/telemetryComparison';
import type { ComparisonTelemetryAttributes } from '#shared/telemetry/telemetryComparison';
import { telemetryDecimal } from '#shared/telemetry/telemetryFields';
import type { TraceContext } from '#shared/telemetry/traceContext.defs';

export type ComparisonTierTelemetry = { readonly runtime: TelemetryRuntime; readonly context?: TraceContext };

// The original wall clock is independent of the telemetry runtime's configured Clock service.
const wallTimeMillis = Effect.sync(() => Date.now());

const tierParent = Match.type<ComparisonTierTelemetry>().pipe(
  Match.when(
    (diagnostics): diagnostics is ComparisonTierTelemetry & { readonly context: TraceContext } =>
      diagnostics.context !== undefined,
    (diagnostics) => Tracer.externalSpan({ ...diagnostics.context, sampled: true }),
  ),
  Match.orElse(() => undefined),
);

const tierSpanName = Match.type<'declarations' | 'measurements' | 'briefing'>().pipe(
  Match.when('briefing', () => 'briefing.follow'),
  Match.orElse((tier) => `comparison.${tier}`),
);

const failureOutcome = Match.type<boolean>().pipe(
  Match.when(true, () => 'cancelled'),
  Match.orElse(() => 'failure'),
);

const failureReason = Match.type<boolean>().pipe(
  Match.when(true, () => 'cancelled'),
  Match.orElse(() => 'upstream'),
);

const defaultTierOutcome = () => 'success' as const;

type TierSpanOptions = { readonly root: true } | { readonly parent: Tracer.ExternalSpan };

const tierSpanOptions = Option.match({
  onNone: (): TierSpanOptions => ({ root: true }),
  onSome: (parent: Tracer.ExternalSpan): TierSpanOptions => ({ parent }),
});

/** Keep absent diagnostic context absent rather than creating an own key with an undefined value. */
export const comparisonTierTelemetry = (
  runtime: TelemetryRuntime | undefined,
  context: TraceContext | undefined,
): ComparisonTierTelemetry | undefined =>
  Option.match(Option.fromUndefinedOr(runtime), {
    onNone: () => undefined,
    onSome: (runtime) =>
      Option.match(Option.fromUndefinedOr(context), {
        onNone: (): ComparisonTierTelemetry => ({ runtime }),
        onSome: (context): ComparisonTierTelemetry => ({ runtime, context }),
      }),
  });

type ResolvedTier = {
  readonly packageName: string;
  readonly from: string | { readonly version: string };
  readonly to: string | { readonly version: string };
};

/** Metadata and outcome classification are diagnostic-only and cannot replace a successful query value. */
const logTierSuccess = Effect.fnUntraced(function* <A extends ResolvedTier>(
  result: A,
  context: TraceContext,
  operation: 'declarations' | 'measurements' | 'briefing',
  retainedData: boolean,
  started: number,
  outcome: (result: A) => 'success' | 'partial' | 'unavailable',
) {
  const fields: ComparisonTelemetryAttributes & { outcome?: 'success' | 'partial' | 'unavailable' } =
    comparisonTelemetryAttributes(result);

  try {
    fields.outcome = outcome(result);
  } catch {
    // A classifier is diagnostic-only. Missing outcome is uncertainty, not a changed query result.
  }

  const retained = Str.String(retainedData);
  const now = yield* wallTimeMillis;

  yield* Effect.logInfo('comparison.tier.settled').pipe(
    Effect.annotateLogs({
      ...context,
      ...fields,
      operation,
      retainedData: retained,
      durationMs: telemetryDecimal(Num.subtract(now, started)),
    }),
  );
});

const logTierFailure = Effect.fnUntraced(function* (
  signal: AbortSignal,
  context: TraceContext,
  operation: 'declarations' | 'measurements' | 'briefing',
  retainedData: boolean,
  started: number,
) {
  // Both abort reads precede the terminal clock, including when a getter changes between reads.
  const failedOutcome = failureOutcome(signal.aborted);
  const reason = failureReason(signal.aborted);
  const retained = Str.String(retainedData);
  const now = yield* wallTimeMillis;

  yield* Effect.logInfo('comparison.tier.settled').pipe(
    Effect.annotateLogs({
      ...context,
      operation,
      outcome: failedOutcome,
      reason,
      retainedData: retained,
      durationMs: telemetryDecimal(Num.subtract(now, started)),
    }),
  );
});

/** Each query owns its settlement; retained data describes the cache at request start, not a second state store. */
export const runComparisonTier = <A extends ResolvedTier>(
  operation: 'declarations' | 'measurements' | 'briefing',
  diagnostics: ComparisonTierTelemetry | undefined,
  signal: AbortSignal,
  retainedData: boolean,
  load: (context: TraceContext | undefined) => Promise<A>,
  outcome: (result: A) => 'success' | 'partial' | 'unavailable' = defaultTierOutcome,
): Promise<A> => {
  return Option.match(Option.fromUndefinedOr(diagnostics), {
    // The disabled branch calls the native loader synchronously, without a runtime or await boundary.
    onNone: () => load(undefined),
    onSome: (diagnostics) => {
      // Read the original wall clock before context getters; a telemetry Clock may use another source.
      const started = Date.now();

      // Keep the conditional second context getter and synchronous span construction before runtime execution.
      const parent = tierParent(diagnostics);

      const program = Effect.gen(function* () {
        const span = yield* Effect.currentSpan;
        const context = { traceId: span.traceId, spanId: span.spanId };

        const result = yield* Effect.tryPromise({ try: () => load(context), catch: (cause) => cause }).pipe(
          Effect.tapError(() => logTierFailure(signal, context, operation, retainedData, started)),
        );

        yield* logTierSuccess(result, context, operation, retainedData, started, outcome);

        return result;
      }).pipe(Effect.withSpan(tierSpanName(operation), tierSpanOptions(Option.fromUndefinedOr(parent))));

      return diagnostics.runtime.runPromise(program);
    },
  });
};

export const openComparisonPage = (telemetry: TelemetryRuntime): TraceContext => {
  return telemetry.runSync(
    Effect.gen(function* () {
      const span = yield* Effect.currentSpan;
      const traceContext = { traceId: span.traceId, spanId: span.spanId };
      yield* Effect.logInfo('comparison.page.opened').pipe(Effect.annotateLogs(traceContext));

      return traceContext;
    }).pipe(Effect.withSpan('comparison.page', { root: true })),
  );
};
