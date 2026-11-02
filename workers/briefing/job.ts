// The per-evidence-hash job object: one SQLite-backed Durable Object owns generation, D1 reconciliation, dispatch
// recovery, and socket subscribers. The Queue only wakes this object; the packet, the prompt, and the
// provider credential never travel through it.
//
// Ordering rules this file must keep:
// - The bounded packet and the generation are stored before a submission is acknowledged, and the dispatch-recovery
//   alarm is set before the Queue is asked to accept the message.
// - D1 is read before any provider call. A read failure prevents the call; a write failure is never durable success.
// - A terminal commit is first-writer-wins and drops the packet, so a stale owner cannot overwrite a settled job.

import type * as Cloudflare from '@cloudflare/workers-types';
import { DurableObject } from 'cloudflare:workers';
import { Effect, Equivalence, Predicate, String, type Cause } from 'effect';

import { isBriefingStoreFailure, readStoredBriefing } from '../../server/comparison/briefing/store';
import type { BriefingEvidence } from '../../shared/comparison/briefing/briefing.defs';
import type { BriefingJobEvent } from '../../shared/comparison/briefing/briefingJob.defs';
import type { BriefingServiceResult } from '../../shared/comparison/briefing/briefingService.defs';
import type { RateLimitCaller } from '../../shared/request/rateLimit.defs';
import { dispatchBriefingJob } from './jobDispatch';
import {
  alarmBriefingJob,
  commitBriefingUnavailable,
  currentBriefingEvent,
  reconciledBriefingSnapshot,
  runBriefingJob,
  type BriefingLifecycleOwner,
} from './jobLifecycle';
import { awaitJobPromise, runJobPromise } from './jobRuntime';
import { decodeJobRecord, JOB_KEY } from './jobState';
import type { BriefingEnv, BriefingJobMessage, BriefingQueueDelivery, JobRecord, StoredLookup } from './jobState';
import { submitBriefingJob, type BriefingSubmissionOwner } from './jobSubmission';
import {
  briefingTelemetryOptions,
  emitBriefingFlowEvent,
  ensureGenerationTraceContext,
  type BriefingFlowEvent,
  type BriefingFlowFields,
  type BriefingTrigger,
  type GenerationTraceEvent,
} from './jobTrace';

// These globals belong to workerd; keep their types local instead of replacing Node's globals.

type Request = Cloudflare.Request;

type Response = Cloudflare.Response;

type WebSocket = Cloudflare.WebSocket;

declare const Response: typeof Cloudflare.Response;

declare const WebSocketPair: typeof Cloudflare.WebSocketPair;

declare const WebSocket: typeof Cloudflare.WebSocket;

/** The close a settled subscriber sees: a normal closure whose reason says the stream ended, not that it broke. */
const SOCKET_COMPLETE = 1000;

const SOCKET_COMPLETE_REASON = 'briefing complete';

/** The close for a socket this object accepted but could not serve, so a client does not wait on a silent stream. */
const SOCKET_FAILURE = 1011;

const SOCKET_FAILURE_REASON = 'briefing unavailable';

const TEXT_HEADERS = { 'content-type': 'text/plain; charset=utf-8' };

const sameSocketState = Equivalence.strictEqual<number>();

export class BriefingJob extends DurableObject<BriefingEnv> {
  /**
   * Serialises only the decision sections — accepting a submission, claiming the lease, committing a terminal state.
   * Durable Objects interleave every `await`, so without this a simultaneous second submit would enqueue a second
   * message and an expired owner could overwrite a settled job. The provider call deliberately stays outside it.
   */
  #lock: Promise<void> = Promise.resolve();

  // Native scheduling seam: publish the next Promise before awaiting acquisition,
  // and release in finally. Effect programs run inside this queue, not a new semaphore.
  async #synchronized<T>(section: () => Promise<T>): Promise<T> {
    const previous = this.#lock;
    const current = Promise.withResolvers<void>();
    this.#lock = current.promise;
    await previous;

