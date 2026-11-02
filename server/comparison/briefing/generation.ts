import { createHash } from 'node:crypto';

import {
  Array,
  Cause,
  Data,
  Effect,
  HashSet,
  Iterable,
  Layer,
  Match,
  MutableHashMap,
  Option,
  Predicate,
  Result,
  Schema,
  String,
} from 'effect';
import { LanguageModel, Prompt } from 'effect/ai';
import { FetchHttpClient, HttpClient } from 'effect/http';
import type { HttpClientError, HttpClientResponse } from 'effect/http';

import { BriefingBulletSchema } from '../../../shared/comparison/briefing/briefing.defs';
import type {
  BriefingBullet,
  BriefingEvidence,
  BriefingSource,
  BriefingUnavailableReason,
  PackageBriefing,
} from '../../../shared/comparison/briefing/briefing.defs';
import { SYSTEM_PROMPT, USER_PROMPT_LINES } from './prompt';
import { readBoundedResponse, REQUEST_TIMEOUT, providerLayer, type BriefingProviderTarget } from './provider';

const MAX_BULLET_TEXT = 600;

const MAX_BULLETS = 5;

const MIN_BULLETS = 1;

const MAX_EVIDENCE_NUMBERS = 8;

const INLINE_URL_PATTERN = /(?:^|[^A-Za-z0-9_])(?:[a-z][a-z0-9+.-]*:(?=\S)|\/\/|www\.)/i;

const CHAT_COMPLETIONS_SUFFIX = '/chat/completions';

const hasChatCompletionsSuffix = String.endsWith(CHAT_COMPLETIONS_SUFFIX);

const removeChatCompletionsSuffix = String.slice(0, -CHAT_COMPLETIONS_SUFFIX.length);

const stripIpv6Brackets = String.replace(/^\[|\]$/g, '');

const isLoopbackHostname = Schema.is(Schema.Literals(['localhost', '127.0.0.1', '::1']));

const isNonBlank = (value: string): boolean => String.trim(value) !== '';

const isInlineUrl = Schema.is(Schema.String.check(Schema.isPattern(INLINE_URL_PATTERN)));

const isBoundedBulletText = Schema.is(Schema.String.check(Schema.isMaxCodePoints(MAX_BULLET_TEXT)));

const isValidCitationCount = Schema.is(
  Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: MAX_EVIDENCE_NUMBERS })),
);

// Historical stored kinds remain valid; run this typed policy after shape decoding and packet indexing.
const generatedBulletPolicy = Schema.makeFilter(
  (bullet: BriefingBullet) =>
    bullet.kind !== 'coverage' &&
    isNonBlank(bullet.text) &&
    isBoundedBulletText(bullet.text) &&
    !isInlineUrl(bullet.text) &&
    isValidCitationCount(bullet.evidenceNumbers.length) &&
    HashSet.size(HashSet.fromIterable(bullet.evidenceNumbers)) === bullet.evidenceNumbers.length,
);

const generatedBulletOptions = {};

const BriefingContentSchema = Schema.Struct({
  bullets: Schema.Array(BriefingBulletSchema).check(Schema.isMinLength(MIN_BULLETS), Schema.isMaxLength(MAX_BULLETS)),
});

const BriefingContentJsonSchema = Schema.fromJsonString(BriefingContentSchema);

const decodeBriefingContent = Schema.decodeUnknownEffect(BriefingContentJsonSchema, {
  errors: 'all',
  onExcessProperty: 'error',
});

export type BriefingConfig =
  | { readonly status: 'not-configured' }
  | { readonly status: 'invalid-config' }
  | { readonly status: 'configured'; readonly value: BriefingProviderTarget };

const BriefingInvalidResponseError = Data.TaggedError('BriefingInvalidResponseError')<{
  readonly reason?: never;
}>;

type BriefingInvalidResponseError = InstanceType<typeof BriefingInvalidResponseError>;

const unavailable = (reason: BriefingUnavailableReason): PackageBriefing => ({
  status: 'unavailable',
  reason,
  bullets: [],
  sources: [],
});

// Node crypto and JSON serialization define the persisted digest bytes; neither may normalize the decoded packet.
const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

// The D1 key of a decoded evidence packet. Retrieval timestamps, model, key, and prompt never enter the digest, so a
// paid response stays a hit. Callers validate the packet against `BriefingEvidenceSchema` before hashing.
export const briefingEvidenceHash = (value: BriefingEvidence): string => sha256(JSON.stringify(value));

const keepNonBlank = Option.filter(isNonBlank);

