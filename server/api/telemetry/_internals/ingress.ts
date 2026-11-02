import {
  Clock,
  Context,
  Effect,
  identity,
  MutableHashMap,
  MutableRef,
  Number as Num,
  Option,
  Result,
  Schema,
  String as Str,
} from 'effect';

import type { SanitizedTelemetryPayload, TelemetrySignal } from '#shared/telemetry/telemetry.defs';

import { readTelemetryBody } from './ingressBody';
import { forceBrowserIdentity } from './ingressPayload';

export interface TelemetryBodyReader {
  read(): Promise<{ done: false; value: Uint8Array } | { done: true; value?: Uint8Array | undefined }>;
  cancel(): Promise<void>;
  releaseLock(): void;
}

/** Web and Cloudflare requests share this streaming surface, not their full platform-specific Request types. */
export interface TelemetryRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Pick<Headers, 'get'>;
  readonly body: {
    cancel(): Promise<void>;
    getReader(): TelemetryBodyReader;
  } | null;
}

export const TELEMETRY_MAX_BODY_BYTES = 256 * 1024;

export const TELEMETRY_BODY_READ_TIMEOUT_MS = 3_000;

const JSON_CONTENT_TYPE = 'application/json';

const RATE_WINDOW_MS = 60_000;

const stripTrailingSlashes = Str.replace(/\/+$/, '');

const telemetryClock = Context.get(Context.empty(), Clock.Clock);

const isClientAddress = Schema.is(Schema.String.check(Schema.isPattern(/^[0-9a-fA-F:.]{1,45}$/)));

const isDeclaredLength = Schema.is(Schema.String.check(Schema.isPattern(/^[0-9]+$/)));

const isSafeLength = Schema.is(Schema.Number.check(Schema.makeFilter(Num.Number.isSafeInteger)));

const decodeSignal = Schema.decodeUnknownResult(Schema.Literals(['logs', 'traces']));

export class TelemetryIngressError extends Error {
  constructor(readonly statusCode: 400 | 403 | 404 | 405 | 408 | 413 | 415 | 429) {
    super('Telemetry request rejected');
    this.name = 'TelemetryIngressError';
  }
}

// Native URL parsing and Headers receiver binding are part of the Request ABI.
export const isSameOriginTelemetryRequest = (request: TelemetryRequest): boolean =>
  Option.contains(Option.fromNullishOr(request.headers.get('origin')), new URL(request.url).origin);

export const telemetryClientKey = (address: string | undefined): string =>
  Option.getOrElse(
    Option.map(Option.filter(Option.fromUndefinedOr(address), isClientAddress), Str.toLowerCase),
    unknownClient,
  );

const unknownClient = (): string => 'unknown';

export const ignoreTelemetryFailure = (): undefined => undefined;

const invalidSignal = (): TelemetryIngressError => new TelemetryIngressError(404);

export interface TelemetryAdmission {
  acquire(clientKey: string): (() => void) | undefined;
}

interface ClientBucket {
  readonly startedAt: number;
  count: number;
}

export const createTelemetryAdmission = (): TelemetryAdmission => {
  const buckets = MutableHashMap.empty<string, ClientBucket>();
  const active = MutableRef.make(0);

  return {
    acquire(clientKey) {
      // One default wall-clock read per synchronous acquire, including refused requests.
      const now = telemetryClock.currentTimeMillisUnsafe();
      MutableHashMap.forEach(buckets, (bucket, key) => {
        if (Num.subtract(now, bucket.startedAt) >= RATE_WINDOW_MS) MutableHashMap.remove(buckets, key);
      });

      if (MutableRef.get(active) >= 8) return undefined;
      const existing = MutableHashMap.get(buckets, clientKey);

      if (Option.isNone(existing) && MutableHashMap.size(buckets) >= 128) return undefined;
      const bucket = Option.isSome(existing) ? existing.value : { startedAt: now, count: 0 };

      if (bucket.count >= 30) return undefined;

      if (Option.isNone(existing)) MutableHashMap.set(buckets, clientKey, bucket);
      bucket.count = Num.increment(bucket.count);
      MutableRef.getAndIncrement(active);
      const released = MutableRef.make(false);

      return () => {
        if (!MutableRef.getAndSet(released, true)) MutableRef.getAndDecrement(active);
      };
    },
  };
};

const validateDeclaredLength = (request: TelemetryRequest): Result.Result<void, TelemetryIngressError> =>
  Result.gen(function* () {
    const declaredLength = request.headers.get('content-length');

    if (declaredLength === null) return;

    if (!isDeclaredLength(declaredLength)) return yield* Result.fail(new TelemetryIngressError(400));
    const length = Num.Number(declaredLength);

    if (!isSafeLength(length)) return yield* Result.fail(new TelemetryIngressError(400));

    if (length > TELEMETRY_MAX_BODY_BYTES) return yield* Result.fail(new TelemetryIngressError(413));
  });

const validateTelemetryRequest = (request: TelemetryRequest): Result.Result<void, TelemetryIngressError> =>
  Result.gen(function* () {
    if (request.method !== 'POST') return yield* Result.fail(new TelemetryIngressError(405));

    if (!isSameOriginTelemetryRequest(request)) return yield* Result.fail(new TelemetryIngressError(403));
    // Effect String.split has no result limit; retain bounded native header extraction.
    const media = request.headers.get('content-type')?.split(';', 1)[0];

    if (media === undefined || Str.toLowerCase(Str.trim(media)) !== JSON_CONTENT_TYPE) {
      return yield* Result.fail(new TelemetryIngressError(415));
    }

    const encoding = request.headers.get('content-encoding');

    if (encoding !== null && Str.toLowerCase(encoding) !== 'identity') {
      return yield* Result.fail(new TelemetryIngressError(415));
    }

    yield* validateDeclaredLength(request);
  });

