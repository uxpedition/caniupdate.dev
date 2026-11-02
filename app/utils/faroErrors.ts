import {
  BaseTransport,
  ErrorsInstrumentation,
  InternalLoggerLevel,
  TransportItemType,
  initializeFaro,
} from '@grafana/faro-web-sdk';
import type {
  APIEvent,
  ExceptionEvent,
  ExceptionEventExtended,
  ExceptionStackFrame,
  Faro,
  PushErrorOptions,
  Stacktrace,
  TransportItem,
} from '@grafana/faro-web-sdk';
import {
  Array as Arr,
  Boolean as Bool,
  Effect,
  Iterable,
  Match,
  Option,
  Predicate,
  Schema,
  String as Str,
} from 'effect';
import { constFalse, constNull, constTrue, constUndefined, constVoid } from 'effect/Function';

import type { TelemetryRuntime } from '#shared/telemetry/telemetry';
import { sanitizeErrorAttribute } from '#shared/telemetry/telemetryError';

import { addErrorAttribute, safeExceptionEvent, safeStackFrames, stackLocations } from './faroErrorProjection';

export type FaroErrorOptions = { readonly source?: string; readonly fatal?: boolean };

type SafeErrorLog = { readonly attributes: Readonly<Record<string, string>> };

type FaroState = {
  active: boolean;
  errorSources: WeakMap<Error, string | undefined>;
  eventSources: WeakMap<object, string>;
  errors: WeakSet<Error>;
  faro: Faro | undefined;
  handle: FaroErrorsAdapter | undefined;
  runtime: TelemetryRuntime | undefined;
  queue: SafeErrorLog[];
};

export type FaroErrorsAdapter = {
  attachRuntime(runtime: TelemetryRuntime): void;
  /** True means handled or already deduplicated; it does not confirm downstream export. */
  captureError(error: Error, options?: FaroErrorOptions): boolean;
  stop(): void;
};

const QUEUE_LIMIT = 32;

const isScalarString = Schema.is(Schema.String);

const STATE_KEY = 'can-i-update-faro-errors';

const APP_IDENTITY = { name: 'can-i-update-browser' } as const;

type HotData = { 'can-i-update-faro-errors'?: FaroState };

type HotModule = { readonly data: HotData; dispose(callback: (data: HotData) => void): void };

// Native weak identity is required: strong Effect collections would retain original private Errors.
const createState = (): FaroState => ({
  active: false,
  errorSources: new WeakMap(),
  eventSources: new WeakMap(),
  errors: new WeakSet(),
  faro: undefined,
  handle: undefined,
  runtime: undefined,
  queue: [],
});

// Vite owns replacement/disposal; reuse the SDK, handle and weak identities across HMR.
const hot: HotModule | undefined = import.meta.hot;

const savedState: FaroState | undefined = hot?.data[STATE_KEY];

const state = Option.getOrElse(Option.fromNullishOr(savedState), createState);

hot?.dispose((data) => {
  data[STATE_KEY] = state;
});

/** Exception payloads are the only API events carrying a string `value`; the transport decides by item type. */
const isExceptionEvent = (payload: APIEvent): payload is ExceptionEventExtended =>
  'value' in payload && isScalarString(payload.value);

const logEventType = Match.fn((event: ExceptionEvent) => isScalarString(event.type)).pipe(
  Match.when(true, (_scalar, event) => event.type),
  Match.orElse(constUndefined),
);

const nonEmptyFrames = Option.liftPredicate(Arr.isReadonlyArrayNonEmpty<ExceptionStackFrame>);

const addStackAttribute = Match.fn((event: ExceptionEvent, _attributes: Record<string, string>) => event).pipe(
  Match.when(
    (event): event is ExceptionEvent & { stacktrace: Stacktrace } => event.stacktrace !== undefined,
    (event, _event, attributes) => {
      Option.gen(function* () {
        const frames = yield* nonEmptyFrames(safeStackFrames(event.stacktrace.frames));
        addErrorAttribute(attributes, 'exception.stacktrace', stackLocations(frames));
      });
    },
  ),
  Match.orElse(constVoid),
);

const toSafeLog = (event: ExceptionEvent, current: FaroState): SafeErrorLog => {
  const attributes: Record<string, string> = {};
  addErrorAttribute(attributes, 'exception.type', logEventType(event));
  addStackAttribute(event, attributes);
  addErrorAttribute(attributes, 'error.source', current.eventSources.get(event));

  return { attributes };
};

const evictOverflow = Match.fn((current: FaroState) => current.queue.length).pipe(
  Match.when(QUEUE_LIMIT, (_length, current) => {
    current.queue.shift();
  }),
  Match.orElse(constVoid),
);

