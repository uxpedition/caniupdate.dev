import { Effect, Match } from 'effect';
import { createError, defineEventHandler } from 'h3';

import { getPackageMeasurements, PackageEvidenceClientError } from '../_internals/evidenceClient';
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
export default defineEventHandler((event) =>
  runComparisonRequest(event, 'measurements', (request) =>
    tracedEvidenceRequest('measurements', (context) =>
      getPackageMeasurements(event.context.cloudflare?.env?.PACKAGE_EVIDENCE, request, context),
    ).pipe(mapMeasurementFailure),
  ),
);
