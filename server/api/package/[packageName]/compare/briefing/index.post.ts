import { Effect, Match, Number as Num, Option, Predicate, Record as RecordUtils, Schema, Tracer } from 'effect';
import { constUndefined, identity } from 'effect/Function';
import {
  createError,
  defineEventHandler,
  getRequestHeader,
  getValidatedQuery,
  getValidatedRouterParams,
  type H3Event,
} from 'h3';

import type { BriefingSubmission } from '#shared/comparison/briefing/briefingJob.defs';
import {
  decodeBriefingServiceResult,
  type BriefingServiceResult,
} from '#shared/comparison/briefing/briefingService.defs';
import { runWithTelemetry } from '#shared/telemetry/telemetry';
import { comparisonTelemetryAttributes } from '#shared/telemetry/telemetryComparison';
import { telemetryWaitUntil } from '#shared/telemetry/telemetryContext';
import { telemetryDecimal } from '#shared/telemetry/telemetryFields';
import { parseTraceparent, type TraceContext } from '#shared/telemetry/traceContext.defs';

import { admitPublicRequest, rateLimitError } from '../../../../../request/rateLimit';
import { readServerTelemetryConfig, type ServerTelemetryConfig } from '../../../../../telemetry/runtimeConfig';
import { getBriefingEvidence, PackageEvidenceClientError } from '../_internals/evidenceClient';
import { decodePackageComparisonQuery, decodePackageComparisonRouterParams } from '../_internals/request';
import { tracedEvidenceRequest } from '../_internals/telemetry';
import { receiveServiceRpcResult } from './_internals/serviceRpc';
import { browserBriefingSocketUrl } from './_internals/socketUrl';

type SubmissionFailureStatus = 'Evidence service unavailable' | 'Briefing service unavailable';

const isError = Schema.is(Schema.instanceOf(Error));

const isScalarString = Schema.is(Schema.String);

const hasReason = Predicate.hasProperty('reason');

const SUBMISSION_FAILURE_TAG = 'BriefingSubmissionError';

// RPC preserves name/message, not the service class. Only lowercase reason tokens may reach diagnostics.
const decodeSanitizedReason = Schema.decodeUnknownOption(Schema.String.check(Schema.isPattern(/^[a-z][a-z-]*$/)));

const hasScalarReason = (cause: Error): cause is Error & { reason: string } =>
  hasReason(cause) && isScalarString(cause.reason);

// Membership includes inherited reasons; a non-string reason falls back to message, an invalid string does not.
const failureReasonText = Match.type<Error>().pipe(
  Match.when(hasScalarReason, (cause) => cause.reason),
  Match.orElse((cause) => cause.message),
);

const sanitizedFailureReason = Match.type<unknown>().pipe(
  Match.when(isError, (cause) => Option.getOrUndefined(decodeSanitizedReason(failureReasonText(cause)))),
  Match.orElse(constUndefined),
);

class BriefingSubmissionFailure extends Error {
  readonly _tag = 'BriefingSubmissionFailure';

  constructor(
    readonly failureName: string,
    readonly reason?: string,
    readonly statusMessage: SubmissionFailureStatus = 'Briefing service unavailable',
  ) {
    super('Briefing submission refused');
  }
}

/*
 * RPC can reject with any value. typeof supplies only its diagnostic runtime category, never its value or text.
 * Schema checks would duplicate that category label, not decode an application contract.
 */
const rejectionCategory = (cause: unknown): string => {
  // oxlint-disable-next-line rules/no-runtime-typeof -- Diagnostic category only; no value inspection or narrowing.
  return typeof cause;
};

const submissionFailureName = Match.type<unknown>().pipe(
  Match.when(isError, (cause) => cause.name),
  Match.orElse(rejectionCategory),
);

const submissionFailureReason = Match.fn(<TCause>(name: string, _cause: TCause) => name).pipe(
  Match.when(SUBMISSION_FAILURE_TAG, (_name, _originalName, cause) => sanitizedFailureReason(cause)),
  Match.orElse(constUndefined),
);

const submissionFailure = (cause: unknown): BriefingSubmissionFailure => {
  const name = submissionFailureName(cause);

  return new BriefingSubmissionFailure(name, submissionFailureReason(name, cause));
};

/**
 * Available answers retain the decoded object and never read Origin/Host. Pending answers copy only to replace
 * eventsUrl; socket policy remains owned by browserBriefingSocketUrl.
 */
