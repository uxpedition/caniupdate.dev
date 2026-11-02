import type { QueryClient } from '@tanstack/vue-query';
import { Effect, Match, Schema } from 'effect';

import type { PackageComparisonQueryOptions } from './packageComparisonQueryOptions';

const isIdentityOrAdmissionError = Schema.is(Schema.Struct({ statusCode: Schema.Literals([400, 404, 429]) }));

const declarationFailureStatus = Match.type<unknown>().pipe(
  Match.when(isIdentityOrAdmissionError, (cause) => cause.statusCode),
  Match.orElse((): 503 => 503),
);

const removeUnsuccessfulDeclarations = Effect.fnUntraced(function* (
  queryClient: QueryClient,
  declarationsOptions: PackageComparisonQueryOptions,
) {
  const state = yield* Effect.sync(() => queryClient.getQueryState(declarationsOptions.queryKey));

  if (state?.status !== 'success') {
    yield* Effect.sync(() => queryClient.removeQueries({ queryKey: declarationsOptions.queryKey }));
  }
});

/** Failed server queries are removed so the browser can recover rather than hydrate an error. */
export const prefetchDeclarations = async (
  queryClient: QueryClient,
  declarationsOptions: PackageComparisonQueryOptions,
): Promise<400 | 404 | 429 | 503 | undefined> => {
  let failureStatus: 400 | 404 | 429 | 503 | undefined;

  // Keep Vue Query's native catch/await phases: invocation and later cache failures are not request rejections.
  await queryClient.query(declarationsOptions).catch((cause: unknown) => {
    failureStatus = declarationFailureStatus(cause);
  });

  Effect.runSync(removeUnsuccessfulDeclarations(queryClient, declarationsOptions));

  return failureStatus;
};
