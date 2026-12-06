// The OpenAI-compatible provider boundary: request construction through Effect AI, the response byte bound, and the
// envelope normalization that real providers require. Credentials stay inside this module's process-local layer.

import { OpenAiClient, OpenAiLanguageModel } from '@effect/ai-openai-compat';
import { Duration, Effect, Equal, Iterable, Layer, Match, Number, Predicate, Redacted, Result, Stream } from 'effect';
import { LanguageModel } from 'effect/ai';
import { Headers, HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from 'effect/http';

// OpenCode Go completes the same request in 6-49 seconds depending on model and load, so the deadline bounds a
// normal provider call rather than a fast one. The briefing shares this deadline across both generation attempts,
// including reading and decoding their response bodies.
export const REQUEST_TIMEOUT = Duration.seconds(75);

const MAX_RESPONSE_BYTES = 128 * 1024;

const MAX_OUTPUT_TOKENS = 4096;

const USER_AGENT = 'can-i-update/ai-briefing';

const OMITTED_REBUILT_HEADERS = ['content-encoding', 'content-length'];

// JSON.parse's reviver owns bottom-up property deletion and array holes; Effect owns the nullish-value policy.
const omitNullProviderField = <T>(_key: string, value: T): T | undefined =>
  Predicate.isNullish(value) ? undefined : value;

const isEmptyBodyError = Match.type<HttpClientError.HttpClientError>().pipe(
  Match.when(Predicate.isTagged('HttpClientError'), (error) => Predicate.isTagged(error.reason, 'EmptyBodyError')),
  Match.orElse(() => false),
);

export type BriefingProviderTarget = {
  readonly apiUrl: string;
  readonly apiKey: string;
  readonly model: string;
};

type ResponseChunks = { chunks: Uint8Array[]; size: number };

const recoverEmptyBody = Effect.catchIf<HttpClientError.HttpClientError, ResponseChunks, never, never>(
  isEmptyBodyError,
  () => Effect.succeed<ResponseChunks>({ chunks: [], size: 0 }),
);

// A response without a body fails its stream with `EmptyBodyError`; that is an empty body, not a read failure.
const bufferResponseBody = Effect.fnUntraced(function* (
  request: HttpClientRequest.HttpClientRequest,
  response: HttpClientResponse.HttpClientResponse,
): Effect.fn.Return<Uint8Array<ArrayBuffer>, HttpClientError.HttpClientError> {
  const chunks = yield* Stream.runFoldEffect(
    response.stream,
    (): ResponseChunks => ({ chunks: [], size: 0 }),
    (acc, chunk) => {
      if (Number.isGreaterThan(Number.sum(acc.size, chunk.byteLength), MAX_RESPONSE_BYTES)) {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.DecodeError({
              request,
              response,
              description: `Provider response exceeded the ${MAX_RESPONSE_BYTES}-byte limit`,
            }),
          }),
        );
      }

      acc.chunks.push(chunk);
      acc.size = Number.sum(acc.size, chunk.byteLength);

      return Effect.succeed(acc);
    },
  ).pipe(recoverEmptyBody);

  // Typed-array writes assemble the bounded byte stream without decoding or copying each chunk again.
  const body = new Uint8Array(chunks.size);
  Iterable.reduce(chunks.chunks, 0, (offset, chunk) => {
    body.set(chunk, offset);

    return Number.sum(offset, chunk.byteLength);
  });

  return body;
});

// Some OpenAI-compatible providers send explicit nulls for optional message fields, for example `tool_calls: null`
// from GLM behind OpenCode Go. The provider package's envelope schema accepts null content and reasoning but not null
// tool calls, so metadata nulls are dropped before decoding. Model text is a string and is never altered.
const dropNullProviderFields = (body: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
  const normalized = Result.try(() => {
    // Native JSON preserves the reviver's deletion/array semantics and the provider's serialization bytes.
    const envelope: unknown = JSON.parse(new TextDecoder().decode(body), omitNullProviderField);

    return new TextEncoder().encode(JSON.stringify(envelope));
  });

  return Result.isFailure(normalized) ? body : normalized.success;
};

// The provider client decodes the response body itself, so the byte bound is enforced while buffering and the decoder
// receives a rebuilt response whose body is known to be bounded. Failure bodies and null-body statuses are rebuilt
// without a body: the briefing reports only a sanitized reason, so provider error text must never reach built errors,
// traces, or logs.
export const readBoundedResponse = Effect.fnUntraced(function* (
  request: HttpClientRequest.HttpClientRequest,
  response: HttpClientResponse.HttpClientResponse,
): Effect.fn.Return<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError> {
  const nullBodyStatus =
    Equal.equals(response.status, 204) || Equal.equals(response.status, 205) || Equal.equals(response.status, 304);

  const successful =
    Number.isGreaterThanOrEqualTo(response.status, 200) && Number.isLessThan(response.status, 300) && !nullBodyStatus;

  let body: Uint8Array<ArrayBuffer> | null = null;

  if (successful) {
    body = dropNullProviderFields(yield* bufferResponseBody(request, response));
  }

  return HttpClientResponse.fromWeb(
    request,
    new Response(body, {
      status: response.status,
      headers: Headers.removeMany(response.headers, OMITTED_REBUILT_HEADERS),
    }),
  );
});

const rejectRedirects = HttpClient.followRedirects(0);

// Redirects are never followed: the bearer token must not travel to another origin, and a redirect is reported as a
// provider error instead of being silently completed.
const providerClient = (target: BriefingProviderTarget, session: string) =>
  OpenAiClient.layer({
    apiUrl: target.apiUrl,
    apiKey: Redacted.make(target.apiKey),
    transformClient: (client) =>
      client.pipe(
        rejectRedirects,
        HttpClient.mapRequest((request) =>
          HttpClientRequest.setHeaders(request, {
            'User-Agent': USER_AGENT,
            'x-opencode-session': session,
          }),
        ),
      ),
  });

const DEFAULT_MODEL_CONFIG = { max_output_tokens: MAX_OUTPUT_TOKENS };

const OPENROUTER_TERRA_CONFIG = { ...DEFAULT_MODEL_CONFIG, reasoning: { effort: 'medium' } };

// Pin the evaluated effort for the OpenRouter Terra profile without changing other providers' requests.
const selectModelConfig = Match.type<BriefingProviderTarget>().pipe(
  Match.when({ apiUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-6.1-terra' }, () => OPENROUTER_TERRA_CONFIG),
  Match.orElse(() => DEFAULT_MODEL_CONFIG),
);

export const providerLayer = (
  target: BriefingProviderTarget,
  session: string,
): Layer.Layer<LanguageModel.LanguageModel, never, HttpClient.HttpClient> =>
  OpenAiLanguageModel.layer({
    model: target.model,
    config: selectModelConfig(target),
  }).pipe(Layer.provide(providerClient(target, session)));
