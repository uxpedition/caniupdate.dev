import { queryOptions } from '@tanstack/vue-query';
import type { QueryFunctionContext } from '@tanstack/vue-query';
import { Clock, Data, Effect, Match, Predicate, Schema, String, Tracer, Tuple, type Types } from 'effect';
import type { $Fetch, H3Event$Fetch } from 'nitropack/types';
import type { MaybeRefOrGetter } from 'vue';

import type { PackageBriefing } from '#shared/comparison/briefing/briefing.defs';
import { BriefingSubmissionSchema } from '#shared/comparison/briefing/briefingJob.defs';
import type { BriefingSubmission } from '#shared/comparison/briefing/briefingJob.defs';
import type { TelemetryRuntime } from '#shared/telemetry/telemetry';
import { comparisonTelemetryAttributes } from '#shared/telemetry/telemetryComparison';
import type { ComparisonTelemetryAttributes } from '#shared/telemetry/telemetryComparison';
import { telemetryDecimal } from '#shared/telemetry/telemetryFields';
import { formatTraceparent } from '#shared/telemetry/traceContext.defs';
import type { TraceContext } from '#shared/telemetry/traceContext.defs';

import {
  reportSubscriptionTransition,
  waitForJobEvent,
  type BriefingStatus,
  type SubscriptionOutcome,
  type SubscriptionReason,
  type SubscriptionReporter,
} from './briefingSubscription';
import { comparisonTierTelemetry, runComparisonTier } from './comparisonPageTelemetry';
import { comparisonQueryGcTime, comparisonQueryIdentity, type ComparisonQueryInputs } from './comparisonQueryPolicy';
import { PACKAGE_COMPARISON_STALE_TIME } from './packageComparisonQueryOptions';

export const PACKAGE_BRIEFING_QUERY_KEY_PREFIX = ['npm', 'packages', 'briefing'] as const;

type NuxtRequestFetch = H3Event$Fetch | $Fetch;

export type PackageBriefingQueryKey = readonly [...typeof PACKAGE_BRIEFING_QUERY_KEY_PREFIX, string, string, string];

export const packageBriefingQueryKey = (packageName: string, from: string, to: string): PackageBriefingQueryKey =>
  Tuple.make(...PACKAGE_BRIEFING_QUERY_KEY_PREFIX, String.trim(packageName), String.trim(from), String.trim(to));

const briefingQueryKey = (inputs: ComparisonQueryInputs): PackageBriefingQueryKey =>
  packageBriefingQueryKey(inputs.packageName.value, inputs.from.value, inputs.to.value);

type PackageBriefingQueryContext = QueryFunctionContext<PackageBriefingQueryKey>;

export type PackageBriefingResponse = {
  packageName: string;
  from: string;
  to: string;
  briefing: PackageBriefing;
};

const briefingOutcome = Match.type<PackageBriefingResponse>().pipe(
  Match.when({ briefing: { status: 'available' } }, () => 'success' as const),
  Match.orElse(() => 'unavailable' as const),
);

/** A submission the route refused with a sanitized 503 is resubmitted once, after this pause, before the query fails. */
const SUBMISSION_RETRY_DELAY_MS = 250;

/**
 * The sanitized 503 `$fetch` rejects with when the submission route refuses a POST; ofetch exposes the response status
 * under both names. Nothing else is resubmitted: a 200 or 202 resolves, and a failure of another kind is not one a
 * second, hash-addressed submission could answer differently.
 */
const isSanitizedSubmissionFailure = Match.type<unknown>().pipe(
  Match.when(
    Predicate.isObjectOrArray,
    (cause) => ('status' in cause && cause.status === 503) || ('statusCode' in cause && cause.statusCode === 503),
  ),
  Match.orElse(() => false),
);

const decodeSubmission = Schema.decodeUnknownEffect(BriefingSubmissionSchema, {
  errors: 'all',
  onExcessProperty: 'error',
});

const sanitizeSubmissionDecodeFailure = Effect.mapError(
  () => new Error('The briefing submission response could not be read'),
);

/** Carries native request, timer and socket rejection values privately until the Promise boundary. */
class BriefingQueryFailure extends Data.TaggedError('BriefingQueryFailure')<{ readonly cause: unknown }> {}

const isNativeBriefingFailure = (failure: BriefingQueryFailure | Error): failure is BriefingQueryFailure =>
  failure instanceof BriefingQueryFailure;

const isRetryableSubmissionFailure = Match.type<BriefingQueryFailure | Error>().pipe(
  Match.when(isNativeBriefingFailure, (failure) => isSanitizedSubmissionFailure(failure.cause)),
  Match.orElse(() => false),
);

const wrapNativeBriefingFailure = (cause: unknown): BriefingQueryFailure => new BriefingQueryFailure({ cause });

