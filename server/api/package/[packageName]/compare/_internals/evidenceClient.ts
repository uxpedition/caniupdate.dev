import { Array, Cause, Effect, Exit, Match, Number as EffectNumber, Option, Schema } from 'effect';

import {
  BRIEFING_EVIDENCE_MAX_BYTES,
  BriefingEvidenceSchema,
  type BriefingEvidence,
} from '#shared/comparison/briefing/briefing.defs';
import {
  PackageMeasurementsResponseSchema,
  type PackageMeasurementsResponse,
} from '#shared/comparison/comparison.defs';
import {
  EVIDENCE_CACHE_ONLY_HEADER,
  EVIDENCE_CACHE_ONLY_VALUE,
  type PackageEvidenceBodyReader,
  type PackageEvidenceNamespace,
  type PackageEvidenceResponse,
  type PackageEvidenceResponseBody,
} from '#shared/comparison/evidence/packageEvidence.defs';
import { isExactSemver } from '#shared/comparison/package/compareSemver';
import {
  PackageNameSchema,
  ParsedPackageMetadataSchema,
  type ParsedPackageMetadata,
} from '#shared/comparison/package/package.defs';
import {
  PackagePublicationTimesRequestSchema,
  PackagePublicationTimesResponseSchema,
  type PackagePublicationTimesRequest,
  type PackagePublicationTimesResponse,
} from '#shared/comparison/package/publicationTimes.defs';
import { formatTraceparent } from '#shared/telemetry/traceContext.defs';
import type { TraceContext } from '#shared/telemetry/traceContext.defs';

const VERSION_MAX_LENGTH = 256;

const VersionSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(VERSION_MAX_LENGTH));

const EvidenceRequestSchema = Schema.Struct({
  packageName: PackageNameSchema,
  from: VersionSchema,
  to: VersionSchema,
});

export type PackageEvidenceRequest = typeof EvidenceRequestSchema.Type;

export type PackageEvidencePath = 'measurements' | 'briefing-evidence' | 'publication-times';

export type PackageEvidenceClientFailureReason = 'binding-unavailable' | 'transport' | 'upstream' | 'protocol';

/** Internal failure categories stay available to handlers; every category has the same sanitized public message. */
export class PackageEvidenceClientError extends Error {
  readonly code = 'PACKAGE_EVIDENCE_UNAVAILABLE';

  constructor(
    readonly reason: PackageEvidenceClientFailureReason,
    readonly statusCode?: number,
  ) {
    super('Package evidence service unavailable');
    this.name = 'PackageEvidenceClientError';
  }
}

/** A cache-only lookup could not reconstruct the result. This is not a provider or storage failure. */
export class PackageEvidenceCacheMiss extends Error {}

const decodeEvidenceRequestValue = Schema.decodeUnknownEffect(EvidenceRequestSchema);

const decodePackageName = Schema.decodeUnknownEffect(PackageNameSchema);

const decodeMetadata = Schema.decodeUnknownEffect(Schema.fromJsonString(ParsedPackageMetadataSchema));

const decodeEvidenceRequest = Effect.fnUntraced(
  function* (value: PackageEvidenceRequest) {
    return yield* decodeEvidenceRequestValue(value, { errors: 'all' });
  },
  Effect.catchCause(() => Effect.fail(new PackageEvidenceClientError('protocol'))),
);

export const decodePackageEvidenceRequest = (value: PackageEvidenceRequest): PackageEvidenceRequest =>
  Effect.runSync(decodeEvidenceRequest(value));

const decodePublicationRequest = Schema.decodeUnknownEffect(PackagePublicationTimesRequestSchema, {
  errors: 'all',
  onExcessProperty: 'error',
});

const decodePublicationResponse = Schema.decodeEffect(Schema.fromJsonString(PackagePublicationTimesResponseSchema), {
  errors: 'all',
  onExcessProperty: 'error',
});

const decodeBriefingEvidence = Schema.decodeEffect(Schema.fromJsonString(BriefingEvidenceSchema), { errors: 'all' });

// Excess keys fail: the compact tarball summary must not carry per-file or changelog inventory.
const decodeMeasurements = Schema.decodeEffect(Schema.fromJsonString(PackageMeasurementsResponseSchema), {
  errors: 'all',
  onExcessProperty: 'error',
});

const ignoreCancellationFailure = Effect.catch(() => Effect.void);

const mapProtocolFailure = Effect.mapError(() => new PackageEvidenceClientError('protocol'));

const classifyComparisonFailure = Effect.catchCause((cause) => {
  const error = Cause.squash(cause);

  return Effect.fail(
    error instanceof PackageEvidenceClientError || error instanceof PackageEvidenceCacheMiss
      ? error
      : new PackageEvidenceClientError('transport'),
  );
});

const classifyMetadataFailure = Effect.catchCause((cause) => {
  const error = Cause.squash(cause);

  return Effect.fail(error instanceof PackageEvidenceClientError ? error : new PackageEvidenceClientError('protocol'));
});

