import { Cause, DateTime, Duration, Effect, Match, Result, type Schema } from 'effect';
import { HttpClientError } from 'effect/http';

import type { PackageBundleSize } from '../../../shared/comparison/evidence/bundlephobia.defs';
import { telemetryDecimal } from '../../../shared/telemetry/telemetryFields';
import { bundlephobiaSizeUrl, getBundlephobiaSize } from '../../httpDependencies/bundlephobia/client';

const httpFailure = Match.type<HttpClientError.HttpClientErrorReason>().pipe(
  Match.tag('StatusCodeError', ({ response }) => ({
    reason: 'upstream',
    providerStatus: telemetryDecimal(response.status),
  })),
  Match.tag('DecodeError', 'EmptyBodyError', () => ({ reason: 'invalid-response' })),
  Match.tag('TransportError', () => ({ reason: 'transport' })),
  Match.tag('EncodeError', 'InvalidUrlError', () => ({ reason: 'invalid-input' })),
  Match.exhaustive,
);

const bundleFailure = Match.type<Cause.TimeoutError | HttpClientError.HttpClientError | Schema.SchemaError>().pipe(
  Match.when(Cause.isTimeoutError, () => ({ reason: 'timeout' })),
  Match.when(HttpClientError.isHttpClientError, ({ reason }) => httpFailure(reason)),
  Match.orElse(() => ({ reason: 'invalid-response' })),
);

export const getVersionBundleSize = Effect.fn('Bundlephobia.getVersionBundleSize')(function* (
  packageName: string,
  version: string,
) {
  const source = { provider: 'bundlephobia' as const, url: bundlephobiaSizeUrl(packageName, version) };

  const [duration, result] = yield* getBundlephobiaSize(packageName, version).pipe(
    Effect.mapError(bundleFailure),
    Effect.filterOrFail(
      (build) => build.name === packageName && build.version === version,
      () => ({ reason: 'protocol' }),
    ),
    Effect.result,
    Effect.timed,
  );

  const fields = { provider: 'bundle', durationMs: telemetryDecimal(Duration.toMillis(duration)) };

  if (Result.isFailure(result)) {
    yield* Effect.logWarning('evidence.provider.completed').pipe(
      Effect.annotateLogs({ ...fields, outcome: 'unavailable', ...result.failure }),
    );

    return { ...source, status: 'unavailable', size: null, gzip: null } satisfies PackageBundleSize;
  }

  yield* Effect.logInfo('evidence.provider.completed').pipe(Effect.annotateLogs({ ...fields, outcome: 'available' }));

  return {
    ...source,
    ...result.success,
    status: 'available',
    retrievedAt: DateTime.formatIso(yield* DateTime.now),
  } satisfies PackageBundleSize;
});

/** Bundle evidence for both versions, fetched concurrently; failures resolve to `unavailable` evidence. */
export const getPackageBundleSize = (packageName: string, fromVersion: string, toVersion: string) =>
  Effect.all(
    {
      from: getVersionBundleSize(packageName, fromVersion),
      to: getVersionBundleSize(packageName, toVersion),
    },
    { concurrency: 2 },
  );