const submissionAnswer = Match.fn((_event: H3Event, submission: BriefingSubmission) => submission).pipe(
  // Response.json is the Web response/serialization integration, not an application decision.
  Match.when({ status: 'available' }, (submission) => Response.json(submission, { status: 200 })),
  Match.orElse((submission, event) => {
    // H3 owns header access. Preserve Origin-before-Host reads, including when no socket rewrite is needed.
    const origin = getRequestHeader(event, 'origin');
    const host = getRequestHeader(event, 'host');

    return Response.json(
      { ...submission, eventsUrl: browserBriefingSocketUrl(submission.eventsUrl, origin, host) },
      { status: 202 },
    );
  }),
);

type BriefingSubmissionRequest = { readonly packageName: string; readonly from: string; readonly to: string };

// Decode route and query before evidence I/O so diagnostics only receive validated identity.
const readBriefingSubmissionRequest = Effect.fnUntraced(function* (
  event: H3Event,
): Effect.fn.Return<BriefingSubmissionRequest, unknown> {
  // H3 owns validation errors; each Promise adapter preserves the original rejection.
  const { packageName } = yield* Effect.tryPromise({
    try: () => getValidatedRouterParams(event, decodePackageComparisonRouterParams),
    catch: identity,
  });

  const { from, to } = yield* Effect.tryPromise({
    try: () => getValidatedQuery(event, decodePackageComparisonQuery),
    catch: identity,
  });

  return { packageName, from, to };
});

type AcceptedSubmissionAnnotations = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  linkedTraceId?: string;
  linkedSpanId?: string;
  outcome: BriefingSubmission['status'];
};

type FailedSubmissionAnnotations = {
  name: string;
  traceId: string;
  spanId: string;
  reason?: string;
  parentSpanId?: string;
};

// The resolved identity projection has string keys; extend the private log payload without copying it.
const appendIdentityAnnotation = (annotations: Record<string, string | undefined>, value: string, key: string) => {
  annotations[key] = value;

  return annotations;
};

const logAcceptedSubmission = Effect.fnUntraced(function* (
  parsed: TraceContext | undefined,
  result: BriefingServiceResult,
  identityAttributes: Record<string, string>,
) {
  const span = yield* Effect.currentSpan;
  const generationContext = result.generationContext;

  if (generationContext !== undefined) {
    yield* Effect.sync(() =>
      span.addLinks([
        {
          span: Tracer.externalSpan({ ...generationContext, sampled: true }),
          attributes: { relationship: 'shared-generation' },
        },
      ]),
    );
  }

  // Optional keys are set only when present so absent fields stay absent in exported logs (not set to undefined).
  const annotations: AcceptedSubmissionAnnotations = {
    traceId: span.traceId,
    spanId: span.spanId,
    outcome: result.submission.status,
  };

  if (parsed !== undefined) annotations.parentSpanId = parsed.spanId;

  if (generationContext !== undefined) {
    annotations.linkedTraceId = generationContext.traceId;
    annotations.linkedSpanId = generationContext.spanId;
  }

  RecordUtils.reduce(identityAttributes, annotations, appendIdentityAnnotation);

  yield* Effect.logInfo('briefing.submission.accepted').pipe(Effect.annotateLogs(annotations));
});

const submissionRefusal = Match.fn((cause: BriefingSubmissionFailure, _event: H3Event) => cause.reason).pipe(
  Match.when('generation-rate-limited', (_reason, _cause, event) =>
    Effect.fail(rateLimitError(event, 'generation-rate-limited')),
  ),
  Match.orElse((_reason, cause) => Effect.fail(createError({ statusCode: 503, statusMessage: cause.statusMessage }))),
);

const failBriefingSubmission = Effect.fnUntraced(function* (
  cause: BriefingSubmissionFailure,
  parsed: TraceContext | undefined,
  identityAttributes: Record<string, string>,
  event: H3Event,
) {
  const span = yield* Effect.currentSpan;

  // Optional keys are set only when present so absent fields stay absent in exported logs (not set to undefined).
  const annotations: FailedSubmissionAnnotations = {
    name: cause.failureName,
    traceId: span.traceId,
    spanId: span.spanId,
  };

  if (cause.reason !== undefined) annotations.reason = cause.reason;

  if (parsed !== undefined) annotations.parentSpanId = parsed.spanId;
  RecordUtils.reduce(identityAttributes, annotations, appendIdentityAnnotation);

  yield* Effect.logError('Briefing submission failed').pipe(Effect.annotateLogs(annotations));

  return yield* submissionRefusal(cause, event);
});

