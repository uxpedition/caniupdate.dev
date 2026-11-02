// The shared Miniflare runtime harness for the briefing Worker's integration suites. Every case runs the real Worker
// bundle, a real SQLite-backed Durable Object, a real Queue producer/consumer and a real D1 database inside one
// Miniflare instance; the `sockets.unit/` suites additionally drive the real hibernating WebSocket API. Faults are
// produced by real mechanisms (a dropped table, a refusing SQLite trigger, a stalled provider response, a disposed or
// evicted runtime); nothing here mocks the state machine.
//
// Test-only code lives in a `test/` directory beside what it exercises and is named for what it does: a
// `*.harness.ts` boots a real runtime and hands back handles plus teardown, a `*.stub.ts` impersonates an external
// system. The `*.unit.ts` suffix is reserved for suites — vitest collects by it, and `test/**` carries the same
// relaxed lint rules those suites get.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type { D1Database, Queue } from '@cloudflare/workers-types';
import { Schema } from 'effect';
import {
  Log,
  LogLevel,
  Miniflare,
  type DispatchFetch,
  type MiniflareWorkerConfig,
  type WebSocket as RuntimeWebSocket,
} from 'miniflare';

import type { AvailablePackageBriefing, BriefingEvidence } from '#shared/comparison/briefing/briefing.defs';
import {
  decodeBriefingJobEvent,
  type BriefingJobEvent,
  type BriefingSubmission,
} from '#shared/comparison/briefing/briefingJob.defs';
import { decodeBriefingServiceResult } from '#shared/comparison/briefing/briefingService.defs';
import { decodeStoredBriefingResult } from '#shared/comparison/briefing/storedBriefing.defs';
import type { StoredBriefingResult } from '#shared/comparison/briefing/storedBriefing.defs';
import type { TraceContext } from '#shared/telemetry/traceContext.defs';

import { briefingEvidenceHash } from '../../../server/comparison/briefing/generation';
import { readStoredBriefing } from '../../../server/comparison/briefing/store';
import { installBriefingSchema } from '../../../test/helpers/briefingDatabase.harness';
import type { BriefingJobMessage } from '../jobState';
import { CLOCK_MODULE, CLOCK_SCRIPT } from './clock.harness';
import { JOB_RECORD_MODULE, JOB_RECORD_SCRIPT } from './jobRecord.harness';
import { FIXTURE_API_KEY, MODEL, SOURCE_ID, providerFixture } from './provider.stub';
import { TERMINAL_PUT_FAULT_MODULE, TERMINAL_PUT_FAULT_SCRIPT } from './terminalPutFault.harness';
import { loadWorkerBundle, type WorkerBundle } from './workerBundle';

/** Any non-null, non-function container: the gate before probing unconverted wire bodies. */
const isContainerObject = Schema.is(
  Schema.Union([Schema.Record(Schema.String, Schema.Unknown), Schema.Array(Schema.Unknown)]),
);

const decodeJson = Schema.decodeUnknownSync(Schema.Json);

const isScalarString = Schema.is(Schema.String);

export const WORKER_NAME = 'can-i-update-local-briefing';

const HARNESS_NAME = 'briefing-submission-harness';

const HARNESS_MODULE = 'harness.js';

const QUEUE_NAME = 'can-i-update-local-briefings';

const D1_ID = 'can-i-update-local-briefings';

export const PUBLIC_URL = 'ws://localhost:8791';

const POLL_MS = 100;

const D1_WAIT_MS = 30_000;

export const JOB_WAIT_MS = 30_000;

/** A window in which an unwanted provider call would have happened, for negative assertions. */
export const QUIET_MS = 2_000;

export const LEASE_WAIT_MS = 150_000;

/**
 * The two configurations `workers/briefing/wrangler.jsonc` declares, mirrored exactly: the default environment is
 * local-only, and `env.stage` is the deployed hostname and site origin. Tests exercise both, because the Origin
 * check is a value, not a constant.
 */
const ENVIRONMENTS = {
  local: {
    publicUrl: PUBLIC_URL,
    requests: 'http://localhost:8791',
    allowedOrigin: 'http://localhost:5173',
  },
  stage: {
    publicUrl: 'wss://stage-briefing.caniupdate.dev',
    requests: 'https://stage-briefing.caniupdate.dev',
    allowedOrigin: 'https://stage.caniupdate.dev',
  },
} as const;

