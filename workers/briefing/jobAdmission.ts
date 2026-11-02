import type { RateLimit } from '@cloudflare/workers-types';
import { Cause, Effect, Exit, Result } from 'effect';

import { decodeRateLimitCaller, type RateLimitCaller } from '../../shared/request/rateLimit.defs';
import { BriefingSubmissionError } from './jobState';

const submissionCallerOrThrow = Result.getOrThrowWith(() => new BriefingSubmissionError('invalid-response'));

export const decodeSubmissionCaller = (caller: RateLimitCaller): RateLimitCaller =>
  Result.try(() => decodeRateLimitCaller(caller)).pipe(submissionCallerOrThrow);

/** Called only by the job acceptance lock, after stored/pending reuse. Never persist the caller. */
export const checkGenerationAllowance = (limiter: RateLimit, caller: RateLimitCaller): Promise<void> => {
  // workers-types 5.20260925.1 RateLimit.limit returns a native Promise. Unlike tryPromise's
  // direct .then call, await preserves SDK Promise/thenable observation and reads success inside the provider boundary.
  const allowance = Effect.callback<boolean, BriefingSubmissionError>((resume) => {
    void (async () => {
      try {
        const { success } = await limiter.limit(caller);
        resume(Effect.succeed(success));
      } catch {
        resume(Effect.fail(new BriefingSubmissionError('provider-error')));
      }
    })();
  });

  const program = Effect.gen(function* () {
    const success = yield* allowance;

    if (!success) return yield* Effect.fail(new BriefingSubmissionError('generation-rate-limited'));
  });

  const { promise, resolve, reject } = Promise.withResolvers<void>();
  // Complete at the native await continuation, without runPromise's extra completion continuation.
  Effect.runCallback(program, {
    onExit: (exit) => Exit.match(exit, { onSuccess: resolve, onFailure: (cause) => reject(Cause.squash(cause)) }),
  });

  return promise;
};