const nonBlankEnvironmentValue = (value: string | undefined): string | undefined =>
  Option.fromUndefinedOr(value).pipe(keepNonBlank, Option.getOrUndefined);

const isAllowedEndpoint = Match.type<URL>().pipe(
  Match.when({ protocol: 'https:' }, (url) => url.hostname !== ''),
  Match.when({ protocol: 'http:' }, (url) => isLoopbackHostname(stripIpv6Brackets(String.toLowerCase(url.hostname)))),
  Match.orElse(() => false),
);

const selectProviderBaseUrl = Result.map((url: URL) => {
  if (url.username !== '' || url.password !== '' || url.hash !== '') return undefined;

  if (!isAllowedEndpoint(url) || url.search !== '' || !hasChatCompletionsSuffix(url.pathname)) return undefined;

  return `${url.origin}${removeChatCompletionsSuffix(url.pathname)}`;
});

const noProviderBaseUrl = Result.getOrElse(() => undefined);

// The provider client appends `/chat/completions` to the base URL, so the configured endpoint must be the complete
// URL for that route. Query parameters cannot be carried through the client and are rejected instead of dropped.
const chatCompletionsBaseUrl = (endpoint: string): string | undefined => {
  if (String.trim(endpoint) !== endpoint) return undefined;

  // URL owns platform parsing/canonicalization, including loopback spellings and encoded paths.
  return Result.try(() => new URL(endpoint)).pipe(selectProviderBaseUrl, noProviderBaseUrl);
};

// The provider settings boundary reads these three names, and it accepts any environment-shaped bag because its
// callers do: the briefing service passes the whole Worker `env` (which declares bindings beyond these settings) and
// tests pass partial objects such as `{}`.
export type BriefingEnvironment =
  | {
      readonly AI_BRIEFING_ENDPOINT?: string;
      readonly AI_BRIEFING_API_KEY?: string;
      readonly AI_BRIEFING_MODEL?: string;
    }
  | Readonly<Record<string, string | undefined>>;

const configFromValues = Match.type<readonly [string | undefined, string | undefined, string | undefined]>().pipe(
  Match.when([undefined, undefined, undefined], (): BriefingConfig => ({ status: 'not-configured' })),
  Match.when([Match.defined, Match.defined, Match.defined], ([endpoint, apiKey, model]): BriefingConfig =>
    Option.match(Option.fromUndefinedOr(chatCompletionsBaseUrl(endpoint)), {
      onNone: () => ({ status: 'invalid-config' }) as const,
      onSome: (apiUrl) => ({ status: 'configured', value: { apiUrl, apiKey, model } }) as const,
    }),
  ),
  Match.orElse((): BriefingConfig => ({ status: 'invalid-config' })),
);

// Parsing is a pure boundary so absence and partial configuration keep their sanitized statuses instead of falling
// through to a provider call.
export const readBriefingConfig = (env: BriefingEnvironment): BriefingConfig => {
  const endpoint = nonBlankEnvironmentValue(env.AI_BRIEFING_ENDPOINT);
  const apiKey = nonBlankEnvironmentValue(env.AI_BRIEFING_API_KEY);
  const model = nonBlankEnvironmentValue(env.AI_BRIEFING_MODEL);

  return configFromValues([endpoint, apiKey, model]);
};

const invalidResponse = (): BriefingInvalidResponseError => new BriefingInvalidResponseError({});

const classifyInvalidContent = Effect.mapError(invalidResponse);

const decodeContent = Effect.fnUntraced(function* (
  content: string,
  evidence: BriefingEvidence,
): Effect.fn.Return<readonly BriefingBullet[], BriefingInvalidResponseError> {
  // Index sources before generation policy, without decoding a second copy of each bullet.
  const decoded = yield* decodeBriefingContent(content).pipe(classifyInvalidContent);

  const numbers = HashSet.fromIterable(Iterable.map(evidence.sources, (source) => source.number));

  if (
    !Array.every(
      decoded.bullets,
      (bullet) =>
        generatedBulletPolicy.run(bullet, BriefingBulletSchema.ast, generatedBulletOptions) === undefined &&
        Array.every(bullet.evidenceNumbers, (number) => HashSet.has(numbers, number)),
    )
  ) {
    return yield* Effect.fail(invalidResponse());
  }

  return decoded.bullets;
});

/**
 * The response keeps the cited sources plus coverage and renumbers them from zero, so the evidence index reads
 * `[0] … [n]` instead of leaving the gaps a filtered packet position would. Bullets are rewritten to the same
 * numbers, and the packet itself keeps the positions the model cited.
 */