export type BriefingEnvironment = keyof typeof ENVIRONMENTS;

/** Exported so a test can hand one configuration's Origin to another configuration's Worker. */
export const BRIEFING_ENVIRONMENTS = ENVIRONMENTS;

/**
 * Miniflare's own queue broker logs one INFO line per message batch it hands to the consumer
 * (`QUEUE <name> <acked>/<total>`). With this fixture's `maxBatchSize: 1` and `maxBatchTimeout: 0` every send flushes
 * on its own, so counting these lines counts messages that reached the Queue and were delivered — the producer-side
 * counter no other hook exposes. A suite that asserts "zero" also observes a known delivery, so a Miniflare change
 * to this line fails loudly instead of silently reporting nothing. `RecordingLog` receives the message before any
 * terminal colouring, so the line is matched as plain text.
 */
const QUEUE_DELIVERY = new RegExp(String.raw`QUEUE\s+${QUEUE_NAME}\s+(\d+)/(\d+)`);

/** Captures every line the runtime logs, so a test can count real queue deliveries. */
class RecordingLog extends Log {
  readonly lines: string[] = [];

  override logWithLevel(level: LogLevel, message: string): void {
    void level;
    this.lines.push(message);
  }
}

export const packetFor = (packageName: string, from: string, to: string): BriefingEvidence => ({
  packageName,
  from,
  to,
  sources: [
    {
      number: 1,
      id: SOURCE_ID,
      kind: 'fact',
      label: 'Computed Node engine declaration comparison',
      urls: [`https://registry.npmjs.org/${packageName}/${from}`, `https://registry.npmjs.org/${packageName}/${to}`],
      text: JSON.stringify({ changed: true, from: '>=14', to: '>=20' }),
    },
    { number: 2, id: 'coverage', kind: 'coverage', label: 'Evidence coverage and limitations', urls: [], text: '{}' },
  ],
  gaps: ['fixture'],
});

// The private submission entrypoint's address space: the harness Worker holds a real service binding to it.
const HARNESS_SCRIPT = `
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const readBody = async (request) => {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
};
const jobStub = (env, hash) => {
  const jobs = env.BRIEFING_JOBS;
  return jobs.get(jobs.idFromName(hash));
};
const disposeRpcResult = (value) => {
  if (typeof value !== 'object' || value === null) return;
  const disposer = value[Symbol.dispose];
  if (typeof disposer === 'function') disposer.call(value);
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/submit' || url.pathname === '/job-submit') {
      const packet = await readBody(request);
      const caller = { key: url.searchParams.get('caller') ?? 'a'.repeat(64) };
      try {
        const submission =
          url.pathname === '/submit'
            ? await env.BRIEFING_SERVICE.submit(packet, caller)
            : await jobStub(env, url.searchParams.get('hash') ?? '').submit(packet, caller);
        try {
          return json(submission);
        } finally {
          disposeRpcResult(submission);
        }
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : 'submission failed' }, 503);
      }
    }

    if (url.pathname === '/read') {
      const packet = await readBody(request);
      try {
        const result = await env.BRIEFING_SERVICE.read(packet);
        try {
          return json(result);
        } finally {
          disposeRpcResult(result);
        }
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : 'read failed' }, 503);
      }
    }

    if (url.pathname === '/raw-submit') {
      const packet = await readBody(request);
      try {
        const raw = await env.BRIEFING_SERVICE.submit(packet, { key: 'a'.repeat(64) });
        try {
          return json({
            kind: typeof raw,
            symbols:
              typeof raw === 'object' && raw !== null
                ? Reflect.ownKeys(raw).filter((key) => typeof key === 'symbol').map(String)
                : [],
            text: typeof raw === 'string' ? raw : null,
          });
        } finally {
          disposeRpcResult(raw);
        }
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : 'submission failed' }, 503);
      }
    }

    if (url.pathname === '/record') {
      const job = jobStub(env, url.searchParams.get('hash') ?? '');
      if (request.method === 'POST') {
        await job.seedRecord(await readBody(request));
        return json({ stored: true });
      }
      const record = await job.storedRecord();
      try {
        return json(record);
      } finally {
        disposeRpcResult(record);
      }
    }

    if (url.pathname === '/run-job') {
      try {
        const result = await jobStub(env, url.searchParams.get('hash') ?? '').run(await readBody(request));
        try {
          return json(result.event);
        } finally {
          disposeRpcResult(result);
        }
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : 'run failed' }, 503);
      }
    }

    if (url.pathname === '/fire-alarm' && request.method === 'POST') {
      return json(await jobStub(env, url.searchParams.get('hash') ?? '').fireNextAlarm());
    }

    if (url.pathname === '/alarm-completions') {
      return json(await jobStub(env, url.searchParams.get('hash') ?? '').completedAlarms());
    }

    if (url.pathname === '/job') {
      try {
        return json(await jobStub(env, url.searchParams.get('hash') ?? '').reconciledSnapshot());
      } catch {
        return json({ error: 'no job' }, 404);
      }
    }

    return json({ error: 'Not found' }, 404);
  },
};
`;

