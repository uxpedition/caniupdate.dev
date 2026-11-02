import { Effect, identity, Result } from 'effect';
import { createError, defineEventHandler, getRouterParam, type H3Event } from 'h3';

import { telemetryWaitUntil } from '#shared/telemetry/telemetryContext';

import { telemetryClientAddress, toTelemetryRequest } from '../../../telemetry/h3Event';
import { readServerTelemetryConfig } from '../../../telemetry/runtimeConfig';
import {
  cancelTelemetryBody,
  createTelemetryAdmission,
  handleTelemetryIngress,
  TelemetryIngressError,
  telemetryClientKey,
} from '../_internals/ingress';

const telemetryAdmission = createTelemetryAdmission();

const retainForwardingPromise = (promise: Promise<void>): void => void promise;

const rejectTelemetryRequest = <TCause>(cause: TCause) =>
  Effect.fail(
    cause instanceof TelemetryIngressError
      ? createError({ statusCode: cause.statusCode, statusMessage: 'Telemetry request rejected' })
      : cause,
  );

const handleTelemetryRequest = Effect.fnUntraced(function* (event: H3Event) {
  const request = yield* Effect.try({ try: () => toTelemetryRequest(event), catch: identity });
  const config = yield* Effect.try({ try: () => readServerTelemetryConfig(event), catch: identity });

  if (!config.enabled) {
    return yield* Effect.try({
      try: () => {
        cancelTelemetryBody(request);
        throw createError({ statusCode: 404, statusMessage: 'Telemetry unavailable' });
      },
      catch: identity,
    });
  }

  return yield* Effect.tryPromise({
    try: () =>
      handleTelemetryIngress(request, getRouterParam(event, 'signal') ?? '', {
        endpoint: config.endpoint,
        headers: config.headers,
        admission: telemetryAdmission,
        clientKey: telemetryClientKey(telemetryClientAddress(event, request)),
        waitUntil: telemetryWaitUntil(event.context) ?? retainForwardingPromise,
      }),
    catch: identity,
  });
}, Effect.catch(rejectTelemetryRequest));

// H3 consumes a native Promise; Result unwrapping keeps unrelated thrown values unchanged.
export default defineEventHandler((event) =>
  Effect.runPromise(Effect.result(handleTelemetryRequest(event))).then(Result.getOrThrow),
);
