import { Cause, Effect, Exit } from 'effect';

import type { BriefingSubmissionError } from './jobState';

export type JobFailure = Cause.UnknownError | BriefingSubmissionError;

// Match the accepted collection bridge: unwrap only typed adapter failures, never defects.
// A native UnknownError rejection is wrapped once here and leaves with its original identity.
const unwrapNativeFailure = Effect.mapError((failure: JobFailure) =>
  Cause.isUnknownError(failure) ? failure.cause : failure,
);

// Native await ignores own then accessors on same-realm Promises and preserves SDK
// getter/receiver/continuation phases; pinned tryPromise invokes .then directly.
export const awaitJobPromise = <A>(evaluate: () => Promise<A>): Effect.Effect<A, Cause.UnknownError> =>
  Effect.callback((resume) => {
    void (async () => {
      try {
        resume(Effect.succeed(await evaluate()));
      } catch (cause) {
        resume(Effect.fail(new Cause.UnknownError(cause)));
      }
    })();
  });

// Resolve in the existing native continuation rather than adding runPromise's
// completion continuation or exposing FiberFailure to Worker RPC/callback callers.
export const runJobPromise = <A>(program: Effect.Effect<A, JobFailure>): Promise<A> => {
  const { promise, resolve, reject } = Promise.withResolvers<A>();
  Effect.runCallback(unwrapNativeFailure(program), {
    onExit: (exit) => Exit.match(exit, { onSuccess: resolve, onFailure: (cause) => reject(Cause.squash(cause)) }),
  });

  return promise;
};