export type SubmitResult = {
  readonly httpStatus: number;
  readonly submission: BriefingSubmission | undefined;
  readonly generationContext?: TraceContext;
  readonly error: string | undefined;
};

export type StoredBriefingReadResult = {
  readonly httpStatus: number;
  readonly result: StoredBriefingResult | undefined;
  readonly error: string | undefined;
};

/**
 * What the `BriefingSubmitter` entrypoint answered across the service binding, before the harness serializes only
 * application data: its `typeof`, any own symbol keys, and its text value if it regresses to the removed text
 * contract. Symbol keys are reported separately because `json()` drops workerd's own `Symbol.dispose` decoration.
 */
export type RawSubmission = {
  readonly httpStatus: number;
  /** `typeof` the value the entrypoint returned; a contract-conforming answer is `'object'`. */
  readonly kind: string | undefined;
  /** Own symbol keys the runtime exposes on its native object result. */
  readonly symbols: readonly string[];
  /** Set only for a legacy text result, which the native contract must not return. */
  readonly text: string | undefined;
  readonly error: string | undefined;
};

/** The queued/running envelope, narrowed: tests assert hashes and revisions, which only a pending job carries. */
export function pendingOf(result: SubmitResult): Extract<BriefingSubmission, { status: 'queued' | 'running' }> {
  const { submission } = result;

  if (submission === undefined || submission.status === 'available') {
    throw new Error(`Expected a queued or running submission, received ${JSON.stringify(result)}`);
  }

  return submission;
}

export type RuntimeFixture = {
  readonly database: D1Database;
  readonly queue: Queue<BriefingJobMessage> | undefined;
  /** This runtime's raw `BRIEFING_ALLOWED_ORIGIN`: one Origin, unless a case overrode it with a list. */
  readonly allowedOrigin: string;
  /** The absolute public route a browser dials for this hash, built from this runtime's `BRIEFING_PUBLIC_URL`. */
  eventsUrl(hash: string): string;
  /** Queue messages this runtime's own broker delivered to the consumer; see `QUEUE_DELIVERY`. */
  queueDeliveries(): number;
  /** Successfully acknowledged messages, counted only after the real Queue consumer returned. */
  queueAcknowledgements(): number;
  /** Structured records emitted by Worker isolates, captured through Miniflare's log callback. */
  structuredLogs(): readonly string[];
  /** One request against the public hostname, through the real runtime, exactly as a browser sends it. */
  publicFetch: DispatchFetch;
  // The harness adapter reports response bodies unconverted: asserting the wire contract itself is the point, so the
  // fixture decoders validate only the response shapes they use.
  submit<T>(packet: T, caller?: string): Promise<SubmitResult>;
  /** Read the service binding's durable D1 result without going through the job object. */
  read<T>(packet: T): Promise<StoredBriefingReadResult>;
  /** The same real service-binding call, reported unconverted so a test can assert the wire contract itself. */
  rawSubmit<T>(packet: T): Promise<RawSubmission>;
  submitToJob<T>(hash: string, packet: T): Promise<SubmitResult>;
  jobEvent(hash: string): Promise<BriefingJobEvent | undefined>;
  seedJobRecord<T>(hash: string, record: T): Promise<void>;
  storedJobRecord(hash: string): Promise<Schema.Json>;
  runJob(hash: string, generationId: number): Promise<{ status: number; body: Schema.Json }>;
  publicPost<T>(url: string, body: T): Promise<{ status: number; text: string }>;
  /**
   * Miniflare's real object eviction: workerd deactivates the object and, because hibernation is requested, keeps its
   * accepted sockets attached for whatever wakes it next. This is the eviction a production runtime performs on its
   * own, not a second object standing in for one.
   */
  evictJob(hash: string): Promise<void>;
  /** Advance the test-only Worker clock to this job's persisted deadline and request native alarm delivery. */
  fireNextAlarm(hash: string): Promise<void>;
  dispose(): Promise<void>;
};

