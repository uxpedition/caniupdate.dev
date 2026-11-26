import type * as Cloudflare from '@cloudflare/workers-types';
import { DurableObject } from 'cloudflare:workers';
import { Cause, Clock, Context, Effect, Match, MutableHashMap, Number, Option, Schema, String, Tracer } from 'effect';
import { FetchHttpClient, HttpClient } from 'effect/http';

import { buildBriefingEvidence } from '../../server/comparison/briefing/evidence/build';
import { getComparisonFacts, getComparisonMeasurements } from '../../server/comparison/collect';
import {
  evidenceFailureReason,
  type EvidenceFailureReason,
  type PackageEvidenceFailure,
} from '../../server/comparison/evidence/errors';
import type { ComparisonEvidenceServices } from '../../server/comparison/evidence/services';
import type { BriefingEvidence } from '../../shared/comparison/briefing/briefing.defs';
import type { PackageMeasurementsResponse } from '../../shared/comparison/comparison.defs';
import { PackageMetadataRequestSchema, PackageNameSchema } from '../../shared/comparison/package/package.defs';
import { PackagePublicationTimesRequestSchema } from '../../shared/comparison/package/publicationTimes.defs';
import { runWithTelemetry } from '../../shared/telemetry/telemetry';
import { comparisonTelemetryAttributes } from '../../shared/telemetry/telemetryComparison';
import { decodeTelemetryHeaders } from '../../shared/telemetry/telemetryConfig.defs';
import { telemetryDecimal } from '../../shared/telemetry/telemetryFields';
import { parseTraceparent } from '../../shared/telemetry/traceContext.defs';
import {
  awaitCollectionPromise,
  bestEffort,
  type Collection,
  type InFlightValue,
  linkSharedCollection,
  runCollectionPromise,
  startSharedCollection,
} from './_internals/collectionLifecycle';
import {
  declaredLengthResponse,
  invalidEvidenceResponse,
  invalidMetadataResponse,
  jsonError,
  MAX_REQUEST_BYTES,
} from './_internals/requestErrors';
import {
  ArchiveCapacityError,
  BoundedArchiveAdmission,
  BoundedResponseAdmission,
  ResponseCapacityError,
} from './admission';
import { getCachedPackageMetadata } from './metadata';
import { getCachedPublicationTimes, projectPublicationTimes } from './publicationTimes';
import { SqlEvidenceCache } from './store';

// These globals belong to workerd; keep their types local instead of replacing Node's globals.
type Request = Cloudflare.Request;

type Response = Cloudflare.Response;

declare const Response: typeof Cloudflare.Response;

const VERSION_MAX_LENGTH = 256;

const VersionSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(VERSION_MAX_LENGTH));

const EvidenceRequestSchema = Schema.Struct({
  packageName: PackageNameSchema,
  from: VersionSchema,
  to: VersionSchema,
});

const decodeEvidenceRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(EvidenceRequestSchema), {
  errors: 'all',
});

const decodeMetadataRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(PackageMetadataRequestSchema));

const decodePublicationRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PackagePublicationTimesRequestSchema),
  {
    onExcessProperty: 'error',
  },
);

const startsWithJsonContentType = String.startsWith('application/json');

const isEvidencePath = Schema.is(
  Schema.Literals(['/measurements', '/briefing-evidence', '/metadata', '/publication-times']),
);

const isBelowServerError = (status: number) => !Number.Number.isNaN(status) && Number.isLessThan(status, 500);

const rejectsContentType = (value: string) => !startsWithJsonContentType(String.toLowerCase(value));

const hasTelemetryEndpoint = (
  env: EvidenceEnv,
): env is EvidenceEnv & { readonly OTEL_EXPORTER_OTLP_ENDPOINT: string } =>
  env.OTEL_EXPORTER_OTLP_ENDPOINT !== undefined;

const textEncoder = new TextEncoder();

export type EvidenceRequest = typeof EvidenceRequestSchema.Type;

