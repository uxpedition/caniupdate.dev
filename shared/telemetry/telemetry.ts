import {
  Array as Arr,
  Cause,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Logger,
  ManagedRuntime,
  Number as Num,
  Predicate,
  References,
  Schema,
  String as Str,
  Tracer,
} from 'effect';
import { flow } from 'effect/Function';
import { FetchHttpClient, HttpBody } from 'effect/http';
import { OtlpExporter, OtlpLogger, OtlpSerialization, OtlpTracer } from 'effect/observability';

import { JsonConsoleLoggerLayer, telemetryLogAnnotations } from './logging';
import { decodeTelemetryPayload } from './telemetry.defs';
import { TelemetryLogMessageSchema, TelemetryServiceNameSchema, TelemetrySpanNameSchema } from './telemetry.schema';
import { sanitizeApplicationAnnotations, sanitizeApplicationField } from './telemetryFields';
import { sanitizeTelemetryLogs, sanitizeTelemetryTraces } from './telemetrySanitization';

export type TelemetryRuntimeOptions = {
  /** Base URL; the runtime appends `/v1/logs` and `/v1/traces`. */
  readonly endpoint?: string;
  /** Reviewed application resource identity; unapproved values remain console-only. */
  readonly serviceName: string;
  readonly environment?: string;
  readonly serviceVersion?: string;
  /** Private OTLP headers; never copied into telemetry attributes. */
  readonly headers?: Record<string, string>;
};

export type TelemetryServices = OtlpExporter.Flusher;

export type TelemetryRuntime = ManagedRuntime.ManagedRuntime<TelemetryServices, never>;

export type TelemetryWaitUntil = (promise: Promise<unknown>) => void;

type TelemetryResourceOptions = {
  serviceName: string;
  serviceVersion?: string;
  attributes?: { 'deployment.environment.name': string };
};

/** Mutable mirror of the console-only subset of TelemetryRuntimeOptions; built key-by-key so absent keys stay absent. */
type MutableFallbackRuntimeOptions = {
  serviceName: string;
  environment?: string;
  serviceVersion?: string;
};

const EXPORT_BATCH_SIZE = 64;

const EXPORT_SHUTDOWN_TIMEOUT = Duration.millis(250);

const DISPOSE_TIMEOUT = Duration.seconds(1);

const isResourceEnvironment = Schema.is(Schema.Literals(['local', 'development', 'test', 'stage', 'production']));

const isResourceVersionLength = Num.isLessThanOrEqualTo(64);

const isResourceVersionPattern = Schema.is(
  Schema.String.check(
    Schema.isPattern(/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:[-+][0-9A-Za-z.-]+)?$/),
  ),
);

const normalizeEndpoint = flow(Str.trim, Str.replace(/\/+$/, ''));

const isApprovedServiceName = Schema.is(TelemetryServiceNameSchema);

const safeResourceOptions = (options: TelemetryRuntimeOptions): TelemetryResourceOptions => {
  // Keep the live guard-then-value reads: accessors may change between checks.
  const environment = isResourceEnvironment(options.environment ?? '') ? options.environment : undefined;

  const serviceVersion =
    !Predicate.isUndefined(options.serviceVersion) &&
    isResourceVersionLength(Str.length(options.serviceVersion)) &&
    isResourceVersionPattern(options.serviceVersion)
      ? options.serviceVersion
      : undefined;

  const resource: TelemetryResourceOptions = { serviceName: options.serviceName };

  // Optional keys are omitted, not set to undefined: exactOptionalPropertyTypes and key-presence checks depend on it.
  if (!Predicate.isUndefined(serviceVersion)) resource.serviceVersion = serviceVersion;

  if (!Predicate.isUndefined(environment)) resource.attributes = { 'deployment.environment.name': environment };

  return resource;
};

const isApprovedLogMessage = Schema.is(TelemetryLogMessageSchema);

const isApprovedSpanName = Schema.is(TelemetrySpanNameSchema);

const filterNativeLogger = (logger: Logger.Logger<unknown, void>): Logger.Logger<unknown, void> =>
  Logger.make((options) => {
    const message = options.message;

    if (Arr.isArray(message)) {
      if (!Num.Equivalence(Arr.length(message), 1) || !isApprovedLogMessage(message[0])) return;
    } else if (!isApprovedLogMessage(message)) {
      return;
    }

    const original = options.fiber.context;

    try {
      const fields = telemetryLogAnnotations(options.fiber);
      // The native logger is synchronous. Restore the same fiber context before any application work resumes.
      options.fiber.setContext(Context.add(original, References.CurrentLogAnnotations, fields));
      logger.log({ ...options, cause: Cause.empty });
    } catch {
      // Native formatting and sink failures are diagnostic-only.
    } finally {
      options.fiber.setContext(original);
    }
  });

const sanitizeSpanLink = (link: Tracer.SpanLink): Tracer.SpanLink => ({
  ...link,
  attributes: sanitizeApplicationAnnotations(link.attributes),
});

// Native span accessors stay live; SDK methods must keep their original receiver.
const protectNativeSpan = (span: Tracer.Span, sampled: boolean): Tracer.Span => ({
  _tag: span._tag,
  name: span.name,
  spanId: span.spanId,
  traceId: span.traceId,
  parent: span.parent,
  annotations: span.annotations,
  get status() {
    return span.status;
  },
  get attributes() {
    return span.attributes;
  },
  get links() {
    return span.links;
  },
  sampled,
  kind: span.kind,
  end: (endTime, exit) =>
    span.end(
      endTime,
      Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause) ? Exit.fail('operation-failed') : exit,
    ),
  attribute: (key, value) => {
    const safe = sanitizeApplicationField(key, value);

    if (!Predicate.isUndefined(safe)) span.attribute(key, safe);
  },
  event: () => undefined,
  addLinks: (links) => {
    if (Arr.isReadonlyArrayNonEmpty(links)) span.addLinks(Arr.map(links, sanitizeSpanLink));
  },
});