export type RuntimeOptions = {
  readonly stateDir: string;
  readonly generationLimit?: number;
  /** Loopback capture only when a local smoke needs actual Worker OTLP output. */
  readonly telemetryEndpoint?: string;
  /** A runtime started without the three AI settings, to prove D1 reuse needs no provider configuration. */
  readonly aiConfig?: boolean;
  readonly producer?: boolean;
  readonly consumer?: boolean;
  /** Opt in to test-only clock control; native real-time guards leave this unset. */
  readonly controlledTime?: boolean;
  /** Refuse one terminal put in a test-only job subclass; used without clock control. */
  readonly terminalPutFailure?: boolean;
  /** Add native persisted-record controls only for record-boundary regression cases. */
  readonly jobRecordControl?: boolean;
  /** Off when a case deliberately removed the table and the restart must observe that state. */
  readonly installSchema?: boolean;
  /** Which shipped configuration's vars to run with. Defaults to the local default environment. */
  readonly environment?: BriefingEnvironment;
  /**
   * The raw `BRIEFING_ALLOWED_ORIGIN` value, when a case needs a list — or an empty list — instead of the shipped
   * single Origin.
   */
  readonly allowedOrigin?: string;
};

const configureFixtureTelemetry = (
  env: NonNullable<MiniflareWorkerConfig['env']>,
  endpoint: string | undefined,
): void => {
  if (endpoint === undefined) return;
  const url = new URL(endpoint);

  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Smoke telemetry requires a loopback HTTP collector without credentials');
  env.OTEL_EXPORTER_OTLP_ENDPOINT = { type: 'text', value: url.href.replace(/\/$/, '') };
};

function fixtureManifest(modules: WorkerBundle, options: RuntimeOptions): MiniflareWorkerConfig['manifest'] {
  if (options.jobRecordControl) {
    return {
      mainModule: JOB_RECORD_MODULE,
      modules: { ...modules, [JOB_RECORD_MODULE]: { type: 'esm', contents: JOB_RECORD_SCRIPT } },
    };
  }

  if (options.terminalPutFailure) {
    return {
      mainModule: TERMINAL_PUT_FAULT_MODULE,
      modules: { ...modules, [TERMINAL_PUT_FAULT_MODULE]: { type: 'esm', contents: TERMINAL_PUT_FAULT_SCRIPT } },
    };
  }

  if (options.controlledTime) {
    return {
      mainModule: CLOCK_MODULE,
      modules: { ...modules, [CLOCK_MODULE]: { type: 'esm', contents: CLOCK_SCRIPT } },
    };
  }

  return { mainModule: 'index.js', modules };
}

