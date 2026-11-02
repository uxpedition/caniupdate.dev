import { Boolean as Bool, Effect, Match, Number as Num, Option, Predicate, Result, Schema } from 'effect';
import { constVoid } from 'effect/Function';

import type { TelemetryRuntime } from '#shared/telemetry/telemetry';
import { TelemetryCountBucketSchema, telemetryDecimal } from '#shared/telemetry/telemetryFields';

/** Successful package completions are sampled at this rate. Failures are never sampled. */
export const PACKAGE_REQUEST_SUCCESS_SAMPLE_RATE = 0.1;

export const PACKAGE_SEARCH_FLOW = { event: 'package.search.completed', operation: 'search' } as const;

export const PACKAGE_METADATA_FLOW = { event: 'package.metadata.completed', operation: 'metadata' } as const;

export type PackageRequestFlow = typeof PACKAGE_SEARCH_FLOW | typeof PACKAGE_METADATA_FLOW;

export type ComparisonNavigationOutcome =
  | { readonly outcome: 'success' | 'ignored' }
  | { readonly outcome: 'cancelled'; readonly reason: 'cancelled' }
  | { readonly outcome: 'failure'; readonly reason: 'invalid-input' | 'navigation' };

const HttpErrorStatus = Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 400, maximum: 599 }));

const isHttpErrorStatus = Schema.is(HttpErrorStatus);

/**
 * Runs diagnostic work and swallows any failure in it. Application results, errors, and abort semantics never depend on
 * telemetry, so every read of an error's getters, the sampler, the clock, and the runtime happens inside this guard.
 */
const diagnose = (record: () => void): void => {
  try {
    record();
  } catch {
    // Diagnostics are best-effort.
  }
};

// Effect's monotonic clock rounds to integer nanoseconds (and may select another source).
// Keep the browser's fractional-millisecond reading and receiver, including a missing/throwing performance API.
const monotonicMillis = () => performance.now();

/** A missing start reading omits duration rather than guessing one. */
const optionalStartTime = () => Result.getOrUndefined(Result.try(monotonicMillis));

type CountBucket = typeof TelemetryCountBucketSchema.Type;

// Number.Order sorts NaN below numbers; native <= must instead reject it.
const notNaN = Predicate.not(Number.isNaN);

const atMostTen = Predicate.and(notNaN, Num.isLessThanOrEqualTo(10));

const atMostFifty = Predicate.and(notNaN, Num.isLessThanOrEqualTo(50));

// Keep Math.random's source and completion-time call; Effect Random uses a different entropy owner.
// Native >= rejects NaN, so a NaN draw still takes the reporting branch.
const skipSuccess = Predicate.and(notNaN, Num.isGreaterThanOrEqualTo(PACKAGE_REQUEST_SUCCESS_SAMPLE_RATE));

const countBucket = Match.type<number>().pipe(
  Match.when(0, (): CountBucket => '0'),
  Match.when(1, (): CountBucket => '1'),
  Match.when(atMostTen, (): CountBucket => '2-10'),
  Match.when(atMostFifty, (): CountBucket => '11-50'),
  Match.orElse((): CountBucket => '51+'),
);

type PackageRequestFailureClassification = {
  readonly reason: 'invalid-input' | 'upstream' | 'transport';
  readonly statusClass?: '4xx' | '5xx';
};

type PackageRequestAnnotations = {
  readonly operation: PackageRequestFlow['operation'];
  durationMs?: string;
} & (
  | { readonly outcome: 'success'; readonly resultCount: CountBucket }
  | ({ readonly outcome: 'failure' } & PackageRequestFailureClassification)
);

/** Only the numeric HTTP status is read. The error's message and cause are never copied into telemetry. */
const httpFailure = Match.type<boolean>().pipe(
  Match.when(true, (): PackageRequestFailureClassification => ({ reason: 'invalid-input', statusClass: '4xx' })),
  Match.orElse((): PackageRequestFailureClassification => ({ reason: 'upstream', statusClass: '5xx' })),
);

const classifyStatus = Match.type<unknown>().pipe(
  Match.when(isHttpErrorStatus, (status) => httpFailure(Num.isLessThan(status, 500))),
  Match.orElse((): PackageRequestFailureClassification => ({ reason: 'transport' })),
);