    try {
      return await section();
    } finally {
      current.resolve();
    }
  }

  #waitUntil = this.ctx.waitUntil.bind(this.ctx);

  // The capability table is owner-local; all SDK property reads stay lazy at their original workflow phase.
  readonly #submissionOwner: BriefingSubmissionOwner = {
    objectName: () => this.ctx.id.name,
    env: () => this.env,
    read: () => this.#readRecord(),
    locked: (section) => this.#synchronized(section),
    lookupStored: (hash) => this.#lookupStored(hash),
    ensureTraceContext: (record, event) => this.#ensureTraceContext(record, event),
    dispatch: () => this.#dispatch('submission'),
  };

  readonly #lifecycleOwner: BriefingLifecycleOwner = {
    env: this.#submissionOwner.env,
    read: this.#submissionOwner.read,
    locked: this.#submissionOwner.locked,
    lookupStored: this.#submissionOwner.lookupStored,
    ensureTraceContext: this.#submissionOwner.ensureTraceContext,
    storage: () => this.ctx.storage,
    emit: (event, fields) => this.#emit(event, fields),
    publish: (event) => {
      for (const socket of this.ctx.getWebSockets()) this.#sendFrame(socket, event);
    },
    dispatch: () => this.#dispatch('alarm'),
    waitUntil: this.#waitUntil,
  };

  /** Best-effort and never awaited: a diagnostic write must not extend the job lock or change the result. */
  #emit(event: BriefingFlowEvent, fields: BriefingFlowFields): void {
    emitBriefingFlowEvent(
      event,
      fields,
      briefingTelemetryOptions(this.env.OTEL_EXPORTER_OTLP_ENDPOINT, this.env.OTEL_EXPORTER_OTLP_HEADERS),
      this.#waitUntil,
    );
  }

  #ensureTraceContext(record: JobRecord, event: GenerationTraceEvent) {
    return ensureGenerationTraceContext(
      this.ctx.storage,
      JOB_KEY,
      record,
      event,
      briefingTelemetryOptions(this.env.OTEL_EXPORTER_OTLP_ENDPOINT, this.env.OTEL_EXPORTER_OTLP_HEADERS),
      this.#waitUntil,
    );
  }

  /** The Queue consumer's entry point: one delivery, one fenced generation. */
  run(message: BriefingJobMessage): Promise<BriefingQueueDelivery> {
    return runBriefingJob(this.#lifecycleOwner, message);
  }

  /**
   * A browser's read-only subscription. The public route already checked the method, the path, and the Origin; this
   * object only has to refuse anything that is not an upgrade, refuse a hash it owns no job for, and hand the socket
   * to the runtime. Accepting through `ctx.acceptWebSocket` is what keeps the socket deliverable after this object is
   * evicted — `server.accept()` and `addEventListener` would both defeat hibernation.
   */
  fetch(request: Request): Promise<Response> {
    return runJobPromise(BriefingJob.#fetchEffect.call(this, request));
  }

  static #fetchEffect = Effect.fnUntraced(function* (
    this: BriefingJob,
    request: Request,
  ): Effect.fn.Return<Response, Cause.UnknownError> {
    const upgrade = yield* Effect.sync(() => request.headers.get('Upgrade'));

    if (Predicate.isNullish(upgrade) || !String.Equivalence(String.toLowerCase(upgrade), 'websocket')) {
      return new Response('Upgrade Required', { status: 426, headers: TEXT_HEADERS });
    }

    if (Predicate.isUndefined(yield* awaitJobPromise(() => this.#readRecord()))) {
      return new Response('Not Found', { status: 404, headers: TEXT_HEADERS });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);

    yield* awaitJobPromise(() =>
      this.#synchronized(async () => {
        // Keep the snapshot and its synchronous publication inside the original native lock.
        this.#sendFrame(server, await this.#currentEvent());
      }),
    ).pipe(
      Effect.catch((failure) =>
        Effect.sync(() => server.close(SOCKET_FAILURE, SOCKET_FAILURE_REASON)).pipe(
          Effect.andThen(Effect.fail(failure)),
        ),
      ),
    );

    return new Response(null, { status: 101, webSocket: client });
  });

  /**
   * Frames from a subscriber are deliberately inert. A subscription reads this job and nothing else: no message may
   * create, retry, advance, or enqueue work, so there is no command to implement and no reply to send.
   */
  async webSocketMessage(_socket: WebSocket, _message: string | ArrayBuffer): Promise<void> {
    // Nothing a subscriber sends can change this job.
  }

  /** The runtime completes the close handshake itself; this object keeps no in-memory socket state to clean up. */
  async webSocketClose(_socket: WebSocket, _code: number, _reason: string, _wasClean: boolean): Promise<void> {
    // Subscribers arrive from `ctx.getWebSockets()` when a terminal state is committed, never from a local registry.
  }

  /**
   * The single place a frame reaches a subscriber. A socket that is closing or closed is skipped, so a terminal frame
   * is delivered exactly once even when a subscriber's upgrade races the commit that settles its job, and a settled
   * subscriber is closed so its client stops waiting for another revision.
   */
  #sendFrame(socket: WebSocket, event: BriefingJobEvent): void {
    if (!sameSocketState(socket.readyState, WebSocket.READY_STATE_OPEN)) return;
    // Native JSON and socket I/O complete synchronously before publication releases the job lock.
    socket.send(JSON.stringify(event));

    if (String.Equivalence(event.status, 'available') || String.Equivalence(event.status, 'unavailable')) {
      socket.close(SOCKET_COMPLETE, SOCKET_COMPLETE_REASON);
    }
  }

  /** The private submission path. Returns the cached result, or the queued/running job's current envelope. */
  submit(packet: BriefingEvidence, caller: RateLimitCaller): Promise<BriefingServiceResult> {
    return submitBriefingJob(this.#submissionOwner, packet, caller);
  }

  /** Read-only reconciliation under the same lock used by terminal publication. */
  reconciledSnapshot(): Promise<BriefingJobEvent> {
    return reconciledBriefingSnapshot(this.#lifecycleOwner);
  }

  #currentEvent(): Promise<BriefingJobEvent> {
    return currentBriefingEvent(this.#lifecycleOwner);
  }

  alarm(): Promise<void> {
    return alarmBriefingJob(this.#lifecycleOwner);
  }

  /**
   * Record one dispatch attempt and arm the recovery alarm before the message is sent, so a Queue outage is retried
   * by the alarm rather than leaving the job queued forever. Terminal after `MAX_DISPATCH_ATTEMPTS`.
   */
  // Native forwarding seam for run/alarm callers: the helper owns the Effect
  // workflow; SDK binding reads and the existing Promise completion stay here.
  async #dispatch(trigger: BriefingTrigger): Promise<void> {
    await dispatchBriefingJob(
      {
        storage: this.ctx.storage,
        queue: this.env.BRIEFING_QUEUE,
        read: () => this.#readRecord(),
        locked: (section) => this.#synchronized(section),
        settle: () => commitBriefingUnavailable(this.#lifecycleOwner, 'provider-error', 'dispatch-exhausted'),
        emit: (fields) => this.#emit('briefing.dispatch.decision', fields),
      },
      trigger,
    );
  }

  async #readRecord(): Promise<JobRecord | undefined> {
    // Keep the native storage await outside decoding: platform rejections retain their identity and Promise phase.
    return decodeJobRecord(await this.ctx.storage.get<unknown>(JOB_KEY));
  }

  #lookupStored(hash: string): Promise<StoredLookup> {
    return runJobPromise(BriefingJob.#lookupStoredEffect.call(this, hash));
  }

  static #lookupStoredEffect = Effect.fnUntraced(function* (
    this: BriefingJob,
    hash: string,
  ): Effect.fn.Return<StoredLookup, Cause.UnknownError> {
    return yield* awaitJobPromise(() => readStoredBriefing(this.env.BRIEFINGS_DB, hash)).pipe(
      Effect.map((briefing): StoredLookup =>
        briefing === undefined ? { outcome: 'missing' } : { outcome: 'found', briefing },
      ),
      Effect.catch((cause) =>
        isBriefingStoreFailure(cause.cause) ? Effect.succeed<StoredLookup>({ outcome: 'failed' }) : Effect.fail(cause),
      ),
    );
  });
}