export async function startRuntime(options: RuntimeOptions): Promise<RuntimeFixture> {
  const modules = await loadWorkerBundle();
  const environment = ENVIRONMENTS[options.environment ?? 'local'];
  const allowedOrigin = options.allowedOrigin ?? environment.allowedOrigin;
  const log = new RecordingLog(LogLevel.INFO);
  const structuredLogs: string[] = [];

  // Miniflare 5 declares every environment entry as a binding, so plain variables use the `text` variant.
  const briefingEnv: NonNullable<MiniflareWorkerConfig['env']> = {
    BRIEFINGS_DB: { type: 'd1', id: D1_ID },
    BRIEFING_GENERATION_LIMITER: {
      type: 'rate-limit',
      namespace: '1002',
      simple: { limit: options.generationLimit ?? 1000, period: 60 },
    },
    BRIEFING_PUBLIC_URL: { type: 'text', value: environment.publicUrl },
    BRIEFING_ALLOWED_ORIGIN: { type: 'text', value: allowedOrigin },
  };

  if (options.producer !== false) briefingEnv.BRIEFING_QUEUE = { type: 'queue', name: QUEUE_NAME };

  configureFixtureTelemetry(briefingEnv, options.telemetryEndpoint);

  if (options.aiConfig !== false) {
    briefingEnv.AI_BRIEFING_ENDPOINT = { type: 'text', value: providerFixture().endpoint };
    briefingEnv.AI_BRIEFING_API_KEY = { type: 'text', value: FIXTURE_API_KEY };
    briefingEnv.AI_BRIEFING_MODEL = { type: 'text', value: MODEL };
  }

  const briefingConfig: MiniflareWorkerConfig = {
    name: WORKER_NAME,
    compatibilityDate: '2026-09-16',
    compatibilityFlags: ['nodejs_compat', 'no_nodejs_compat_v2'],
    env: {
      ...briefingEnv,
      BRIEFING_JOBS: { type: 'durable-object', worker: WORKER_NAME, exportName: 'BriefingJob' },
    },
    exports: { BriefingJob: { type: 'durable-object', storage: 'sqlite' } },
    manifest: fixtureManifest(modules, options),
  };

  // Only a consumer runtime declares the queue trigger; a producer-only runtime leaves `triggers` absent.
  if (options.consumer !== false) {
    briefingConfig.triggers = [{ type: 'queue', name: QUEUE_NAME, maxBatchSize: 1, maxBatchTimeout: 0, maxRetries: 2 }];
  }

  const runtime = new Miniflare({
    log,
    handleStructuredLogs: ({ message }) => structuredLogs.push(message),
    resourcePersistencePath: options.stateDir,
    workers: [
      {
        config: briefingConfig,
      },
      {
        config: {
          name: HARNESS_NAME,
          compatibilityDate: '2026-09-16',
          compatibilityFlags: ['nodejs_compat', 'no_nodejs_compat_v2'],
          env: {
            BRIEFING_SERVICE: { type: 'worker', worker: WORKER_NAME, exportName: 'BriefingSubmitter' },
            BRIEFING_JOBS: { type: 'durable-object', worker: WORKER_NAME, exportName: 'BriefingJob' },
          },
          manifest: {
            mainModule: HARNESS_MODULE,
            modules: { [HARNESS_MODULE]: { type: 'esm', contents: HARNESS_SCRIPT } },
          },
        },
      },
    ],
  });

  try {
    const worker = await runtime.getWorker(WORKER_NAME);
    const harness = await runtime.getWorker(HARNESS_NAME);
    const database: D1Database = await runtime.getD1Database('BRIEFINGS_DB', WORKER_NAME);

    const queue: Queue<BriefingJobMessage> | undefined =
      options.producer === false
        ? undefined
        : await runtime.getQueueProducer<BriefingJobMessage>('BRIEFING_QUEUE', WORKER_NAME);

    if (options.installSchema !== false) await installBriefingSchema(database);

    // These helpers pass wire bodies through to and from the real runtime unconverted; the wrapped decoders below
    // validate only the shapes a test asserts on (BriefingServiceResult / RawSubmission), never the transport itself.
    const callHarness = async <T>(path: string, body: T): Promise<{ status: number; body: Schema.Json }> => {
      const response = await harness.fetch(`https://harness.test${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

      return { status: response.status, body: decodeJson(await response.json()) };
    };

    const rejectionReason = (body: Schema.Json): string => {
      if (!isContainerObject(body) || !('error' in body)) return '';

      return String(body.error);
    };

    const readSubmitResult = (status: number, body: Schema.Json): SubmitResult => {
      if (status !== 200) {
        return { httpStatus: status, submission: undefined, error: rejectionReason(body) };
      }

      const result = decodeBriefingServiceResult(body);
      const settled = { httpStatus: status, submission: result.submission, error: undefined };

      return result.generationContext === undefined
        ? settled
        : { ...settled, generationContext: result.generationContext };
    };

    const readStoredBriefingServiceResult = (status: number, body: Schema.Json): StoredBriefingReadResult => {
      if (status !== 200) return { httpStatus: status, result: undefined, error: rejectionReason(body) };

      return { httpStatus: status, result: decodeStoredBriefingResult(body), error: undefined };
    };

    const readRawSubmission = (status: number, body: Schema.Json): RawSubmission => {
      if (status !== 200 || !isContainerObject(body)) {
        return {
          httpStatus: status,
          kind: undefined,
          symbols: [],
          text: undefined,
          error: rejectionReason(body),
        };
      }

      return {
        httpStatus: status,
        kind: 'kind' in body && isScalarString(body.kind) ? body.kind : undefined,
        symbols: 'symbols' in body && Array.isArray(body.symbols) ? body.symbols.map((symbol) => String(symbol)) : [],
        text: 'text' in body && isScalarString(body.text) ? body.text : undefined,
        error: undefined,
      };
    };

    return {
      database,
      queue,
      allowedOrigin,
      eventsUrl: (hash: string): string => `${environment.requests}/api/briefings/${hash}/events`,
      queueDeliveries: (): number => log.lines.filter((line) => QUEUE_DELIVERY.test(line)).length,
      queueAcknowledgements: (): number =>
        log.lines.reduce((total, line) => total + Number(QUEUE_DELIVERY.exec(line)?.[1] ?? 0), 0),
      structuredLogs: (): readonly string[] => structuredLogs,
      publicFetch: (input, init) => runtime.dispatchFetch(input, init),
      async submit<T>(packet: T, caller = 'a'.repeat(64)): Promise<SubmitResult> {
        const { status, body } = await callHarness(`/submit?caller=${encodeURIComponent(caller)}`, packet);

        return readSubmitResult(status, body);
      },
      async read<T>(packet: T): Promise<StoredBriefingReadResult> {
        const { status, body } = await callHarness('/read', packet);

        return readStoredBriefingServiceResult(status, body);
      },
      async rawSubmit<T>(packet: T): Promise<RawSubmission> {
        const { status, body } = await callHarness('/raw-submit', packet);

        return readRawSubmission(status, body);
      },
      async submitToJob<T>(hash: string, packet: T): Promise<SubmitResult> {
        const { status, body } = await callHarness(`/job-submit?hash=${hash}`, packet);

        return readSubmitResult(status, body);
      },
      async seedJobRecord<T>(hash: string, record: T): Promise<void> {
        const { status } = await callHarness(`/record?hash=${hash}`, record);

        if (status !== 200) throw new Error('Record fixture write failed');
      },
      async storedJobRecord(hash: string): Promise<Schema.Json> {
        const response = await harness.fetch(`https://harness.test/record?hash=${hash}`);

        return decodeJson(await response.json());
      },
      runJob: (hash: string, generationId: number) => callHarness(`/run-job?hash=${hash}`, { hash, generationId }),
      async jobEvent(hash: string): Promise<BriefingJobEvent | undefined> {
        const response = await harness.fetch(`https://harness.test/job?hash=${hash}`);

        if (response.status !== 200) return undefined;

        return decodeBriefingJobEvent(await response.json());
      },
      async publicPost<T>(url: string, body: T): Promise<{ status: number; text: string }> {
        const response = await worker.fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });

        return { status: response.status, text: await response.text() };
      },
      async evictJob(hash: string): Promise<void> {
        await runtime.unsafeEvictDurableObject(WORKER_NAME, 'BriefingJob', { name: hash, webSockets: 'hibernate' });
      },
      async fireNextAlarm(hash: string): Promise<void> {
        if (!options.controlledTime) throw new Error('This runtime has no controlled clock');

        const response = await harness.fetch(`https://harness.test/fire-alarm?hash=${hash}`, { method: 'POST' });

        if (response.status !== 200) throw new Error(`Alarm control failed: ${await response.text()}`);

        const decodeCompletion = Schema.decodeUnknownSync(Schema.Natural);
        const before = decodeCompletion(await response.json());

        await waitFor(
          async () => {
            const completed = await harness.fetch(`https://harness.test/alarm-completions?hash=${hash}`);

            if (completed.status !== 200) throw new Error(`Alarm completion failed: ${await completed.text()}`);

            return decodeCompletion(await completed.json()) > before ? true : undefined;
          },
          JOB_WAIT_MS,
          `the native alarm handler for ${hash}`,
        );
      },
      dispose: () => runtime.dispose(),
    };
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}

