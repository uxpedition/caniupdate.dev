// The briefing Worker's entrypoints: a private named entrypoint for submission and D1-only result reads, a read-only
// public default export, and the Queue consumer that wakes one job object per delivery. The public surface never
// submits, enqueues, or reads a packet.

import type * as Cloudflare from '@cloudflare/workers-types';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { Array, Cause, Effect, Exit, Match, Option, Predicate, Schema, String } from 'effect';

import { briefingEvidenceHash } from '../../server/comparison/briefing/generation';
import { readStoredBriefing } from '../../server/comparison/briefing/store';
import { BriefingEvidenceSchema } from '../../shared/comparison/briefing/briefing.defs';
import type { AvailablePackageBriefing, BriefingEvidence } from '../../shared/comparison/briefing/briefing.defs';
import type { BriefingServiceResult } from '../../shared/comparison/briefing/briefingService.defs';
import { decodeStoredBriefingResult } from '../../shared/comparison/briefing/storedBriefing.defs';
import type { StoredBriefingResult } from '../../shared/comparison/briefing/storedBriefing.defs';
import { decodeRateLimitCaller, type RateLimitCaller } from '../../shared/request/rateLimit.defs';
import type { TelemetryRuntimeOptions, TelemetryWaitUntil } from '../../shared/telemetry/telemetry';
import { briefingAllowedOrigins } from './allowedOrigins';
import { awaitJobPromise, runJobPromise } from './jobRuntime';
import {
  BriefingSubmissionError,
  decodeQueueJob,
  type BriefingEnv,
  type BriefingJobMessage,
  type BriefingQueueDelivery,
} from './jobState';
import { briefingTelemetryOptions, emitBriefingFlowEvent, type BriefingFlowFields } from './jobTrace';

// Wrangler requires every Durable Object class named by a binding or a migration to be exported from the entrypoint
// module, so the object is re-exported here rather than only from its own module.
export { BriefingJob } from './job';

// These globals belong to workerd; keep their types local instead of replacing Node's globals.
type MessageBatch = Cloudflare.MessageBatch<BriefingJobMessage>;

type Request = Cloudflare.Request;

type Response = Cloudflare.Response;

declare const Response: typeof Cloudflare.Response;

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };

const TEXT_HEADERS = { 'content-type': 'text/plain; charset=utf-8' };

/**
 * The path Task 2 puts in `BriefingSubmission.eventsUrl`. The hash is the evidence digest itself, so a request
 * cannot name a job that belongs to other evidence, and the route owns no way to create one.
 */
const EVENTS_PATH = /^\/api\/briefings\/([0-9a-f]{64})\/events$/;

const decodeEvidence = Schema.decodeUnknownSync(BriefingEvidenceSchema, { errors: 'all' });

// Keep native thrown values at the Worker boundary, rather than exposing Effect's runtime error wrapper.
const unwrapExit = <A, E>(exit: Exit.Exit<A, E>): A => {
  if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);

  return exit.value;
};

const runSync = <A, E>(program: Effect.Effect<A, E>): A => unwrapExit(Effect.runSyncExit(program));

const invalidResponse = () => new BriefingSubmissionError('invalid-response');

const queueDecision = Match.type<BriefingQueueDelivery['delivery']>().pipe(
  Match.withReturnType<BriefingFlowFields>(),
  Match.when('current', () => ({ outcome: 'ack' })),
  Match.orElse((delivery) => ({ outcome: 'ignored', reason: delivery })),
);

const eventPathMatch = String.match(EVENTS_PATH);

const eventHash = Option.flatMap((match: RegExpMatchArray) => Array.get(match, 1));

const storedResult = Match.fn(
  (briefing: AvailablePackageBriefing | undefined, _evidence: BriefingEvidence) => briefing,
).pipe(
  Match.when(undefined, (_briefing, _original, evidence) => ({
    status: 'missing' as const,
    packageName: evidence.packageName,
    from: evidence.from,
    to: evidence.to,
  })),
  Match.orElse((briefing, _original, evidence) => ({
    status: 'available' as const,
    packageName: evidence.packageName,
    from: evidence.from,
    to: evidence.to,
    briefing,
  })),
);