const unwrapNativeBriefingFailure = Effect.mapError((failure: BriefingQueryFailure | Error) =>
  failure instanceof BriefingQueryFailure ? failure.cause : failure,
);

/** Rejects as the query's own signal does when aborted, so a cancelled query never resubmits. */
// A native Promise preserves already-aborted settlement and the signal's arbitrary reason. Effect interruption
// would replace that reason; the DOM once-listener and timer retain their existing cleanup phases.
const pauseBeforeResubmission = (signal: AbortSignal): Promise<void> => {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const abort = () => reject(signal.reason ?? new Error('The briefing submission was aborted'));

  if (signal.aborted) {
    abort();

    return promise;
  }

  const onAbort = () => {
    clearTimeout(timer);
    abort();
  };

  const timer = setTimeout(() => {
    signal.removeEventListener('abort', onAbort);
    resolve();
  }, SUBMISSION_RETRY_DELAY_MS);

  signal.addEventListener('abort', onAbort, { once: true });

  return promise;
};

const runBriefingSubmissionAttempt = (
  requestFetch: NuxtRequestFetch,
  url: string,
  packageName: string,
  from: string,
  to: string,
  signal: AbortSignal,
  pageContext?: TraceContext,
): Effect.Effect<BriefingSubmission, BriefingQueryFailure | Error> => {
  const parent = pageContext === undefined ? undefined : Tracer.externalSpan({ ...pageContext, sampled: true });
  const attributes = comparisonTelemetryAttributes({ packageName, from, to });

  const spanOptions =
    parent === undefined
      ? { kind: 'client' as const, root: true, attributes }
      : { kind: 'client' as const, parent, attributes };

  const operation = Effect.gen(function* () {
    const span = yield* Effect.currentSpan;
    const traceContext = { traceId: span.traceId, spanId: span.spanId };

    // Key order and precedence match the prior single-object form: attributes are merged last.
    const logAnnotations =
      parent === undefined
        ? { ...traceContext, ...attributes }
        : { ...traceContext, parentSpanId: parent.spanId, ...attributes };

    yield* Effect.logInfo('briefing.submission.started').pipe(Effect.annotateLogs(logAnnotations));

    const response = yield* Effect.tryPromise({
      try: () =>
        requestFetch<unknown>(url, {
          method: 'POST',
          query: { from, to },
          retry: false,
          signal,
          headers: { traceparent: formatTraceparent(traceContext) },
        }),
      catch: wrapNativeBriefingFailure,
    });

    return yield* decodeSubmission(response).pipe(sanitizeSubmissionDecodeFailure);
  }).pipe(Effect.withSpan('briefing.submit', spanOptions));

  return operation;
};

/**
 * The POST that starts one query's submission: one attempt, plus one resubmission when the route answers its sanitized
 * 503. A rejected submission never started a generation, and submissions are hash-addressed, so the resubmission can
 * only rejoin the same job. `retry: false` keeps the query itself from retrying, a 200 or 202 resolves without any
 * resubmission, and an exhausted resubmission surfaces the same sanitized error the page renders today.
 */
const submitBriefing = (
  requestFetch: NuxtRequestFetch,
  packageName: string,
  from: string,
  to: string,
  signal: AbortSignal,
  pageContext?: TraceContext,
): Effect.Effect<BriefingSubmission, BriefingQueryFailure | Error> => {
  // Native URI encoding preserves one scoped-package segment and malformed-surrogate URIError.
  const url = `/api/package/${encodeURIComponent(packageName)}/compare/briefing`;
  const attempt = runBriefingSubmissionAttempt(requestFetch, url, packageName, from, to, signal, pageContext);

  return attempt.pipe(
    Effect.catchIf(
      isRetryableSubmissionFailure,
      Effect.fnUntraced(function* () {
        // The DOM signal and timer Promise retain the query's exact abort reason and listener cleanup.
        yield* Effect.tryPromise({ try: () => pauseBeforeResubmission(signal), catch: wrapNativeBriefingFailure });

        return yield* attempt;
      }),
    ),
  );
};

/** The closed field set one transition logs; absent evidence stays absent rather than becoming an empty string. */
type SubscriptionTransitionAnnotations = ComparisonTelemetryAttributes &
  Partial<TraceContext> & {
    readonly operation: 'subscription';
    readonly outcome: SubscriptionOutcome;
    readonly reason?: SubscriptionReason;
    readonly attempt?: string;
    readonly revision?: string;
    readonly durationMs: string;
  };

