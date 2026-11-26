import type * as Cloudflare from '@cloudflare/workers-types';
import { Cause, Effect, String } from 'effect';
import { HttpClient } from 'effect/http';

import { buildBriefingEvidence } from '../../../server/comparison/briefing/evidence/build';
import { getComparisonFacts, getComparisonMeasurements } from '../../../server/comparison/collect';
import { EvidenceCacheMiss, type PackageEvidenceFailure } from '../../../server/comparison/evidence/errors';
import type { ComparisonEvidenceServices } from '../../../server/comparison/evidence/services';
import { comparisonTelemetryAttributes } from '../../../shared/telemetry/telemetryComparison';
import type { EvidenceRequest } from '../index';
import type { SqlEvidenceCache } from '../store';
import type { Collection } from './collectionLifecycle';
import { jsonError } from './requestErrors';

type Response = Cloudflare.Response;

declare const Response: typeof Cloudflare.Response;

// A future collector branch that bypasses the cache must still never reach a provider.
const cacheOnlyHttpClient = HttpClient.make(() =>
  Effect.die(new Error('Cache-only evidence attempted a provider request')),
);

export function cacheOnlyResponse(
  path: string,
  input: EvidenceRequest,
  identity: Record<string, string>,
  cache: SqlEvidenceCache | undefined,
): Effect.Effect<Response, Cause.UnknownError> {
  return Effect.gen(function* () {
    if (cache === undefined) return jsonError('Evidence storage unavailable', 503);

    const services: ComparisonEvidenceServices = { cache: cache.cacheOnly, cacheOnly: true };

    const load: Effect.Effect<Collection, PackageEvidenceFailure, HttpClient.HttpClient> = String.Equivalence(
      path,
      '/measurements',
    )
      ? getComparisonMeasurements(input.packageName, input.from, input.to, services)
      : getComparisonFacts(input.packageName, input.from, input.to, services).pipe(
          Effect.map((facts) => buildBriefingEvidence(facts)),
        );

    const result = yield* load.pipe(
      Effect.provideService(HttpClient.HttpClient, cacheOnlyHttpClient),
      Effect.map((value) => ({ found: true as const, value })),
      Effect.catchIf(
        (error) => error instanceof EvidenceCacheMiss,
        () => Effect.succeed({ found: false as const }),
      ),
      Effect.mapError((cause) => new Cause.UnknownError(cause)),
    );

    if (!result.found) return new Response(null, { status: 204 });

    yield* Effect.try(() => Object.assign(identity, comparisonTelemetryAttributes(result.value)));

    return yield* Effect.try(() =>
      Response.json(result.value, { headers: { 'content-type': 'application/json; charset=utf-8' } }),
    );
  });
}