// Web Streams methods require their original receiver; these adapters keep native calls at that boundary.
const cancelBody = (response: PackageEvidenceResponse) =>
  Effect.tryPromise({
    try: async () => await response.body?.cancel(),
    catch: () => undefined,
  }).pipe(ignoreCancellationFailure);

const hasAcceptableContentLength = (response: PackageEvidenceResponse, maxBytes: number) =>
  Effect.sync(() => response.headers.get('content-length')).pipe(
    Effect.map((declaredLength) =>
      Option.match(Option.fromNullishOr(declaredLength), {
        onNone: () => true,
        onSome: (value) => {
          const length = Number(value);

          return Number.isFinite(length) && EffectNumber.between(length, { minimum: 0, maximum: maxBytes });
        },
      }),
    ),
  );

const decodeBodyChunk = Schema.decodeUnknownEffect(Schema.Uint8Array);

const readBodyChunk = Effect.fnUntraced(function* (reader: PackageEvidenceBodyReader) {
  const result = yield* Effect.tryPromise({
    try: () => reader.read(),
    catch: () => new PackageEvidenceClientError('transport'),
  });

  if (result.done) return undefined;

  return yield* decodeBodyChunk(result.value).pipe(mapProtocolFailure);
});

const cancelReader = (reader: PackageEvidenceBodyReader) =>
  Effect.tryPromise({
    try: () => reader.cancel(),
    catch: () => undefined,
  }).pipe(ignoreCancellationFailure);

const joinChunks = (chunks: readonly Uint8Array[], total: number): Uint8Array => {
  // Typed-array allocation/copy is native; the fold retains borrowed chunks and writes each once.
  const bytes = new Uint8Array(total);

  Array.reduce(chunks, 0, (offset, chunk) => {
    bytes.set(chunk, offset);

    return offset + chunk.byteLength;
  });

  return bytes;
};

const readResponseBody = Effect.fnUntraced(function* (body: PackageEvidenceResponseBody, maxBytes?: number) {
  const reader = yield* Effect.sync(() => body.getReader());
  const chunks: Uint8Array[] = [];
  let total = 0;
  let done = false;

  const exit = yield* Effect.whileLoop({
    while: () => !done,
    body: () =>
      Effect.gen(function* () {
        const chunk = yield* readBodyChunk(reader);

        if (chunk === undefined) {
          done = true;

          return;
        }

        total += chunk.byteLength;

        if (maxBytes !== undefined && total > maxBytes) {
          return yield* Effect.fail(new PackageEvidenceClientError('protocol'));
        }

        // This run owns the builder, not the borrowed byte payloads.
        chunks.push(chunk);
      }),
    step: () => {},
  }).pipe(
    Effect.map(() => joinChunks(chunks, total)),
    Effect.exit,
  );

  if (Exit.isFailure(exit)) yield* cancelReader(reader);

  // Unlike a merging finalizer, a release fault must replace an earlier read/protocol failure.
  yield* Effect.sync(() => reader.releaseLock());

  return yield* exit;
});

const readTextEffect = Effect.fnUntraced(function* (response: PackageEvidenceResponse, maxBytes?: number) {
  if (maxBytes !== undefined && !(yield* hasAcceptableContentLength(response, maxBytes))) {
    yield* cancelBody(response);

    return yield* Effect.fail(new PackageEvidenceClientError('protocol'));
  }

  const body = response.body;

  if (body === null) return yield* Effect.fail(new PackageEvidenceClientError('protocol'));

  const bytes = yield* readResponseBody(body, maxBytes);

  // Default Web TextDecoder replacement/BOM handling is the response-text integration contract.
  return new TextDecoder().decode(bytes);
});

type EvidenceRequestHeaders = {
  'content-type': 'application/json';
  accept: 'application/json';
  traceparent?: string;
  [EVIDENCE_CACHE_ONLY_HEADER]?: typeof EVIDENCE_CACHE_ONLY_VALUE;
};

const evidenceRequestHeaders = (traceContext: TraceContext | undefined, cacheOnly: boolean): EvidenceRequestHeaders => {
  const headers: EvidenceRequestHeaders = { 'content-type': 'application/json', accept: 'application/json' };

  if (traceContext !== undefined) headers.traceparent = formatTraceparent(traceContext);

  if (cacheOnly) headers[EVIDENCE_CACHE_ONLY_HEADER] = EVIDENCE_CACHE_ONLY_VALUE;

  return headers;
};