const createSubscriptionReporter = (
  runtime: TelemetryRuntime | undefined,
  identity: ComparisonTelemetryAttributes,
  pageContext: TraceContext | undefined,
  started: number,
): SubscriptionReporter | undefined => {
  if (runtime === undefined) return undefined;

  return (transition) =>
    runtime.runSync(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;

        const annotations: Types.Mutable<SubscriptionTransitionAnnotations> = {
          ...identity,
          ...pageContext,
          operation: 'subscription',
          outcome: transition.outcome,
          durationMs: telemetryDecimal(now - started),
        };

        if (transition.reason !== undefined) annotations.reason = transition.reason;

        if (transition.attempt !== undefined) annotations.attempt = telemetryDecimal(transition.attempt);

        if (transition.revision !== undefined) annotations.revision = telemetryDecimal(transition.revision);
        yield* Effect.logInfo('briefing.subscription.transition').pipe(Effect.annotateLogs(annotations));
      }),
    );
};

const followPendingBriefing = Effect.fnUntraced(function* (
  response: Extract<BriefingSubmission, { status: 'queued' | 'running' }>,
  signal: AbortSignal,
  onStatus: ((state: BriefingStatus) => void) | undefined,
  pageContext: TraceContext | undefined,
  telemetryRuntime: TelemetryRuntime | undefined,
) {
  const started = yield* Clock.currentTimeMillis;

  const identity = comparisonTelemetryAttributes({
    packageName: response.packageName,
    from: response.from,
    to: response.to,
  });

  const report = createSubscriptionReporter(telemetryRuntime, identity, pageContext, started);
  let lastStatus: BriefingStatus = response.status;

  reportSubscriptionTransition(report, { outcome: response.status, revision: response.revision });
  onStatus?.(response.status);

  const updateStatus = Effect.fnUntraced(function* (state: BriefingStatus) {
    if (state !== lastStatus) {
      lastStatus = state;
      reportSubscriptionTransition(report, { outcome: state });
    }

    yield* Effect.sync(() => onStatus?.(state));
  });

  // The existing socket owner requires a synchronous callback and retains all reconnect/revision/deadline policy.
  const briefing = yield* Effect.tryPromise({
    try: () =>
      waitForJobEvent(
        response.eventsUrl,
        response.revision,
        signal,
        (state) => Effect.runSync(updateStatus(state)),
        report,
      ),
    catch: wrapNativeBriefingFailure,
  });

  return { packageName: response.packageName, from: response.from, to: response.to, briefing };
});

const fetchBriefingResponse = (
  { queryKey, signal }: PackageBriefingQueryContext,
  requestFetch: NuxtRequestFetch,
  onStatus: ((state: BriefingStatus) => void) | undefined,
  pageContext: TraceContext | undefined,
  telemetryRuntime: TelemetryRuntime | undefined,
): Promise<PackageBriefingResponse> => {
  const [, , , packageName, from, to] = queryKey;

  const operation = submitBriefing(requestFetch, packageName, from, to, signal, pageContext).pipe(
    Effect.flatMap((response) =>
      response.status === 'available'
        ? Effect.succeed(response)
        : followPendingBriefing(response, signal, onStatus, pageContext, telemetryRuntime),
    ),
    unwrapNativeBriefingFailure,
  );

  // Vue Query consumes a Promise of a plain DTO. Its signal is passed to the actual request/socket owners above,
  // not to this runner: interrupting the runner would replace their native rejection/abort reasons.
  return telemetryRuntime === undefined ? Effect.runPromise(operation) : telemetryRuntime.runPromise(operation);
};

export const packageBriefingQueryOptions = (
  requestFetch: NuxtRequestFetch,
  packageName: MaybeRefOrGetter<string>,
  fromVersion: MaybeRefOrGetter<string>,
  toVersion: MaybeRefOrGetter<string>,
  onStatus?: (state: BriefingStatus) => void,
  pageContext?: TraceContext,
  telemetryRuntime?: TelemetryRuntime,
) => {
  // Briefing is client-only: enabling it during SSR would spend a model call on every page view.
  const identity = comparisonQueryIdentity(
    briefingQueryKey,
    packageName,
    fromVersion,
    toVersion,
    import.meta.client === true,
  );

  const diagnostics = comparisonTierTelemetry(telemetryRuntime, pageContext);

  const options = queryOptions({
    queryKey: identity.queryKey,
    queryFn: (context: PackageBriefingQueryContext) =>
      runComparisonTier(
        'briefing',
        diagnostics,
        context.signal,
        Predicate.isNotUndefined(context.client.getQueryData(context.queryKey)),
        () => fetchBriefingResponse(context, requestFetch, onStatus, pageContext, telemetryRuntime),
        briefingOutcome,
      ),
    enabled: identity.enabled,
    staleTime: PACKAGE_COMPARISON_STALE_TIME,
    retry: false,
    retryOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const gcTime = comparisonQueryGcTime(import.meta.client);

  // Assign only a present gcTime: adding an undefined property changes the library-facing options shape.
  if (Predicate.isNotUndefined(gcTime)) options.gcTime = gcTime;

  return options;
};