type ResponseEvidence = { readonly bullets: readonly BriefingBullet[]; readonly sources: readonly BriefingSource[] };

const missingCitedEvidenceNumber = (): Error =>
  new Error('A cited evidence number is missing from the response sources');

const collectResponseEvidence = (
  bullets: readonly BriefingBullet[],
  sources: readonly BriefingSource[],
): ResponseEvidence => {
  const referenced = HashSet.fromIterable(Iterable.flatMap(bullets, (bullet) => bullet.evidenceNumbers));
  const kept = Array.filter(sources, (source) => source.kind === 'coverage' || HashSet.has(referenced, source.number));

  const displayNumbers = MutableHashMap.fromIterable(
    Iterable.map(kept, (source, position) => [source.number, position] as const),
  );

  const renumber = (numbers: readonly number[]): number[] =>
    Array.map(numbers, (number) =>
      Option.getOrThrowWith(MutableHashMap.get(displayNumbers, number), missingCitedEvidenceNumber),
    );

  return {
    bullets: Array.map(bullets, (bullet) => ({ ...bullet, evidenceNumbers: renumber(bullet.evidenceNumbers) })),
    sources: Array.map(kept, (source, position) => ({ ...source, number: position })),
  };
};

// Provider decoding failures surface as `AiError` with an `InvalidOutputError` reason; local citation and shape
// failures use this module's own tags. Everything else, including HTTP status failures, stays a provider error.
const isInvalidProviderOutput = Match.type<unknown>().pipe(
  Match.when(Predicate.isTagged('BriefingInvalidResponseError'), () => true),
  Match.when(Predicate.isTagged('BriefingResponseTooLargeError'), () => true),
  Match.when(
    Predicate.isTagged('AiError'),
    (cause) => 'reason' in cause && Predicate.isTagged(cause.reason, 'InvalidOutputError'),
  ),
  Match.orElse(() => false),
);

const briefingFailure = Match.type<unknown>().pipe(
  Match.when(Cause.isTimeoutError, () => unavailable('timeout')),
  Match.when(isInvalidProviderOutput, () => unavailable('invalid-response')),
  Match.orElse(() => unavailable('provider-error')),
);

const briefingResult = Result.match({
  onSuccess: (briefing: PackageBriefing) => briefing,
  onFailure: briefingFailure,
});

const retryInvalidOutput = Effect.retry({ times: 1, while: isInvalidProviderOutput });

const generationDeadline = Effect.timeout(REQUEST_TIMEOUT);

const projectBriefingResult = Effect.map(briefingResult);

const manualRedirects = Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'manual' });

const boundProviderClient = HttpClient.transform(
  (effect: Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>, httpRequest) =>
    Effect.flatMap(effect, (response) => readBoundedResponse(httpRequest, response)),
);

type BriefingRequest = {
  readonly config: BriefingProviderTarget;
  readonly evidence: BriefingEvidence;
  readonly session: string;
};

const requestBriefing = Effect.fnUntraced(
  function* (request: BriefingRequest) {
    const prompt = Prompt.make([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: Array.join(Array.append(USER_PROMPT_LINES, JSON.stringify(request.evidence)), '\n\n') },
    ]);

    const client = yield* HttpClient.HttpClient;

    const boundedClient = boundProviderClient(client);

    const provider = providerLayer(request.config, request.session).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, boundedClient)),
    );

    // Regenerate once on invalid output; reuse the evidence and prompt, never feed rejected text back to the model.
    return yield* Effect.gen(function* () {
      const response = yield* LanguageModel.generateText({ prompt }).pipe(Effect.provide(provider), manualRedirects);

      if (response.finishReason !== 'stop') return yield* Effect.fail(invalidResponse());

      const bullets = yield* decodeContent(response.text, request.evidence);
      const evidence = collectResponseEvidence(bullets, request.evidence.sources);

      return {
        status: 'available',
        model: request.config.model,
        bullets: evidence.bullets,
        sources: evidence.sources,
      } satisfies PackageBriefing;
    }).pipe(retryInvalidOutput);
  },
  generationDeadline,
  Effect.result,
  projectBriefingResult,
);

// The provider generation boundary: an already-validated packet plus an explicit target. It touches no D1 binding and
// reads no ambient configuration, so a background job can reuse it verbatim.
export const generateBriefing = (
  evidence: BriefingEvidence,
  target: BriefingProviderTarget,
): Effect.Effect<PackageBriefing, never, HttpClient.HttpClient> =>
  requestBriefing({
    config: target,
    evidence,
    session: sha256(`${evidence.packageName}\n${evidence.from}\n${evidence.to}`),
  });