export type EvidenceEnv = {
  readonly GITHUB_TOKEN?: string;
  readonly OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  readonly OTEL_EXPORTER_OTLP_HEADERS?: string;
};

type WritableComparisonEvidenceServices = {
  -readonly [K in keyof ComparisonEvidenceServices]: ComparisonEvidenceServices[K];
};

const archiveAdmission = new BoundedArchiveAdmission();

const responseAdmission = new BoundedResponseAdmission();

// Optional publication lookups must not consume collection capacity.
const publicationAdmission = new BoundedResponseAdmission();

// Coalesced callers share work, but their request bodies and eventual responses still occupy memory.
const MAX_PENDING_EVIDENCE_REQUESTS = 16;

const requestAdmission = new BoundedResponseAdmission(MAX_PENDING_EVIDENCE_REQUESTS, 'request');

// Coalesced publication callers also need their own bound, separate from core evidence requests.
const publicationRequestAdmission = new BoundedResponseAdmission(MAX_PENDING_EVIDENCE_REQUESTS, 'request');

/** Failure classification for one request; the response status alone cannot distinguish storage from capacity. */
type RequestFailure = { reason?: EvidenceFailureReason };

type EvidenceRequestOutcome =
  | { readonly outcome: 'success' }
  | { readonly outcome: 'failure'; readonly reason: EvidenceFailureReason | 'invalid-input' };

export class PackageEvidence extends DurableObject<EvidenceEnv> {
  readonly #cache: SqlEvidenceCache | undefined;
  readonly #services: ComparisonEvidenceServices;
  readonly #inFlight = MutableHashMap.empty<string, InFlightValue>();
  readonly #storageFailure: unknown;

  constructor(ctx: ConstructorParameters<typeof DurableObject>[0], env: EvidenceEnv) {
    super(ctx, env);

    try {
      this.#cache = new SqlEvidenceCache(ctx.storage);
      this.#storageFailure = undefined;
    } catch (cause) {
      this.#cache = undefined;
      this.#storageFailure = cause;
      // No request context exists here, so this owner emits its own independent root diagnostic.
      reportStorageInitializeFailure(cause, env, (promise) => ctx.waitUntil(promise));
    }

    const services: WritableComparisonEvidenceServices = { archiveAdmission };

    if (this.#cache !== undefined) services.cache = this.#cache;

    if (env.GITHUB_TOKEN !== undefined) services.githubToken = env.GITHUB_TOKEN;

    this.#services = services;
  }

  async fetch(request: Request): Promise<Response> {
    // Workerd enters through a Promise method; capture the Effect clock before headers and telemetry lookup.
    const started = Effect.runSync(Clock.currentTimeMillis);
    const parsed = parseTraceparent(request.headers.get('traceparent'));
    const parent = parsed === undefined ? undefined : Tracer.externalSpan({ ...parsed, sampled: true });
    const identity: Record<string, string> = {};

    return runWithTelemetry(this.#traced(request, identity, started, parent), telemetryConfig(this.env), (promise) =>
      this.ctx.waitUntil(promise),
    );
  }

  // Every request reaches exactly one completion log, including malformed input and storage or capacity failures.
  #traced(
    request: Request,
    identity: Record<string, string>,
    started: number,
    parent: Tracer.ExternalSpan | undefined,
  ): Effect.Effect<Response> {
    return Effect.gen({ self: this }, function* () {
      const context = yield* Effect.context<never>();
      const failure: RequestFailure = {};
      const response = yield* this.#admitted(request, identity, context, failure);

      const outcome: EvidenceRequestOutcome = response.ok
        ? { outcome: 'success' }
        : {
            outcome: 'failure',
            reason:
              failure.reason ??
              (Number.isGreaterThanOrEqualTo(response.status, 400) && isBelowServerError(response.status)
                ? 'invalid-input'
                : 'unexpected'),
          };

      yield* bestEffort(Effect.annotateCurrentSpan(identity));
      yield* bestEffort(
        Effect.logInfo('evidence.request.completed').pipe(
          Effect.annotateLogs({
            ...identity,
            operation: 'request',
            ...outcome,
            // Pinned Effect has no floor operation; keep only that scalar primitive native.
            statusClass: `${Math.floor(Number.divideUnsafe(response.status, 100))}xx`,
            durationMs: telemetryDecimal(Number.subtract(yield* Clock.currentTimeMillis, started)),
          }),
        ),
      );

      return response;
    }).pipe(
      Effect.withSpan(
        'evidence.request',
        parent === undefined ? { root: true, kind: 'server' } : { parent, kind: 'server' },
      ),
    );
  }

