import { Cause, Effect, Exit } from 'effect';
import { createError, getRequestHeader } from 'h3';
import type { H3Event } from 'h3';

import type { BriefingServiceBinding } from '#shared/cloudflare';
import type { BriefingEvidence } from '#shared/comparison/briefing/briefing.defs';
import { decodeStoredBriefingResult } from '#shared/comparison/briefing/storedBriefing.defs';
import type { StoredBriefingResult } from '#shared/comparison/briefing/storedBriefing.defs';
import {
  EVIDENCE_CACHE_ONLY_HEADER,
  EVIDENCE_CACHE_ONLY_VALUE,
} from '#shared/comparison/evidence/packageEvidence.defs';

import {
  getBriefingEvidence,
  PackageEvidenceCacheMiss,
  PackageEvidenceClientError,
} from '../../_internals/evidenceClient';
import { receiveServiceRpcResult } from './serviceRpc';

type ComparisonIdentity = { readonly packageName: string; readonly from: string; readonly to: string };

const unavailable = () => createError({ statusCode: 503, statusMessage: 'Briefing service unavailable' });

type StoredReadFailure = Cause.UnknownError | ReturnType<typeof unavailable>;

const unwrapNativeFailure = Effect.mapError((failure: StoredReadFailure) =>
  Cause.isUnknownError(failure) ? failure.cause : failure,
);

// Native await, unlike Effect.tryPromise's direct .then call, ignores an own throwing .then
// on a same-realm Promise. Keep the evidence and RPC adapters' existing settlement stages.
function awaitStoredPromise<T>(evaluate: () => Promise<T>): Effect.Effect<T, Cause.UnknownError> {
  return Effect.callback((resume) => {
    void (async () => {
      try {
        resume(Effect.succeed(await evaluate()));
      } catch (cause) {
        resume(Effect.fail(new Cause.UnknownError(cause)));
      }
    })();
  });
}

// Complete the public native Promise at the workflow's completion, without a runPromise continuation.
function runStoredPromise<T>(effect: Effect.Effect<T, StoredReadFailure>): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  Effect.runCallback(unwrapNativeFailure(effect), {
    onExit: (exit) => Exit.match(exit, { onSuccess: resolve, onFailure: (cause) => reject(Cause.squash(cause)) }),
  });

  return promise;
}

const classifyEvidenceFailure = Effect.mapError((failure: Cause.UnknownError) =>
  failure.cause instanceof PackageEvidenceClientError
    ? createError({ statusCode: 503, statusMessage: 'Evidence service unavailable' })
    : failure,
);

const classifyServiceFailure = Effect.mapError(unavailable);

const checkIdentity = (stored: StoredBriefingResult, identity: ComparisonIdentity) =>
  Effect.succeed(stored).pipe(
    Effect.filterOrFail(
      (value) => value.packageName === identity.packageName && value.from === identity.from && value.to === identity.to,
      unavailable,
    ),
  );

const readStoredResult = (service: BriefingServiceBinding, evidence: BriefingEvidence): Promise<StoredBriefingResult> =>
  runStoredPromise(
    // The native RPC adapter owns descriptor copying, disposer precedence, and strict decoding.
    awaitStoredPromise(() => receiveServiceRpcResult(() => service.read(evidence), decodeStoredBriefingResult)).pipe(
      classifyServiceFailure,
    ),
  );

/** Rebuild the exact evidence identity and read only its validated D1 success row. */
export const getStoredBriefing = (
  event: H3Event,
  identity: ComparisonIdentity,
): Promise<StoredBriefingResult | Response> =>
  runStoredPromise(
    Effect.gen(function* () {
      const cacheOnly = getRequestHeader(event, EVIDENCE_CACHE_ONLY_HEADER) === EVIDENCE_CACHE_ONLY_VALUE;

      const evidence = yield* awaitStoredPromise(() =>
        getBriefingEvidence(event.context.cloudflare?.env?.PACKAGE_EVIDENCE, identity, undefined, cacheOnly),
      ).pipe(
        Effect.catchIf(
          (failure) => failure.cause instanceof PackageEvidenceCacheMiss,
          () => Effect.succeed(null),
        ),
        classifyEvidenceFailure,
      );

      if (evidence === null) return yield* Effect.sync(() => new Response(null, { status: 204 }));

      // Nitro's local fetch ignores abort signals; do not start a D1 RPC after the SSR budget.
      const deadline = Number(getRequestHeader(event, 'x-comparison-ssr-deadline'));

      if (Number.isSafeInteger(deadline) && deadline > 0 && Date.now() >= deadline) {
        return yield* Effect.fail(createError({ statusCode: 408, statusMessage: 'SSR prefetch deadline expired' }));
      }

      const service: BriefingServiceBinding | undefined = event.context.cloudflare?.env?.BRIEFING_SERVICE;

      if (service === undefined) return yield* Effect.fail(unavailable());

      const stored = yield* awaitStoredPromise(() => readStoredResult(service, evidence));

      return yield* checkIdentity(stored, identity);
    }),
  );
