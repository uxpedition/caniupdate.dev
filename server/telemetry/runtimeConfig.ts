import { flow, Predicate, Schema, String } from 'effect';
import type { H3Event } from 'h3';
import { useRuntimeConfig } from 'nitropack/runtime';

import { decodeTelemetryHeaders } from '#shared/telemetry/telemetryConfig.defs';

export interface ServerTelemetryConfig {
  readonly enabled: boolean;
  readonly endpoint: string;
  readonly headers: Record<string, string>;
}

const isEnabled = Schema.is(Schema.Literal(true));

const isEnabledFlag = Schema.is(Schema.Literal('true'));

// Keep the exact empty-string comparison even for an exotic trim method's return value.
const hasEndpoint = flow(String.trim, Predicate.not(Schema.is(Schema.Literal(''))));

export const readServerTelemetryConfig = (event: H3Event): ServerTelemetryConfig => {
  // Nitro's live config/accessors must be read synchronously in this order, including the defined flag's second read.
  const config = useRuntimeConfig(event);
  const env = event.context.cloudflare?.env;
  const configuredEndpoint = env?.NUXT_OTEL_ENDPOINT;
  const endpoint = Predicate.isNullish(configuredEndpoint) ? config.otelEndpoint : configuredEndpoint;

  const enabled =
    (Predicate.isUndefined(env?.NUXT_PUBLIC_TELEMETRY_ENABLED)
      ? isEnabled(config.public.telemetryEnabled)
      : isEnabledFlag(env?.NUXT_PUBLIC_TELEMETRY_ENABLED)) && hasEndpoint(endpoint);

  const configuredHeaders = env?.NUXT_OTEL_HEADERS;

  return {
    enabled,
    endpoint,
    headers: decodeTelemetryHeaders(Predicate.isNullish(configuredHeaders) ? config.otelHeaders : configuredHeaders),
  };
};