const filterNativeTracer = (tracer: Tracer.Tracer): Tracer.Tracer =>
  Tracer.make({
    context: tracer.context,
    span(options) {
      const approved = isApprovedSpanName(options.name);
      const links = Arr.isReadonlyArrayEmpty(options.links) ? options.links : Arr.map(options.links, sanitizeSpanLink);

      const span = tracer.span(
        approved && links === options.links ? options : { ...options, links, sampled: approved && options.sampled },
      );

      return protectNativeSpan(span, options.sampled);
    },
  });

const decodeTraces = decodeTelemetryPayload('traces');

const decodeLogs = decodeTelemetryPayload('logs');

const sanitizedSerializationLayer = Layer.succeed(OtlpSerialization.OtlpSerialization, {
  traces: (data) => HttpBody.jsonUnsafe(decodeTraces(sanitizeTelemetryTraces(data))),
  logs: (data) => HttpBody.jsonUnsafe(decodeLogs(sanitizeTelemetryLogs(data))),
  metrics: (data) => HttpBody.jsonUnsafe(data),
});

const createLoggerLayer = (endpoint: string, options: TelemetryRuntimeOptions, resource: TelemetryResourceOptions) =>
  Logger.layer(
    [
      OtlpLogger.make({
        url: `${endpoint}/v1/logs`,
        resource,
        headers: options.headers,
        maxBatchSize: EXPORT_BATCH_SIZE,
        exportInterval: Duration.seconds(1),
        shutdownTimeout: EXPORT_SHUTDOWN_TIMEOUT,
      }).pipe(Effect.map(filterNativeLogger)),
    ],
    { mergeWithExisting: true },
  ).pipe(Layer.provideMerge(OtlpExporter.layerFlusher), Layer.provideMerge(JsonConsoleLoggerLayer));

const createTracerLayer = (endpoint: string, options: TelemetryRuntimeOptions, resource: TelemetryResourceOptions) =>
  Layer.effect(
    Tracer.Tracer,
    OtlpTracer.make({
      url: `${endpoint}/v1/traces`,
      resource,
      headers: options.headers,
      maxBatchSize: EXPORT_BATCH_SIZE,
      exportInterval: Duration.seconds(1),
      shutdownTimeout: EXPORT_SHUTDOWN_TIMEOUT,
    }).pipe(Effect.map(filterNativeTracer)),
  ).pipe(Layer.provideMerge(OtlpExporter.layerFlusher));

const createLayer = (options: TelemetryRuntimeOptions): Layer.Layer<TelemetryServices> => {
  const endpointOption = options.endpoint;
  const endpoint = Predicate.isNullish(endpointOption) ? undefined : normalizeEndpoint(endpointOption);
  const baseLayer = Layer.mergeAll(JsonConsoleLoggerLayer, OtlpExporter.layerFlusher);

  if (Predicate.isUndefined(endpoint) || Str.isEmpty(endpoint) || !isApprovedServiceName(options.serviceName)) {
    return baseLayer;
  }

  const resource = safeResourceOptions(options);

  return Layer.mergeAll(
    createLoggerLayer(endpoint, options, resource),
    createTracerLayer(endpoint, options, resource),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        FetchHttpClient.layer,
        Layer.succeed(FetchHttpClient.Fetch, globalThis.fetch),
        sanitizedSerializationLayer,
      ),
    ),
  );
};

/** One ManagedRuntime owns the console logger and (when configured) sanitized OTLP logs and traces. */
export const createTelemetryRuntime = (options: TelemetryRuntimeOptions): TelemetryRuntime =>
  ManagedRuntime.make(createLayer(options));

const scheduleDisposal = (runtime: TelemetryRuntime, waitUntil: TelemetryWaitUntil | undefined): Promise<void> => {
  const disposal = Effect.runPromise(Effect.timeoutOption(runtime.disposeEffect, DISPOSE_TIMEOUT)).then(
    () => undefined,
    () => undefined,
  );

  if (waitUntil === undefined) return disposal;

  try {
    waitUntil(disposal);
  } catch {
    // Runtime shutdown is diagnostic-only. The bounded promise still settles if the lifecycle hook refuses it.
  }

  return Promise.resolve();
};

/** Run the original Effect unchanged; a bounded telemetry scope closes after it has ended. */
export const runWithTelemetry = async <A, E, R extends TelemetryServices>(
  program: Effect.Effect<A, E, R>,
  options: TelemetryRuntimeOptions,
  waitUntil?: TelemetryWaitUntil,
): Promise<A> => {
  // Native await/finally preserve Promise assimilation, startup fallback and disposal phases.
  let runtime = createTelemetryRuntime(options);

  try {
    try {
      await runtime.context();
    } catch {
      try {
        console.warn('Telemetry runtime failed to initialize; continuing with console logging');
      } catch {
        // A diagnostic sink failure cannot prevent the console-only application runtime from starting.
      }

      await scheduleDisposal(runtime, waitUntil);

      const fallbackOptions: MutableFallbackRuntimeOptions = { serviceName: options.serviceName };

      if (options.environment !== undefined) fallbackOptions.environment = options.environment;

      if (options.serviceVersion !== undefined) fallbackOptions.serviceVersion = options.serviceVersion;

      runtime = createTelemetryRuntime(fallbackOptions);
      await runtime.context();
    }

    return await runtime.runPromise(program);
  } finally {
    const disposal = scheduleDisposal(runtime, waitUntil);

    if (waitUntil === undefined) await disposal;
  }
};