const dispatchActive = Match.fn((current: FaroState, _log: SafeErrorLog) => current).pipe(
  Match.when(
    (current): current is FaroState & { runtime: TelemetryRuntime } => current.runtime !== undefined,
    (current, _current, log) => {
      try {
        current.runtime.runFork(Effect.logError('runtime.error').pipe(Effect.annotateLogs(log.attributes)));
      } catch {
        // A disposed diagnostic runtime must not recurse into error capture.
      }
    },
  ),
  Match.orElse((current, _current, log) => {
    // Faro's synchronous transport owns this in-place FIFO; do not add a second runtime or copy its entries.
    evictOverflow(current);
    current.queue.push(log);
  }),
);

const dispatch = Match.fn((current: FaroState, _log: SafeErrorLog) => Bool.not(current.active)).pipe(
  Match.when(true, constVoid),
  Match.orElse((_inactive, current, log) => dispatchActive(current, log)),
);

const transportItems = Match.type<TransportItem | TransportItem[]>().pipe(
  Match.when(
    (items: TransportItem | TransportItem[]): items is TransportItem[] => Arr.isArray(items),
    (items) => items,
  ),
  Match.orElse((item) => Arr.of(item)),
);

const isTransportException = (item: TransportItem): item is TransportItem<ExceptionEventExtended> =>
  item.type === TransportItemType.EXCEPTION && isExceptionEvent(item.payload);

const sendTransportItem = Match.fn((item: TransportItem, _current: FaroState) => item).pipe(
  Match.when(isTransportException, (item, _item, current) => {
    try {
      dispatch(current, toSafeLog(item.payload, current));
    } catch {
      // Malformed Faro events are diagnostic-only and are discarded locally.
    }
  }),
  Match.orElse(constVoid),
);

const sendTransport = Match.fn((current: FaroState, _items: TransportItem | TransportItem[]) =>
  Bool.not(current.active),
).pipe(
  Match.when(true, constVoid),
  Match.orElse((_inactive, current, items) => {
    try {
      Iterable.forEach(transportItems(items), (item) => sendTransportItem(item, current));
    } catch {
      // Preserve the SDK's outer iterator/admission failure phase.
    }
  }),
);

// The SDK callback stays synchronous, with separate outer iterator/guard and per-item catch phases.
class FaroErrorTransport extends BaseTransport {
  readonly name = 'can-i-update:faro-errors';
  readonly version = '1';

  constructor(private readonly current: FaroState) {
    super();
  }

  send(items: TransportItem | TransportItem[]): void {
    sendTransport(this.current, items);
  }
}

const isPrimitiveRejection = Str.startsWith('Non-Error promise rejection captured with value:');

const primitiveRejection = Predicate.and(
  (event: ExceptionEventExtended) => isScalarString(event.value),
  (event: ExceptionEventExtended) => isPrimitiveRejection(event.value),
);

const rejectionProse = Match.fn(primitiveRejection).pipe(
  Match.when(true, (_primitive, event) => event.value),
  Match.orElse(constUndefined),
);

// Faro labels primitive rejections; Error rejections retain their exception name.
const retainedRejectionEvent = Match.fn(rejectionProse).pipe(
  Match.when(undefined, constNull),
  Match.orElse((_prose, event): TransportItem => {
    const safeEvent = safeExceptionEvent(event);
    state.eventSources.set(safeEvent, 'browser.rejection');

    return { type: TransportItemType.EXCEPTION, payload: safeEvent, meta: {} };
  }),
);

const browserSource = () => 'browser';

const knownExceptionSource = Match.fn((error: Error) => state.errorSources.has(error)).pipe(
  Match.when(true, (_known, error) => state.errorSources.get(error)),
  Match.orElse(browserSource),
);

const exceptionSource = Match.type<Error | undefined>().pipe(
  Match.when(undefined, browserSource),
  Match.orElse(knownExceptionSource),
);

const sanitizeSource = Option.flatMap((source: string) =>
  Option.fromUndefinedOr(sanitizeErrorAttribute('error.source', source)),
);

// SDK originals retain native instanceof and conditional second-getter semantics.
const originalSdkError = Match.fn((event: ExceptionEventExtended) => event.originalError instanceof Error).pipe(
  Match.when(true, (_native, event) => event.originalError),
  Match.orElse(constUndefined),
);

const seenError = (error: Error): boolean => state.errors.has(error);

const capturedOriginal = Option.exists<Error>(seenError);

const rememberError = Option.map((error: Error) => {
  state.errors.add(error);
});

const rememberSource = Match.fn((_event: ExceptionEvent, source: string | undefined) => source).pipe(
  Match.when(undefined, constVoid),
  Match.orElse((source, event) => {
    state.eventSources.set(event, source);
  }),
);

const retainedExceptionEvent = Match.fn(originalSdkError).pipe(
  Match.when((original) => capturedOriginal(Option.fromUndefinedOr(original)), constNull),
  Match.orElse((original, event): TransportItem => {
    const rawSource = exceptionSource(original);
    const safeSource = Option.getOrUndefined(sanitizeSource(Option.fromUndefinedOr(rawSource)));
    const safeEvent = safeExceptionEvent(event);
    rememberSource(safeEvent, safeSource);
    rememberError(Option.fromUndefinedOr(original));

    return { type: TransportItemType.EXCEPTION, payload: safeEvent, meta: {} };
  }),
);