const classifyHttpFailure = Match.type<object>().pipe(
  Match.when(Predicate.hasProperty('status'), (cause) => classifyStatus(cause.status)),
  Match.when(Predicate.hasProperty('statusCode'), (cause) => classifyStatus(cause.statusCode)),
  Match.orElse((): PackageRequestFailureClassification => ({ reason: 'transport' })),
);

const failureClassification = Match.type<unknown>().pipe(
  Match.when(Predicate.isObjectOrArray, classifyHttpFailure),
  Match.orElse((): PackageRequestFailureClassification => ({ reason: 'transport' })),
);

const emit = (
  telemetry: TelemetryRuntime,
  event: string,
  attributes: Readonly<Record<string, string | undefined>>,
): void => {
  telemetry.runSync(Effect.logInfo(event).pipe(Effect.annotateLogs(attributes)));
};

const addDuration = (annotations: PackageRequestAnnotations, startedAt: number | undefined): void => {
  Option.match(Option.fromUndefinedOr(startedAt), {
    onNone: constVoid,
    onSome: (started) => {
      annotations.durationMs = telemetryDecimal(Num.subtract(monotonicMillis(), started));
    },
  });
};

const recordPackageFailure = (
  telemetry: TelemetryRuntime | undefined,
  flow: PackageRequestFlow,
  signal: AbortSignal,
  cause: unknown,
  startedAt: number | undefined,
): void =>
  Option.match(Option.fromUndefinedOr(telemetry), {
    onNone: constVoid,
    onSome: (runtime) =>
      Bool.match(signal.aborted, {
        onTrue: constVoid,
        onFalse: () => {
          const annotations: PackageRequestAnnotations = {
            ...failureClassification(cause),
            operation: flow.operation,
            outcome: 'failure',
          };

          addDuration(annotations, startedAt);
          emit(runtime, flow.event, annotations);
        },
      }),
  });

const recordPackageSuccess = <Value>(
  telemetry: TelemetryRuntime | undefined,
  flow: PackageRequestFlow,
  value: Value,
  resultCount: (value: Value) => number,
  startedAt: number | undefined,
): void =>
  Option.match(Option.fromUndefinedOr(telemetry), {
    onNone: constVoid,
    onSome: (runtime) =>
      Bool.match(skipSuccess(Math.random()), {
        onTrue: constVoid,
        onFalse: () => {
          const annotations: PackageRequestAnnotations = {
            operation: flow.operation,
            outcome: 'success',
            resultCount: countBucket(resultCount(value)),
          };

          addDuration(annotations, startedAt);
          emit(runtime, flow.event, annotations);
        },
      }),
  });

/**
 * Runs one package request and reports its completion. The request's value, rejection, and abort behavior are returned
 * or rethrown exactly as the query received them. Aborts are not reported: a superseded typing query is not a failure.
 */
export const reportPackageRequest = async <Value>(
  telemetry: TelemetryRuntime | undefined,
  flow: PackageRequestFlow,
  signal: AbortSignal,
  request: () => Promise<Value>,
  resultCount: (value: Value) => number,
): Promise<Value> => {
  // Vue Query owns the Promise and abort lifetime. Keep the single native await and original rejection identity;
  // running this request in another fiber would add a settlement boundary even with diagnostics disabled.
  const startedAt = optionalStartTime();

  let value: Value;

  try {
    value = await request();
  } catch (cause) {
    diagnose(() => recordPackageFailure(telemetry, flow, signal, cause, startedAt));

    throw cause;
  }

  diagnose(() => recordPackageSuccess(telemetry, flow, value, resultCount, startedAt));

  return value;
};

/**
 * Reports the outcome of one comparison submission. The identity must already be registry-resolved (see
 * comparisonTelemetryAttributes); rejected form input and route text are never passed here.
 */
export const reportComparisonNavigation = (
  telemetry: TelemetryRuntime | undefined,
  navigation: ComparisonNavigationOutcome,
  identity: Readonly<Record<string, string | undefined>> = {},
): void => {
  diagnose(() =>
    Option.match(Option.fromUndefinedOr(telemetry), {
      onNone: constVoid,
      onSome: (runtime) =>
        emit(runtime, 'comparison.navigation.completed', { ...identity, operation: 'navigation', ...navigation }),
    }),
  );
};