// Do not Promise-wrap cancel: a synchronous throw replaces the validation failure;
// only a returned Promise's rejection is swallowed, with the native body as receiver.
export const cancelTelemetryBody = (request: TelemetryRequest): void => {
  void request.body?.cancel().catch(ignoreTelemetryFailure);
};

const validateAndCancelOnFailure = (request: TelemetryRequest): void => {
  try {
    Result.getOrThrow(validateTelemetryRequest(request));
  } catch (error) {
    cancelTelemetryBody(request);
    throw error;
  }
};

export const readBoundedTelemetryBody = async (
  request: TelemetryRequest,
  signal: TelemetrySignal,
): Promise<SanitizedTelemetryPayload> => {
  // Deliberately repeat validation after admission: custom acquire may change request fields.
  validateAndCancelOnFailure(request);

  return readTelemetryBody(request, signal);
};

export interface TelemetryIngressOptions {
  readonly endpoint: string;
  readonly headers?: Record<string, string>;
  readonly admission: TelemetryAdmission;
  readonly clientKey: string;
  readonly waitUntil: (promise: Promise<void>) => void;
  readonly fetcher?: typeof fetch;
}

const readBrowserTelemetryPayload = Effect.fnUntraced(function* (request: TelemetryRequest, signal: TelemetrySignal) {
  const payload = yield* Effect.tryPromise({
    try: () => readBoundedTelemetryBody(request, signal),
    catch: identity,
  });

  return yield* Effect.try({ try: () => Result.getOrThrow(forceBrowserIdentity(signal, payload)), catch: identity });
});

const ingress = Effect.fnUntraced(function* (
  request: TelemetryRequest,
  signalValue: string,
  options: TelemetryIngressOptions,
) {
  const signal = yield* Effect.try({
    try: () => Result.getOrThrow(Result.mapError(decodeSignal(signalValue), invalidSignal)),
    catch: identity,
  });

  const release = yield* Effect.try({
    try: () => acquireTelemetryRequest(request, options),
    catch: identity,
  });

  const payload = yield* readBrowserTelemetryPayload(request, signal).pipe(
    Effect.catch((error) =>
      Effect.try({
        try: () => {
          release();
          throw error instanceof TelemetryIngressError ? error : new TelemetryIngressError(400);
        },
        catch: identity,
      }),
    ),
  );

  // Promise.finally owns the accepted slot, not the request fiber: waitUntil can throw
  // synchronously while forwarding continues. Call the original options receiver.
  return yield* Effect.try({
    try: () => {
      const forwarding = forwardTelemetry(signal, payload, options).finally(release);
      options.waitUntil(forwarding);

      return Response.json({}, { status: 200, headers: { 'cache-control': 'no-store' } });
    },
    catch: identity,
  });
});

const acquireTelemetryRequest = (request: TelemetryRequest, options: TelemetryIngressOptions): (() => void) =>
  Result.getOrThrow(
    Result.gen(function* () {
      if (Str.isEmpty(Str.trim(options.endpoint))) return yield* Result.fail(new TelemetryIngressError(404));
      validateAndCancelOnFailure(request);
      const release = options.admission.acquire(options.clientKey);

      if (release === undefined) {
        cancelTelemetryBody(request);

        return yield* Result.fail(new TelemetryIngressError(429));
      }

      return release;
    }),
  );

export const handleTelemetryIngress = (
  request: TelemetryRequest,
  signalValue: string,
  options: TelemetryIngressOptions,
): Promise<Response> =>
  Effect.runPromise(Effect.result(ingress(request, signalValue, options))).then(Result.getOrThrow);

const isForwardEndpoint = Schema.is(
  Schema.Struct({
    protocol: Schema.Literals(['http:', 'https:']),
    username: Schema.Literal(''),
    password: Schema.Literal(''),
    search: Schema.Literal(''),
    hash: Schema.Literal(''),
  }),
);

const forward = Effect.fnUntraced(function* (
  signal: TelemetrySignal,
  payload: SanitizedTelemetryPayload,
  options: TelemetryIngressOptions,
) {
  const endpoint = yield* Effect.try({ try: () => new URL(options.endpoint), catch: identity });

  if (!isForwardEndpoint(endpoint)) return;
  yield* Effect.tryPromise({
    try: async () => {
      // Native await preserves fetch Promise behavior. Consume the response here, without
      // Promise-assimilating its value again, and retain admission through body cancellation.
      // Only private configured headers enter this request.
      endpoint.pathname = `${stripTrailingSlashes(endpoint.pathname)}/v1/${signal}`;
      const headers = new Headers(options.headers);
      headers.set('content-type', JSON_CONTENT_TYPE);

      const response = await (options.fetcher ?? fetch)(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        // Workers reject `error`; `manual` prevents exporting through redirects.
        redirect: 'manual',
        signal: AbortSignal.timeout(3_000),
      });

      await response.body?.cancel().catch(ignoreTelemetryFailure);
    },
    catch: identity,
  });
});

const discardForwardFailure = (): Effect.Effect<void> => Effect.void;

const suppressForwardFailure = Effect.catchCause(discardForwardFailure);

const forwardTelemetry = (
  signal: TelemetrySignal,
  payload: SanitizedTelemetryPayload,
  options: TelemetryIngressOptions,
): Promise<void> => Effect.runPromise(forward(signal, payload, options).pipe(suppressForwardFailure));