const retainException = Match.type<string>().pipe(
  Match.when('UnhandledRejection', () => retainedRejectionEvent),
  Match.orElse(() => retainedExceptionEvent),
);

const activeException = (item: TransportItem): item is TransportItem<ExceptionEventExtended> =>
  state.active && isExceptionEvent(item.payload);

const retainItem = Match.type<TransportItem>().pipe(
  Match.when(activeException, (item) => retainException(item.payload.type)(item.payload)),
  Match.orElse(constNull),
);

const beforeSend = (item: TransportItem): TransportItem | null => {
  try {
    return retainItem(item);
  } catch {
    return null;
  }
};

const flushQueuedLog = (log: SafeErrorLog): void => dispatch(state, log);

const attachRuntime = Match.fn((_runtime: TelemetryRuntime) => Bool.not(state.active)).pipe(
  Match.when(true, constVoid),
  Match.orElse((_inactive, runtime) => {
    state.runtime = runtime;
    // Detach before delivery; each synchronous dispatch reads the live active/runtime state again.
    Iterable.forEach(state.queue.splice(0), flushQueuedLog);
  }),
);

const captureSource = Match.type<FaroErrorOptions>().pipe(
  Match.when(
    (options): options is FaroErrorOptions & { source: string } => options.source !== undefined,
    (options) => sanitizeErrorAttribute('error.source', options.source),
  ),
  Match.orElse(constUndefined),
);

const withFatal = Match.fn((pushOptions: PushErrorOptions, options: FaroErrorOptions) => options).pipe(
  Match.when(
    (options): options is FaroErrorOptions & { fatal: boolean } => options.fatal !== undefined,
    (options, pushOptions) => ({ ...pushOptions, fatal: options.fatal }),
  ),
  Match.orElse((_options, pushOptions) => pushOptions),
);

type InitializedFaroState = FaroState & { faro: Faro };

const captureOnce = Match.fn((current: InitializedFaroState, error: Error, _options: FaroErrorOptions) =>
  current.errors.has(error),
).pipe(
  Match.when(true, constTrue),
  Match.orElse((_seen, current, error, options) => {
    const source = captureSource(options);
    current.errorSources.set(error, source);

    try {
      const pushOptions = { originalError: error, skipDedupe: true };
      // Keep callee/receiver lookup before the fatal option's conditional getters.
      current.faro.api.pushError(error, withFatal(pushOptions, options));

      return true;
    } catch {
      // Application errors remain application errors if Faro rejects an adapter event.
      return false;
    }
  }),
);

// Native instanceof is Faro's Error identity contract, not duck-typed validation.
const activeError = Option.liftPredicate(
  Predicate.and(
    (_error: Error) => state.active,
    (error: Error) => error instanceof Error,
  ),
);

const initializedFaro = Option.liftPredicate(
  (current: FaroState): current is InitializedFaroState => current.faro !== undefined,
);

const captureError = (error: Error, options: FaroErrorOptions = {}): boolean =>
  Option.getOrElse(
    Option.gen(function* () {
      yield* activeError(error);
      const current = yield* initializedFaro(state);

      return captureOnce(current, error, options);
    }),
    constFalse,
  );

// SDK/Vite retain this single mutable state. Stop is only ordered native release, with no new lifecycle policy.
const makeHandle = (): FaroErrorsAdapter => ({
  attachRuntime,
  captureError,
  stop() {
    state.active = false;
    state.runtime = undefined;
    state.queue.length = 0;
    // Faro 2.12.1 does not expose an ErrorsInstrumentation teardown hook; its listener remains inert.
  },
});

const createHandle = (): FaroErrorsAdapter => {
  state.active = true;
  const transport = new FaroErrorTransport(state);

  try {
    state.faro = initializeFaro({
      app: APP_IDENTITY,
      metas: [],
      instrumentations: [new ErrorsInstrumentation()],
      transports: [transport],
      sessionTracking: { enabled: false },
      batching: { enabled: false },
      dedupe: true,
      preserveOriginalError: true,
      preventGlobalExposure: true,
      internalLoggerLevel: InternalLoggerLevel.OFF,
      beforeSend,
    });
  } catch {
    state.active = false;
  }

  state.handle = makeHandle();

  return state.handle;
};

const handleForState = Match.type<FaroState>().pipe(
  Match.when(
    (current): current is FaroState & { handle: FaroErrorsAdapter } => current.handle !== undefined,
    (current) => {
      current.active = true;

      return current.handle;
    },
  ),
  Match.orElse(createHandle),
);

export const initializeFaroErrors = (): FaroErrorsAdapter => handleForState(state);
