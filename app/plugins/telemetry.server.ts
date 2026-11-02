import { Boolean as Bool, Match, Option, Schema, String as Str } from 'effect';
import { constant, constFalse, constTrue, constVoid } from 'effect/Function';
import type { RuntimeConfig } from 'nuxt/schema';

import type { NuxtApp } from '#app';
import { defineNuxtPlugin, useRuntimeConfig } from '#imports';
import { decodeTelemetryHeaders } from '#shared/telemetry/telemetryConfig.defs';
import {
  createServerDiagnosticSend,
  reportServerDiagnostic,
  type ServerTelemetryBaseConfig,
} from '#shared/telemetry/telemetryDiagnostics';

const isScalarString = Schema.is(Schema.String);

const emptyEndpoint = constant('');

const nonemptyEndpoint = Match.type<string>().pipe(Match.when('', constFalse), Match.orElse(constTrue));

/** The SSR app owns its runtime config; no Nitro bundle import is required to reach it. */
const telemetryFromRuntime = (runtime: RuntimeConfig): ServerTelemetryBaseConfig => {
  // Nuxt types the members, but environment overrides can change their runtime value, so each is checked here.
  // Guard the scalar, not Nuxt's recursive RuntimeConfig. The eligible branch reads the live getter again.
  const endpointText = Bool.match(isScalarString(runtime.otelEndpoint), {
    onTrue: () => runtime.otelEndpoint,
    onFalse: emptyEndpoint,
  });

  return {
    enabled: Bool.match(runtime.public.telemetryEnabled === true, {
      onTrue: () => nonemptyEndpoint(Str.trim(endpointText)),
      onFalse: constFalse,
    }),
    endpoint: endpointText,
    headers: decodeTelemetryHeaders(runtime.otelHeaders),
  };
};

const telemetryFromNuxtApp = (): ServerTelemetryBaseConfig => {
  try {
    return telemetryFromRuntime(useRuntimeConfig());
  } catch {
    return { enabled: false, endpoint: '', headers: {} };
  }
};

const reportServerFailure = (nuxtApp: NuxtApp, source: string, cause: unknown): void => {
  // Nuxt invokes error hooks synchronously; neither a fiber nor a Promise wrapper may move config/report failures.
  const event = Option.fromUndefinedOr(nuxtApp.ssrContext?.event);

  Option.match(event, {
    onNone: constVoid,
    onSome: (event) => {
      try {
        void reportServerDiagnostic(event, {
          send: createServerDiagnosticSend(event, telemetryFromNuxtApp()),
          body: 'runtime.error',
          source,
          error: cause,
        });
      } catch {
        // Diagnostic reporting must not alter SSR or rendered error recovery.
      }
    },
  });
};

/** SSR-rendered Vue and app errors share the Nitro request scope and its privacy policy. */
export default defineNuxtPlugin({
  enforce: 'pre',
  setup: (nuxtApp: NuxtApp): void => {
    nuxtApp.hook('vue:error', (error) => reportServerFailure(nuxtApp, 'nuxt.vue', error));
    nuxtApp.hook('app:error', (error) => reportServerFailure(nuxtApp, 'nuxt.ssr', error));
  },
});