/** One Queue decision: the fixed `queue` operation and trigger are supplied here, never by the caller. */
const emitQueueDecision = (
  fields: BriefingFlowFields,
  options: TelemetryRuntimeOptions,
  waitUntil: TelemetryWaitUntil,
): void => {
  emitBriefingFlowEvent(
    'briefing.queue.decision',
    { ...fields, operation: 'queue', trigger: 'queue' },
    options,
    waitUntil,
  );
};

/**
 * Settles one Queue delivery. A body that is not a job pointer is acked rather than retried; a duplicate or stale
 * generation is acked once the object has classified it; only an unexpected failure is retried. The decoded pointer
 * is the only value the object receives.
 */
const settleQueueDelivery = Effect.fnUntraced(function* (
  message: Cloudflare.Message<BriefingJobMessage>,
  env: BriefingEnv,
  options: TelemetryRuntimeOptions,
  waitUntil: TelemetryWaitUntil,
) {
  const job = decodeQueueJob(message.body);

  if (Predicate.isUndefined(job)) {
    emitQueueDecision({ outcome: 'ignored', reason: 'malformed' }, options, waitUntil);
    message.ack();

    return;
  }

  yield* Effect.gen(function* () {
    // Native await must observe the RPC promise, not call its own `then` directly. Resume with the value
    // rather than returning it through another Promise, which would assimilate a result's `then` again.
    // https://tc39.es/ecma262/#await
    const result = yield* Effect.callback<BriefingQueueDelivery, unknown>((resume) => {
      void (async () => {
        try {
          const jobs = env.BRIEFING_JOBS;
          const result = await jobs.get(jobs.idFromName(job.hash)).run(job);
          resume(Effect.succeed(result));
        } catch (cause) {
          resume(Effect.fail(cause));
        }
      })();
    });

    const { delivery, flow } = result;
    const decision = queueDecision(delivery);

    emitQueueDecision({ ...flow, ...decision }, options, waitUntil);
    message.ack();
  }).pipe(
    // The original recovery region includes result getters, flow projection, diagnostics and the success ack.
    // Malformed ack/decode and retry failures remain outside it.
    Effect.catchCause(() =>
      Effect.sync(() => {
        emitQueueDecision({ outcome: 'retry', reason: 'unexpected' }, options, waitUntil);
        message.retry();
      }),
    ),
  );
});

/**
 * Nuxt's private submission path. It only addresses the job that the decoded packet hashes to; the object itself
 * re-derives and verifies that identity before it stores anything.
 *
 * The envelope crosses the RPC boundary as a native object. workerd attaches its own `Symbol.dispose` on the caller's
 * deserialized result; the Nuxt boundary recognizes and invokes only that lifecycle hook before strictly decoding the
 * application fields.
 */
export class BriefingSubmitter extends WorkerEntrypoint<BriefingEnv> {
  async submit(packet: BriefingEvidence, caller: RateLimitCaller): Promise<BriefingServiceResult> {
    return runSync(BriefingSubmitter.#submitEffect.call(this, packet, caller));
  }

  static #submitEffect = Effect.fnUntraced(function* (
    this: BriefingSubmitter,
    packet: BriefingEvidence,
    caller: RateLimitCaller,
  ) {
    const evidence = yield* Effect.try({ try: () => decodeEvidence(packet), catch: invalidResponse });
    const decodedCaller = yield* Effect.try({ try: () => decodeRateLimitCaller(caller), catch: invalidResponse });
    const jobs = this.env.BRIEFING_JOBS;

    // Return the native RPC value untouched; workerd owns its object lifecycle.
    // https://developers.cloudflare.com/workers/runtime-apis/rpc/lifecycle/
    return jobs.get(jobs.idFromName(briefingEvidenceHash(evidence))).submit(evidence, decodedCaller);
  });

  /** Read only the D1 success row; a miss never looks up or mutates a Durable Object job. */
  async read(packet: BriefingEvidence): Promise<StoredBriefingResult> {
    const evidence = runSync(Effect.try({ try: () => decodeEvidence(packet), catch: invalidResponse }));

    let briefing;

    // Keep the native D1 await and its rejection region separate from synchronous decoding/return.
    // Effect.tryPromise observes `.then` directly; native await need not do so for a native Promise.
    // https://tc39.es/ecma262/#await
    try {
      briefing = await readStoredBriefing(this.env.BRIEFINGS_DB, briefingEvidenceHash(evidence));
    } catch {
      throw new BriefingSubmissionError('cache-error');
    }

    return runSync(
      Effect.try({
        try: () => decodeStoredBriefingResult(storedResult(briefing, evidence)),
        catch: invalidResponse,
      }),
    );
  }
}