const requestEvidence = Effect.fnUntraced(function* (
  namespace: PackageEvidenceNamespace | undefined,
  path: PackageEvidencePath,
  rawRequest: PackageEvidenceRequest,
  traceContext?: TraceContext,
  cacheOnly?: boolean,
) {
  const request =
    path === 'publication-times'
      ? yield* decodePublicationRequest(rawRequest).pipe(mapProtocolFailure)
      : yield* decodeEvidenceRequest(rawRequest);

  if (namespace === undefined) return yield* Effect.fail(new PackageEvidenceClientError('binding-unavailable'));

  return yield* Effect.gen(function* () {
    // Namespace and fetch methods retain their platform receivers.
    const objectId = yield* Effect.sync(() => namespace.idFromName(request.packageName));
    const object = yield* Effect.sync(() => namespace.get(objectId));
    const headers = evidenceRequestHeaders(traceContext, cacheOnly === true);

    const response = yield* Effect.tryPromise({
      try: () =>
        object.fetch(`https://package-evidence/${path}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(request),
        }),
      catch: (error) => error,
    });

    if (cacheOnly && response.status === 204) return yield* Effect.fail(new PackageEvidenceCacheMiss());

    if (!response.ok) {
      yield* cancelBody(response);

      return yield* Effect.fail(new PackageEvidenceClientError('upstream', response.status));
    }

    const maxBytes = Match.value(path).pipe(
      Match.when('briefing-evidence', () => BRIEFING_EVIDENCE_MAX_BYTES),
      Match.when('publication-times', () => 16 * 1024),
      Match.orElse(() => undefined),
    );

    const text = yield* readTextEffect(response, maxBytes);

    return { request, text };
  }).pipe(classifyComparisonFailure);
});

// Effect 4 runPromise rejects with the original failure/defect, preserving the public Promise error contract.
export function getPackageMeasurements(
  namespace: PackageEvidenceNamespace | undefined,
  request: PackageEvidenceRequest,
  traceContext?: TraceContext,
  cacheOnly = false,
): Promise<PackageMeasurementsResponse> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const { request: decodedRequest, text } = yield* requestEvidence(
        namespace,
        'measurements',
        request,
        traceContext,
        cacheOnly,
      );

      const measurements = yield* decodeMeasurements(text).pipe(mapProtocolFailure);

      if (measurements.packageName !== decodedRequest.packageName) {
        return yield* Effect.fail(new PackageEvidenceClientError('protocol'));
      }

      if (isExactSemver(decodedRequest.from) && measurements.from.version !== decodedRequest.from) {
        return yield* Effect.fail(new PackageEvidenceClientError('protocol'));
      }

      if (isExactSemver(decodedRequest.to) && measurements.to.version !== decodedRequest.to) {
        return yield* Effect.fail(new PackageEvidenceClientError('protocol'));
      }

      return measurements;
    }),
  );
}

export function getBriefingEvidence(
  namespace: PackageEvidenceNamespace | undefined,
  request: PackageEvidenceRequest,
  traceContext?: TraceContext,
  cacheOnly = false,
): Promise<BriefingEvidence> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const { text } = yield* requestEvidence(namespace, 'briefing-evidence', request, traceContext, cacheOnly);

      const evidence = yield* decodeBriefingEvidence(text).pipe(mapProtocolFailure);

      // Briefing identity intentionally uses the original selectors, not the decoded request.
      if (evidence.packageName !== request.packageName) {
        return yield* Effect.fail(new PackageEvidenceClientError('protocol'));
      }

      if (isExactSemver(request.from) && evidence.from !== request.from) {
        return yield* Effect.fail(new PackageEvidenceClientError('protocol'));
      }

      if (isExactSemver(request.to) && evidence.to !== request.to) {
        return yield* Effect.fail(new PackageEvidenceClientError('protocol'));
      }

      return evidence;
    }),
  );
}

export function getPackagePublicationTimes(
  namespace: PackageEvidenceNamespace | undefined,
  request: PackagePublicationTimesRequest,
  traceContext?: TraceContext,
): Promise<PackagePublicationTimesResponse> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const { request: decodedRequest, text } = yield* requestEvidence(
        namespace,
        'publication-times',
        request,
        traceContext,
      );

      const result = yield* decodePublicationResponse(text).pipe(mapProtocolFailure);

      if (
        result.packageName !== decodedRequest.packageName ||
        result.from.version !== decodedRequest.from ||
        result.to.version !== decodedRequest.to
      ) {
        return yield* Effect.fail(new PackageEvidenceClientError('protocol'));
      }

      return result;
    }),
  );
}

export function getPackageMetadata(
  namespace: PackageEvidenceNamespace | undefined,
  packageName: string,
): Promise<ParsedPackageMetadata> {
  return Effect.runPromise(
    Effect.gen(function* () {
      // Keep raw schema rejection before binding selection and outside the protocol catch.
      // Validation does not replace the original package name used for routing and identity.
      yield* decodePackageName(packageName);

      if (namespace === undefined) return yield* Effect.fail(new PackageEvidenceClientError('binding-unavailable'));

      return yield* Effect.gen(function* () {
        const object = yield* Effect.sync(() => namespace.get(namespace.idFromName(packageName)));

        const response = yield* Effect.tryPromise({
          try: () =>
            object.fetch('https://package-evidence/metadata', {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ packageName }),
            }),
          catch: (error) => error,
        });

        if (!response.ok) {
          yield* cancelBody(response);

          return yield* Effect.fail(new PackageEvidenceClientError('upstream', response.status));
        }

        const text = yield* readTextEffect(response);
        const metadata = yield* decodeMetadata(text);

        if (metadata.name !== packageName) return yield* Effect.fail(new PackageEvidenceClientError('protocol'));

        return metadata;
      }).pipe(classifyMetadataFailure);
    }),
  );
}
