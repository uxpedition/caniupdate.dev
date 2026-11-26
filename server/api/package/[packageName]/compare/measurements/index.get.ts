import { Effect, Match } from 'effect';
import { createError, defineEventHandler, getRequestHeader } from 'h3';

import {
  EVIDENCE_CACHE_ONLY_HEADER,
  EVIDENCE_CACHE_ONLY_VALUE,
} from '#shared/comparison/evidence/packageEvidence.defs';

import {
  getPackageMeasurements,
  PackageEvidenceCacheMiss,
  PackageEvidenceClientError,
} from '../_internals/evidenceClient';
import { runComparisonRequest, tracedEvidenceRequest } from '../_internals/telemetry';

const measurementFailure = Match.type<unknown>().pipe(
  Match.when(
    (cause: unknown): cause is PackageEvidenceClientError => cause instanceof PackageEvidenceClientError,
    () => createError({ statusCode: 503, statusMessage: 'Evidence service unavailable' }),
  ),
  Match.orElse((cause) => cause),
);

const mapMeasurementFailure = Effect.mapError(measurementFailure);

// Provider/archive work remains owned by the evidence object; diagnostics never add a Nuxt fallback.
export default defineEventHandler((event) => {
  const cacheOnly = getRequestHeader(event, EVIDENCE_CACHE_ONLY_HEADER) === EVIDENCE_CACHE_ONLY_VALUE;

  return runComparisonRequest(event, 'measurements', (request) =>
    tracedEvidenceRequest('measurements', (context) =>
      getPackageMeasurements(event.context.cloudflare?.env?.PACKAGE_EVIDENCE, request, context, cacheOnly),
    ).pipe(
      Effect.catchIf(
        (cause) => cause instanceof PackageEvidenceCacheMiss,
        () => Effect.sync(() => new Response(null, { status: 204 })),
      ),
      mapMeasurementFailure,
    ),
  );
});