/** Ordered public admission; only the accepted branch can address a job, and it only calls fetch. */
const publicSocketResponse = Effect.fnUntraced(function* (request: Request, env: BriefingEnv) {
  if (String.Equivalence(yield* Effect.sync(() => request.method), 'POST')) {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: JSON_HEADERS });
  }

  // URL parsing and response construction belong to the native Web ABI; Effect owns route selection.
  const hash = String.Equivalence(yield* Effect.sync(() => request.method), 'GET')
    ? Option.getOrUndefined(eventHash(eventPathMatch(yield* Effect.sync(() => new URL(request.url).pathname))))
    : undefined;

  if (Predicate.isUndefined(hash)) return new Response('Not Found', { status: 404, headers: TEXT_HEADERS });

  const upgrade = yield* Effect.sync(() => request.headers.get('Upgrade'));

  if (Predicate.isNullish(upgrade) || !String.Equivalence(String.toLowerCase(upgrade), 'websocket')) {
    return new Response('Upgrade Required', { status: 426, headers: TEXT_HEADERS });
  }

  // Read configured origins before the request header. Membership stays byte-for-byte, not URL-normalized.
  const origins = briefingAllowedOrigins(yield* Effect.sync(() => env.BRIEFING_ALLOWED_ORIGIN));

  const origin = yield* Effect.sync(() => request.headers.get('Origin'));

  if (!Array.contains(origins, Predicate.isNullish(origin) ? '' : origin)) {
    return new Response('Forbidden', { status: 403, headers: TEXT_HEADERS });
  }

  // The object owns the native 101/socket response; relay it by identity without decoding or reconstruction.
  // Native RPC await preserves an own `then`; immediate refusals must not gain an extra await turn.
  return yield* awaitJobPromise(() => {
    const jobs = env.BRIEFING_JOBS;

    return jobs.get(jobs.idFromName(hash)).fetch(request);
  });
});

export default {
  /**
   * The public hostname serves exactly one thing: a read-only socket upgrade for a job this Worker already owns.
   * Submissions, dispatched packets, and provider controls stay reachable by binding only, so every request that is
   * not a browser upgrade from one of the configured Origins is refused here — and nothing on this path writes,
   * enqueues, or generates.
   */
  fetch(request: Request, env: BriefingEnv): Promise<Response> {
    return runJobPromise(publicSocketResponse(request, env));
  },

  /** One delivery at a time; the object decides whether this generation still needs work. */
  async queue(batch: MessageBatch, env: BriefingEnv, ctx: Cloudflare.ExecutionContext): Promise<void> {
    const options = briefingTelemetryOptions(env.OTEL_EXPORTER_OTLP_ENDPOINT, env.OTEL_EXPORTER_OTLP_HEADERS);
    const waitUntil = ctx.waitUntil.bind(ctx);

    // Native iteration/await preserves iterator closing and the original delivery phases without copying the batch.
    // https://tc39.es/ecma262/#sec-runtime-semantics-forinofbodyevaluation-lhs-stmt-iterator-lhskind-labelset
    for (const message of batch.messages) {
      unwrapExit(await Effect.runPromiseExit(settleQueueDelivery(message, env, options, waitUntil)));
    }
  },
};
