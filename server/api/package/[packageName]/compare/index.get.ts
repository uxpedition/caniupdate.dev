import { Effect, Match, Predicate } from 'effect';
import { FetchHttpClient, HttpClient, HttpClientError } from 'effect/http';
import { createError, defineEventHandler } from 'h3';

import { getComparisonDeclarations } from '../../../../comparison/collect';
import { RegistryRequestError } from '../../../../httpDependencies/npm/errors';
import { runComparisonRequest } from './_internals/telemetry';

const isRegistryRequestError = (error: unknown): error is InstanceType<typeof RegistryRequestError> =>
  error instanceof RegistryRequestError;

// Refine the owner, not a captured cause: every later guard must reread the live native property.
const hasHttpCause = (
  error: InstanceType<typeof RegistryRequestError>,
): error is InstanceType<typeof RegistryRequestError> & { readonly cause: HttpClientError.HttpClientError } =>
  HttpClientError.isHttpClientError(error.cause);

const hasStatusCodeReason = (
  error: InstanceType<typeof RegistryRequestError> & { readonly cause: HttpClientError.HttpClientError },
): error is InstanceType<typeof RegistryRequestError> & {
  readonly cause: HttpClientError.HttpClientError & { readonly reason: HttpClientError.StatusCodeError };
} => error.cause.reason instanceof HttpClientError.StatusCodeError;

const isMissingDeclaration = Predicate.compose(
  Predicate.compose(Predicate.compose(isRegistryRequestError, hasHttpCause), hasStatusCodeReason),
  (error) => error.cause.reason.response.status === 404,
);

const declarationFailure = Match.type<boolean>().pipe(
  Match.when(true, () => createError({ statusCode: 404, statusMessage: 'Package or version not found' })),
  Match.orElse(() => createError({ statusCode: 503, statusMessage: 'Package declarations unavailable' })),
);

const mapDeclarationFailure = Effect.mapError((cause: unknown) => declarationFailure(isMissingDeclaration(cause)));

const withoutRegistryTracePropagation = Effect.provideService(HttpClient.TracerPropagationEnabled, false);

const withRegistryHttpClient = Effect.provide(FetchHttpClient.layer);

export default defineEventHandler((event) =>
  runComparisonRequest(event, 'declarations', ({ packageName, from, to }) =>
    getComparisonDeclarations(packageName, from, to).pipe(
      withoutRegistryTracePropagation,
      withRegistryHttpClient,
      mapDeclarationFailure,
    ),
  ),
);