/**
 * Park a generation in `running` behind a stalled provider call and kill its runtime before it can commit, which is
 * the crash every restart case starts from. The fault is real — a stalled response and a disposed runtime — so no
 * part of it needs a hook in the Worker.
 */
export async function crashRunningGeneration(stateDir: string, packet: BriefingEvidence): Promise<string> {
  const hash = briefingEvidenceHash(packet);
  const fixture = providerFixture();

  fixture.setMode({ kind: 'stall' });
  const crashed = await startRuntime({ stateDir });

  try {
    const parked = await crashed.submit(packet);

    if (parked.submission?.status !== 'queued') {
      throw new Error(`Expected the crash fixture to park this submission as queued: ${JSON.stringify(parked)}`);
    }

    await waitFor(
      async () => (fixture.requestsFor(packet.packageName) >= 1 ? true : undefined),
      JOB_WAIT_MS,
      'the provider call',
    );
    await waitForJobEvent(crashed, hash, (event) => event.status === 'running');
  } finally {
    await crashed.dispose();
    fixture.setMode({ kind: 'valid' });
    fixture.releaseStalls();
  }

  return hash;
}

/** A bounded condition wait: the same shape the brief specifies for `waitForStoredBriefing`. */
export async function waitFor<T>(read: () => Promise<T | undefined>, timeoutMs: number, label: string): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;

  for (;;) {
    try {
      const value = await read();

      if (value !== undefined) return value;
    } catch (error) {
      lastError = error;
    }

    if (Date.now() >= deadline) {
      const last = lastError instanceof Error ? lastError.message : String(lastError);
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label} (last: ${last})`, { cause: lastError });
    }

    await delay(POLL_MS);
  }
}

export async function waitForStoredBriefing(
  database: D1Database,
  hash: string,
  timeoutMs = D1_WAIT_MS,
): Promise<AvailablePackageBriefing> {
  return await waitFor(async () => await readStoredBriefing(database, hash), timeoutMs, `the stored briefing ${hash}`);
}

export async function waitForJobEvent(
  fixture: RuntimeFixture,
  hash: string,
  predicate: (event: BriefingJobEvent) => boolean,
  timeoutMs = JOB_WAIT_MS,
): Promise<BriefingJobEvent> {
  return await waitFor(
    async () => {
      const event = await fixture.jobEvent(hash);

      // Throwing rather than returning undefined keeps the last observed event in the timeout's cause.
      if (event === undefined) throw new Error('no job record for this hash');

      if (!predicate(event)) throw new Error(`job event is ${JSON.stringify(event)}`);

      return event;
    },
    timeoutMs,
    `a job event for ${hash}`,
  );
}

const stateDirs: string[] = [];

export async function openStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'briefing-state-'));
  stateDirs.push(dir);

  return dir;
}

export async function removeStateDirs(): Promise<void> {
  await Promise.all(stateDirs.map(async (dir) => await rm(dir, { recursive: true, force: true })));
}

/** The close a terminal briefing's subscriber receives: the canonical completion the browser is meant to see. */
export const CLOSE = { code: 1000, reason: 'briefing complete' };

/** One browser-side subscription: the handshake status, the text frames in arrival order, and the server's close. */
export type Subscription = {
  readonly status: number;
  /** Text frames exactly as the Worker sent them; a non-text frame reads as `[binary]` so a decoder failure is loud. */
  readonly frames: readonly string[];
  /** Resolves with the close the server sent; it only settles once the server closes. */
  readonly closed: Promise<{ readonly code: number; readonly reason: string }>;
  /** The frames decoded as `BriefingJobEvent` envelopes; an illegal frame throws rather than being ignored. */
  events(): BriefingJobEvent[];
  send(message: string): void;
  close(): void;
};

/**
 * Dial the public read-only route for one hash exactly as a browser on the allowed origin would: an upgrade request
 * carrying `Origin`, through the real runtime, then the standard WebSocket API. A refused handshake throws, because a
 * case that expects one asserts on `publicFetch` instead. Returns once the first frame has arrived, so a caller reads
 * `frames` without racing the server.
 */
export async function subscribe(
  fixture: RuntimeFixture,
  hash: string,
  origin: string = fixture.allowedOrigin,
): Promise<Subscription> {
  const response = await fixture.publicFetch(fixture.eventsUrl(hash), {
    headers: { Upgrade: 'websocket', Origin: origin },
  });

  const socket: RuntimeWebSocket | null = response.webSocket;

  if (socket === null) {
    throw new Error(`The public route refused the upgrade for ${hash} with status ${response.status}`);
  }

  const frames: string[] = [];
  const closed = Promise.withResolvers<{ code: number; reason: string }>();
  socket.accept();
  socket.addEventListener('message', (event) => {
    frames.push(isScalarString(event.data) ? event.data : '[binary]');
  });
  socket.addEventListener('close', (event) => {
    closed.resolve({ code: event.code, reason: event.reason });
  });

  await waitFor(async () => frames.at(0), JOB_WAIT_MS, `the first frame the public route sent for ${hash}`);

  return {
    status: response.status,
    frames,
    closed: closed.promise,
    events: (): BriefingJobEvent[] => frames.map((frame) => decodeBriefingJobEvent(JSON.parse(frame))),
    send: (message: string): void => socket.send(message),
    close: (): void => socket.close(1000, 'test closed'),
  };
}
