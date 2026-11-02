import type { RateLimit } from '@cloudflare/workers-types';
import { Cause, Effect, Exit, Match, Option, Predicate } from 'effect';
import { Hex } from 'effect/encoding';
import { createError, setResponseHeader, type H3Event } from 'h3';

import type { RateLimitCaller, RateLimitResponse } from '#shared/request/rateLimit.defs';

// One incoming platform request can trigger multiple SSR-local fetches. This memoizes admission, not counters.
const admissions = new WeakMap<Request, Promise<RateLimitCaller>>();

const textEncoder = new TextEncoder();

const requestLimitStatusMessage = Match.type<RateLimitResponse['code']>().pipe(
  Match.when('generation-rate-limited', () => 'New AI briefing limit reached'),
  Match.orElse(() => 'Request limit reached. Wait about a minute, then retry.'),
);

const trustedAddressOrUnidentified = Option.getOrElse(() => 'unidentified');

export const rateLimitError = (event: H3Event, code: RateLimitResponse['code']) => {
  setResponseHeader(event, 'Retry-After', '60');
  setResponseHeader(event, 'Cache-Control', 'no-store');

  return createError({
    statusCode: 429,
    statusMessage: requestLimitStatusMessage(code),
    data: { code, retryAfter: 60 } satisfies RateLimitResponse,
  });
};

const protectionUnavailable = Effect.try(() => {
  throw createError({ statusCode: 503, statusMessage: 'Request protection unavailable' });
});

const unwrapNativeFailure = Effect.mapError((failure: Cause.UnknownError) => failure.cause);

// Native await skips own `then` on same-realm SDK Promises. The callback completes in that
// continuation, with raw failures wrapped exactly once for Effect's concrete failure channel.
const digestAddress = (address: string): Effect.Effect<ArrayBuffer, Cause.UnknownError> =>
  Effect.callback((resume) => {
    void (async () => {
      try {
        resume(Effect.succeed(await crypto.subtle.digest('SHA-256', textEncoder.encode(address))));
      } catch (cause) {
        resume(Effect.fail(new Cause.UnknownError(cause)));
      }
    })();
  });

const limiterAllowance = (limiter: RateLimit, caller: RateLimitCaller): Effect.Effect<boolean, Cause.UnknownError> =>
  Effect.callback<boolean, Cause.UnknownError>((resume) => {
    void (async () => {
      try {
        // Invocation, native await and the success getter share the original fixed-503 failure region.
        const { success } = await limiter.limit(caller);
        resume(Effect.succeed(success));
      } catch {
        resume(protectionUnavailable);
      }
    })();
  });

const admissionProgram = Effect.fnUntraced(function* (event: H3Event) {
  const limiter = yield* Effect.try(() => event.context.cloudflare?.env?.PUBLIC_RATE_LIMITER);

  if (Predicate.isUndefined(limiter)) return yield* protectionUnavailable;

  // Only Nitro's original platform request is authoritative. Never read X-Forwarded-For, query/body identity,
  // or headers on an SSR-local subrequest. Cloudflare overwrites CF-Connecting-IP at public ingress.
  // Missing metadata (including Node development) shares a bucket instead of allowing caller-selected keys.
  const address = yield* Effect.try(() =>
    trustedAddressOrUnidentified(
      Option.fromNullishOr(event.context.cloudflare?.request?.headers.get('cf-connecting-ip')),
    ),
  );

  const digest = yield* digestAddress(address);
  const caller = yield* Effect.try(() => ({ key: Hex.encode(new Uint8Array(digest)) }));
  const success = yield* limiterAllowance(limiter, caller);

  // Refusal effects stay lazy and outside the limiter catch, including response header faults.
  if (!Predicate.isTruthy(success)) {
    return yield* Effect.try(() => {
      throw rateLimitError(event, 'request-rate-limited');
    });
  }

  return caller;
}, unwrapNativeFailure);

const admit = (event: H3Event): Promise<RateLimitCaller> => {
  const { promise, resolve, reject } = Promise.withResolvers<RateLimitCaller>();
  // No runPromise completion continuation; unwrap typed failures once, preserving even native UnknownError identity.
  Effect.runCallback(admissionProgram(event), {
    onExit: (exit) => Exit.match(exit, { onSuccess: resolve, onFailure: (cause) => reject(Cause.squash(cause)) }),
  });

  return promise;
};

// Keep the original Request weakly held and store admit's exact native Promise, including rejections.
// Effect.runPromise/caching would add Promise assimilation/scheduling and change own `then` reads.
// Native await also owns limiter thenables and the digest rejection outside the limiter catch.
export const admitPublicRequest = async (event: H3Event): Promise<RateLimitCaller> => {
  const original = event.context.cloudflare?.request;
  let admission = Predicate.isUndefined(original) ? undefined : admissions.get(original);

  if (Predicate.isUndefined(admission)) {
    admission = admit(event);

    if (Predicate.isNotUndefined(original)) admissions.set(original, admission);
  }

  const caller = await admission;
  event.context.rateLimitCaller = caller;

  return caller;
};
