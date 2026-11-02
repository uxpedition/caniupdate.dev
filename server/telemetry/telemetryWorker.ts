import { Effect, flow, identity, Match, Predicate, Result, Schema, String as Str } from 'effect';

import { decodeTelemetryHeaders } from '#shared/telemetry/telemetryConfig.defs';

import {
  cancelTelemetryBody,
  createTelemetryAdmission,
  handleTelemetryIngress,
  TelemetryIngressError,
  telemetryClientKey,
  type TelemetryAdmission,
  type TelemetryRequest,
} from '../api/telemetry/_internals/ingress';
import type { ServerTelemetryConfig } from './runtimeConfig';

interface WorkerLifetimeContext {
  waitUntil(promise: Promise<unknown>): void;
}

type WorkerTelemetryRoute = 'logs' | 'traces' | 'invalid';

const isTelemetryPrefix = Predicate.or(
  (path: string) => path === '/api/telemetry/v1',
  Str.startsWith('/api/telemetry/v1/'),
);

const classifyTelemetryPath = Match.type<string>().pipe(
  Match.when('/api/telemetry/v1/logs', (): 'logs' => 'logs'),
  Match.when('/api/telemetry/v1/traces', (): 'traces' => 'traces'),
  Match.when(isTelemetryPrefix, (): 'invalid' => 'invalid'),
  Match.orElse(() => undefined),
);

/** Environment-owned telemetry knobs; each stays unknown until its guard or shared header decoder confirms it. */
type TelemetryEnvironment = {
  readonly NUXT_PUBLIC_TELEMETRY_ENABLED?: unknown;
  readonly NUXT_OTEL_ENDPOINT?: unknown;
  readonly NUXT_OTEL_HEADERS?: unknown;
};

const isScalarString = Schema.is(Schema.String);

const isEnabled = Schema.is(Schema.Literal('true'));

const isNonBlankEndpoint = flow(Str.trim, Predicate.not(Str.isEmpty));

const telemetryConfigFromEnvironment = (environment: TelemetryEnvironment): ServerTelemetryConfig => {
  const enabled = isEnabled(environment.NUXT_PUBLIC_TELEMETRY_ENABLED);
  const endpoint = isScalarString(environment.NUXT_OTEL_ENDPOINT) ? environment.NUXT_OTEL_ENDPOINT : '';
  const headers = decodeTelemetryHeaders(environment.NUXT_OTEL_HEADERS);

  return { enabled: enabled && isNonBlankEndpoint(endpoint), endpoint, headers };
};

const telemetryUnavailable = (request: TelemetryRequest): Response => {
  cancelTelemetryBody(request);

  return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
};

const ingressFailureResponse = <TCause>(cause: TCause): Effect.Effect<Response, TCause> =>
  cause instanceof TelemetryIngressError
    ? Effect.succeed(new Response(null, { status: cause.statusCode, headers: { 'cache-control': 'no-store' } }))
    : Effect.fail(cause);

const respondToIngressFailure = Effect.catch(ingressFailureResponse);

const forwardTelemetrySignal = Effect.fnUntraced(function* <
  Environment extends object,
  Context extends WorkerLifetimeContext,
>(
  request: TelemetryRequest,
  signal: Exclude<WorkerTelemetryRoute, 'invalid'>,
  environment: Environment,
  context: Context,
  admission: TelemetryAdmission,
) {
  const config = yield* Effect.try({ try: () => telemetryConfigFromEnvironment(environment), catch: identity });

  if (!config.enabled) return yield* Effect.try({ try: () => telemetryUnavailable(request), catch: identity });

  return yield* Effect.tryPromise({
    try: () =>
      handleTelemetryIngress(request, signal, {
        endpoint: config.endpoint,
        headers: config.headers,
        admission,
        clientKey: telemetryClientKey(request.headers.get('cf-connecting-ip') ?? undefined),
        // Cloudflare requires its context receiver; never detach the method.
        waitUntil: (promise) => context.waitUntil(promise),
      }),
    catch: identity,
  }).pipe(respondToIngressFailure);
});

/** Intercept OTLP while Web bodies are still streaming, before Nitro buffers them. */
export const withTelemetryIngress =
  <Input extends TelemetryRequest, Output, Environment extends object, Context extends WorkerLifetimeContext>(
    applicationFetch: (request: Input, environment: Environment, context: Context) => Promise<Output> | Output,
    admission = createTelemetryAdmission(),
  ): ((request: Input, environment: Environment, context: Context) => Promise<Response | Output>) =>
  async (request, environment, context) => {
    const route = classifyTelemetryPath(new URL(request.url).pathname);

    // Keep the native async return: Effect/Promise wrapping would inspect an own `then`
    // getter on arbitrary application values at a different phase or more than once.
    if (route === undefined) return applicationFetch(request, environment, context);

    if (route === 'invalid') return telemetryUnavailable(request);

    return Effect.runPromise(
      Effect.result(forwardTelemetrySignal(request, route, environment, context, admission)),
    ).then(Result.getOrThrow);
  };