  // Admission bounds pending requests; any failure here becomes the request's backend response, never a rejection.
  #admitted(
    request: Request,
    identity: Record<string, string>,
    context: Context.Context<never>,
    failure: RequestFailure,
  ): Effect.Effect<Response> {
    return Effect.try(() => new URL(request.url).pathname).pipe(
      Effect.flatMap((path) =>
        (String.Equivalence(path, '/publication-times') ? publicationRequestAdmission : requestAdmission).withPermit(
          this.#handle(request, path, identity, context, failure),
        ),
      ),
      Effect.catch((error) => {
        // Native adapters wrap failures once; classification and the backend response consume the original value.
        const cause = Cause.isUnknownError(error) ? error.cause : error;
        failure.reason = evidenceFailureReason(cause);

        // A failure constructing the final backend response still escapes; do not recover it again.
        return Effect.succeed(backendError(cause));
      }),
    );
  }

  #handle(
    request: Request,
    path: string,
    identity: Record<string, string>,
    ctx: Context.Context<never>,
    failure: RequestFailure,
  ) {
    return Effect.gen({ self: this }, function* () {
      // Web header/response operations can throw; keep their raw failures in the request's error channel.
      const method = yield* Effect.try(() => request.method);

      if (!String.Equivalence(method, 'POST') || !isEvidencePath(path)) {
        return yield* Effect.try(() => jsonError('Not found', 404));
      }

      if (this.#storageFailure !== undefined) {
        yield* Effect.try(() => (failure.reason = evidenceFailureReason(this.#storageFailure)));

        return yield* Effect.try(() => jsonError('Evidence storage unavailable', 503));
      }

      const headersError = yield* Effect.try(() => validateEvidenceHeaders(request));

      if (headersError !== null) return headersError;

      if (String.Equivalence(path, '/metadata')) return yield* this.#metadata(request);

      if (String.Equivalence(path, '/publication-times')) return yield* this.#publicationTimes(request);

      const input = yield* Effect.tryPromise(() => readEvidenceInput(request));

      return yield* Effect.try(() =>
        input instanceof Response ? Effect.succeed(input) : this.#collectResponse(path, input, ctx, identity),
      ).pipe(Effect.flatten);
    });
  }

  #collectResponse(
    path: string,
    input: EvidenceRequest,
    context: Context.Context<never>,
    identity: Record<string, string>,
  ): Effect.Effect<Response, Cause.UnknownError> {
    return Effect.gen({ self: this }, function* () {
      const key = yield* Effect.try(() => `${path}:${JSON.stringify(input)}`);

      const load = yield* Effect.try(() =>
        String.Equivalence(path, '/measurements') ? this.#measurements(input) : this.#briefingEvidence(input),
      );

      const result = yield* Effect.tryPromise(() => this.#coalesce(key, load, context, identity));

      yield* Effect.try(() => Object.assign(identity, comparisonTelemetryAttributes(result)));

      return yield* Effect.try(() =>
        Response.json(result, { headers: { 'content-type': 'application/json; charset=utf-8' } }),
      );
    });
  }

  #metadata(request: Request): Effect.Effect<Response, Cause.UnknownError> {
    return Effect.flatMap(
      Effect.tryPromise(() => readMetadataInput(request)),
      (input) =>
        Effect.try(() => {
          if (input instanceof Response) return Effect.succeed(input);

          const cache = this.#cache;

          // Never bypass durable storage with a provider fallback.
          if (cache === undefined) return Effect.succeed(jsonError('Evidence storage unavailable', 503));

          // Native call evaluation reads Response.json before starting the awaited metadata load.
          const receiver = Response;
          const json = receiver.json;

          return Effect.tryPromise(() => getCachedPackageMetadata(cache, input.packageName, responseAdmission)).pipe(
            Effect.flatMap((result) => Effect.try(() => json.call(receiver, result))),
          );
        }).pipe(Effect.flatten),
    );
  }

  #publicationTimes(request: Request): Effect.Effect<Response, Cause.UnknownError> {
    return Effect.gen({ self: this }, function* () {
      const input = yield* Effect.tryPromise(() => readPublicationInput(request));

      if (input instanceof Response) return input;
      const cache = this.#cache;

      if (cache === undefined) return jsonError('Evidence storage unavailable', 503);

      const index = yield* Effect.tryPromise(() =>
        getCachedPublicationTimes(cache, input.packageName, publicationAdmission),
      );

      return yield* Effect.try(() => Response.json(projectPublicationTimes(index, input)));
    });
  }

  // Provider requests never carry the caller's traceparent; only the private evidence request is traced across services.
  #measurements(input: EvidenceRequest): Effect.Effect<PackageMeasurementsResponse, PackageEvidenceFailure> {
    return getComparisonMeasurements(input.packageName, input.from, input.to, this.#services).pipe(
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provide(FetchHttpClient.layer),
    );
  }

  #briefingEvidence(input: EvidenceRequest): Effect.Effect<BriefingEvidence, PackageEvidenceFailure> {
    return getComparisonFacts(input.packageName, input.from, input.to, this.#services).pipe(
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provide(FetchHttpClient.layer),
      Effect.map((facts) => buildBriefingEvidence(facts)),
    );
  }

  async #coalesce(
    key: string,
    load: Effect.Effect<Collection, PackageEvidenceFailure>,
    context: Context.Context<never>,
    annotations: Record<string, string>,
  ): Promise<Collection> {
    return Option.match(MutableHashMap.get(this.#inFlight, key), {
      onNone: () => this.#lead(key, load, context, annotations),
      onSome: (current) => this.#join(current, context, annotations),
    });
  }

  // A joiner waits on the shared collection and links to its root whether that collection resolves or rejects.
  #join(
    flight: InFlightValue,
    context: Context.Context<never>,
    annotations: Record<string, string>,
  ): Promise<Collection> {
    return runCollectionPromise(
      awaitCollectionPromise(() => flight.pending).pipe(
        Effect.ensuring(linkSharedCollection(context, annotations, flight, 'joined')),
      ),
    );
  }

  // The initiator owns the in-flight entry and removes it only after the shared collection settles.
  #lead(
    key: string,
    load: Effect.Effect<Collection, PackageEvidenceFailure>,
    context: Context.Context<never>,
    annotations: Record<string, string>,
  ): Promise<Collection> {
    return runCollectionPromise(
      Effect.gen({ self: this }, function* () {
        const flight = yield* Effect.try({
          try: () => startSharedCollection(load, context, responseAdmission),
          catch: (cause) => new Cause.UnknownError(cause),
        });

        MutableHashMap.set(this.#inFlight, key, flight);

        return yield* awaitCollectionPromise(() => flight.pending).pipe(
          Effect.ensuring(
            Effect.gen({ self: this }, function* () {
              yield* linkSharedCollection(context, annotations, flight);

              if (Option.exists(MutableHashMap.get(this.#inFlight, key), (current) => current === flight))
                MutableHashMap.remove(this.#inFlight, key);
            }),
          ),
        );
      }),
    );
  }
}

function validateEvidenceHeaders(request: Request): Response | null {
  const contentType = Option.fromNullishOr(request.headers.get('content-type'));

  if (Option.exists(contentType, rejectsContentType)) {
    return jsonError('Expected JSON request', 415);
  }

  // Effect's Number constructor is globalThis.Number, retaining missing and nondecimal header coercion.
  return declaredLengthResponse(Option.some(Number.Number(request.headers.get('content-length'))));
}

async function readEvidenceInput(request: Request): Promise<EvidenceRequest | Response> {
  return Effect.runPromise(
    Effect.gen(function* () {
      // Workerd owns text decoding and UTF-8 encoding; retain their native receivers and order.
      const body = yield* Effect.tryPromise({ try: () => request.text(), catch: (cause) => cause });

      const byteLength = yield* Effect.try({
        try: () => textEncoder.encode(body).byteLength,
        catch: (cause) => cause,
      });

      if (Number.isGreaterThan(byteLength, MAX_REQUEST_BYTES)) return jsonError('Request is too large', 413);

      return yield* decodeEvidenceRequest(body);
    }).pipe(invalidEvidenceResponse),
  );
}

async function readMetadataInput(request: Request) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const body = yield* Effect.tryPromise({ try: () => request.text(), catch: (cause) => cause });

      const byteLength = yield* Effect.try({
        try: () => textEncoder.encode(body).byteLength,
        catch: (cause) => cause,
      });

      if (Number.isGreaterThan(byteLength, MAX_REQUEST_BYTES)) return jsonError('Request is too large', 413);

      return yield* decodeMetadataRequest(body);
    }).pipe(invalidMetadataResponse),
  );
}