const evidenceSubmissionFailure = Match.type<unknown>().pipe(
  Match.when(
    Schema.is(Schema.instanceOf(PackageEvidenceClientError)),
    (cause) => new BriefingSubmissionFailure(cause.name, cause.reason, 'Evidence service unavailable'),
  ),
  Match.orElse(identity),
);

const mapEvidenceSubmissionFailure = Effect.mapError(evidenceSubmissionFailure);

const readResolvedBriefingEvidence = Effect.fnUntraced(function* (event: H3Event, request: BriefingSubmissionRequest) {
  const evidence = yield* tracedEvidenceRequest('briefing', (context) =>
    getBriefingEvidence(event.context.cloudflare?.env?.PACKAGE_EVIDENCE, request, context),
  ).pipe(mapEvidenceSubmissionFailure);

  const identityAttributes = comparisonTelemetryAttributes(evidence);
  yield* Effect.annotateCurrentSpan(identityAttributes);

  return { evidence, identityAttributes };
});

const logBriefingRequestRejection = Effect.fnUntraced(function* (started: number) {
  const span = yield* Effect.currentSpan;
  yield* Effect.logWarning('comparison.request.rejected').pipe(
    Effect.annotateLogs({
      traceId: span.traceId,
      spanId: span.spanId,
      operation: 'briefing',
      outcome: 'failure',
      reason: 'invalid-input',
      statusClass: '4xx',
      durationMs: telemetryDecimal(Num.subtract(Date.now(), started)),
    }),
  );
});

const submissionSpanOptions = Match.type<TraceContext | undefined>().pipe(
  Match.withReturnType<Tracer.SpanOptions>(),
  Match.when(undefined, () => ({ kind: 'server', root: true })),
  Match.orElse((context) => ({
    kind: 'server',
    parent: Tracer.externalSpan({ traceId: context.traceId, spanId: context.spanId, sampled: true }),
  })),
);

const submissionTelemetryOptions = Match.type<ServerTelemetryConfig>().pipe(
  Match.when({ enabled: true }, (telemetry) => ({
    serviceName: 'can-i-update-nuxt',
    endpoint: telemetry.endpoint,
    headers: telemetry.headers,
  })),
  Match.orElse(() => ({ serviceName: 'can-i-update-nuxt' })),
);

const isSubmissionFailure = Schema.is(Schema.instanceOf(BriefingSubmissionFailure));

// Keep the ingress owner's memoized caller. Only a nullish caller invokes admission; no counters move here.
const admittedCaller = Match.fn((event: H3Event) => event.context.rateLimitCaller).pipe(
  Match.when(Predicate.isNotNullish, (caller) => caller),
  Match.orElse((_caller, event) => admitPublicRequest(event)),
);

const createBriefingSubmissionProgram = (event: H3Event, parsed: TraceContext | undefined) => {
  const started = Date.now();
  let identityAttributes: Record<string, string> = {};

  const spanOptions = submissionSpanOptions(parsed);

  return Effect.gen(function* () {
    const caller = yield* Effect.tryPromise({
      // The native ingress Promise is adapted once; synchronous header/context faults remain typed rejections.
      try: async () => admittedCaller(event),
      catch: identity,
    });

    const request = yield* readBriefingSubmissionRequest(event).pipe(
      Effect.tapError(() => logBriefingRequestRejection(started)),
    );

    const resolved = yield* readResolvedBriefingEvidence(event, request);
    identityAttributes = resolved.identityAttributes;

    const service = event.context.cloudflare?.env?.BRIEFING_SERVICE;

    if (service === undefined) {
      return yield* Effect.fail(new BriefingSubmissionFailure('BriefingServiceBindingUnavailable'));
    }

    const result = yield* Effect.tryPromise({
      try: () => receiveServiceRpcResult(() => service.submit(resolved.evidence, caller), decodeBriefingServiceResult),
      catch: submissionFailure,
    });

    yield* logAcceptedSubmission(parsed, result, identityAttributes);

    return submissionAnswer(event, result.submission);
  }).pipe(
    Effect.catchIf(isSubmissionFailure, (cause) => failBriefingSubmission(cause, parsed, identityAttributes, event)),
    Effect.withSpan('briefing.submit', spanOptions),
  );
};

const handleBriefingSubmission = async (event: H3Event) => {
  const parsed = parseTraceparent(getRequestHeader(event, 'traceparent'));
  const program = createBriefingSubmissionProgram(event, parsed);
  const telemetry = readServerTelemetryConfig(event);

  return runWithTelemetry(program, submissionTelemetryOptions(telemetry), telemetryWaitUntil(event.context));
};

export default defineEventHandler((event) => handleBriefingSubmission(event));