async function readPublicationInput(request: Request) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const body = yield* Effect.tryPromise({ try: () => request.text(), catch: (cause) => cause });
      const byteLength = yield* Effect.try({ try: () => textEncoder.encode(body).byteLength, catch: (cause) => cause });

      if (Number.isGreaterThan(byteLength, MAX_REQUEST_BYTES)) return jsonError('Request is too large', 413);

      return yield* decodePublicationRequest(body);
    }).pipe(invalidEvidenceResponse),
  );
}

// Explicit shapes keep an unset exporter endpoint absent rather than present with an undefined value.
function telemetryConfig(env: EvidenceEnv) {
  const headers = decodeTelemetryHeaders(env.OTEL_EXPORTER_OTLP_HEADERS);

  return Match.value(env).pipe(
    Match.when(hasTelemetryEndpoint, (configured) => ({
      serviceName: 'can-i-update-evidence',
      // Retain the second property read on the configured branch, including accessor behavior.
      endpoint: configured.OTEL_EXPORTER_OTLP_ENDPOINT,
      headers,
    })),
    Match.orElse(() => ({ serviceName: 'can-i-update-evidence', headers })),
  );
}

// Emits one root diagnostic for a storage failure that happened before any request existed; it never rejects.
function reportStorageInitializeFailure(
  cause: unknown,
  env: EvidenceEnv,
  waitUntil: (promise: Promise<unknown>) => void,
): void {
  const program = Effect.logError('evidence.storage.failed').pipe(
    Effect.annotateLogs({ operation: 'initialize', outcome: 'failure', reason: evidenceFailureReason(cause) }),
  );

  // Evaluate the telemetry adapter first so synchronous setup failures keep their existing boundary.
  const pending = runWithTelemetry(program, telemetryConfig(env), waitUntil);
  Effect.runCallback(Effect.tryPromise(() => pending).pipe(Effect.ignore));
}

const backendError = Match.type<unknown>().pipe(
  Match.when(
    (cause: unknown) => cause instanceof ArchiveCapacityError || cause instanceof ResponseCapacityError,
    () =>
      new Response(JSON.stringify({ error: 'Evidence temporarily unavailable' }), {
        status: 503,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'retry-after': '1',
        },
      }),
  ),
  Match.orElse(() => jsonError('Evidence service unavailable', 503)),
);

export default {
  fetch: () => new Response('Not Found', { status: 404 }),
};
