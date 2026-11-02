import {
  Boolean as Bool,
  Effect,
  Equal,
  Iterable,
  Match,
  MutableHashMap,
  Number as Num,
  Option,
  String as Str,
} from 'effect';
import { constUndefined, constVoid } from 'effect/Function';

import type { NuxtApp } from '#app';
import { defineNuxtPlugin } from '#imports';
import { createTelemetryRuntime } from '#shared/telemetry/telemetry';
import type { TelemetryRuntime, TelemetryRuntimeOptions } from '#shared/telemetry/telemetry';
import { decodeTelemetryRuntimeConfig } from '#shared/telemetry/telemetryConfig.defs';

import { initializeFaroErrors } from '../utils/faroErrors';
import type { FaroErrorsAdapter } from '../utils/faroErrors';
import { createTelemetryErrorHooks } from '../utils/telemetryErrorHooks';

const TELEMETRY_CONFIG_TIMEOUT_MS = 1_000;

const runtimeLog = Match.type<'runtime.error' | 'runtime.warning'>().pipe(
  Match.when('runtime.error', (body) => Effect.logError(body)),
  Match.orElse((body) => Effect.logWarning(body)),
);

const stripEndpointSlash = Str.replace(/\/$/, '');

// The browser's WHATWG URL parser owns root-relative resolution against its actual page origin.
const browserEndpoint = Match.type<boolean>().pipe(
  Match.when(true, () => stripEndpointSlash(new URL('/api/telemetry', window.location.origin).toString())),
  Match.orElse(constUndefined),
);

const acceptedResponse = Option.liftPredicate((response: Response) => response.ok);

// Fetch/AbortController own this deadline. Keep both native awaits, response receiver, and finally cleanup:
// an Effect Promise bridge would move the config and fallback settlement phases.
const readTelemetryEnabled = async (): Promise<boolean> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TELEMETRY_CONFIG_TIMEOUT_MS);

  try {
    // Retain the same native origin-relative URL resolution as the export endpoint.
    const response = await fetch(new URL('/api/telemetry/config', window.location.origin), {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal: controller.signal,
    });

    const accepted = acceptedResponse(response);

    if (Option.isNone(accepted)) return false;

    return decodeTelemetryRuntimeConfig(await accepted.value.json()).enabled;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
};

type TelemetryPluginState = {
  telemetry: TelemetryRuntime | undefined;
  initialization: Promise<TelemetryRuntime> | undefined;
  errorCapture: FaroErrorsAdapter | undefined;
  unregisterHooks: (() => void) | undefined;
  appTeardownRegistered: boolean;
  teardown: (() => void) | undefined;
  generation: number;
  disposed: boolean;
};

const initializedTelemetryState = Option.liftPredicate(
  (state: TelemetryPluginState): state is TelemetryPluginState & { telemetry: TelemetryRuntime } =>
    state.telemetry !== undefined,
);

const releaseHotState = (state: TelemetryPluginState): void => {
  state.generation = Num.increment(state.generation);
  state.unregisterHooks?.();
  state.unregisterHooks = undefined;
};

// Only this plugin's key is typed; other platform HMR data is left untouched because it is never read or replaced.
type TelemetryHotData = { telemetryClientApps?: MutableHashMap.MutableHashMap<NuxtApp, TelemetryPluginState> };

type TelemetryHotModule = {
  readonly data: TelemetryHotData;
  dispose(callback: (data: TelemetryHotData) => void): void;
};

const hot: TelemetryHotModule | undefined = import.meta.hot;

// Vite carries the same opaque registry across replacements; the app owns its Effect representation.
const telemetryClientApps = Option.getOrElse(
  Option.fromNullishOr(hot?.data.telemetryClientApps),
  MutableHashMap.empty<NuxtApp, TelemetryPluginState>,
);

Option.match(Option.fromUndefinedOr(hot), {
  onNone: () => undefined,
  onSome: (module) => {
    module.data.telemetryClientApps = telemetryClientApps;
  },
});

hot?.dispose(() => {
  Iterable.forEach(MutableHashMap.values(telemetryClientApps), releaseHotState);
});

const initializeTelemetry = async (): Promise<TelemetryRuntime> => {
  const endpoint = browserEndpoint(await readTelemetryEnabled());

  const serviceOptions = { serviceName: 'can-i-update-browser' };

  const runtimeOptions = Option.match(Option.fromUndefinedOr(endpoint), {
    onNone: (): TelemetryRuntimeOptions => serviceOptions,
    onSome: (endpoint): TelemetryRuntimeOptions => ({ ...serviceOptions, endpoint }),
  });

  let telemetry = createTelemetryRuntime(runtimeOptions);

  try {
    await telemetry.context();
  } catch {
    void telemetry.dispose().catch(() => undefined);
    telemetry = createTelemetryRuntime({ serviceName: 'can-i-update-browser' });
    await telemetry.context().catch(() => undefined);
  }

  return telemetry;
};

const ensureTelemetry = async (state: TelemetryPluginState): Promise<TelemetryRuntime> => {
  // Option owns ready-state admission; native return/await keep the original Promise settlement phases.
  const ready = initializedTelemetryState(state);

  if (Option.isSome(ready)) return ready.value.telemetry;

  const initialization = Option.getOrElse(
    Option.fromNullishOr(state.initialization),
    () => (state.initialization = initializeTelemetry()),
  );

  try {
    const telemetry = await initialization;

    Bool.match(state.disposed, {
      onFalse: () => {
        state.telemetry = telemetry;
        state.initialization = undefined;
      },
      onTrue: constVoid,
    });

    return telemetry;
  } catch {
    Bool.match(state.initialization === initialization, {
      onTrue: () => {
        state.initialization = undefined;
      },
      onFalse: constVoid,
    });
    throw new Error('Telemetry runtime initialization failed');
  }
};

const logSafeConsoleFallback = (
  body: 'runtime.error' | 'runtime.warning',
  attributes: Record<string, string>,
): void => {
  try {
    Match.value(body).pipe(
      Match.when('runtime.error', () => console.error(body, attributes)),
      Match.orElse(() => console.warn(body, attributes)),
    );
  } catch {
    // Console diagnostics must not alter application error handling.
  }
};

const reportRuntimeError = (
  state: TelemetryPluginState,
  body: 'runtime.error' | 'runtime.warning',
  attributes: Record<string, string>,
): void =>
  Option.match(Option.fromUndefinedOr(state.telemetry), {
    onNone: () => logSafeConsoleFallback(body, attributes),
    onSome: (telemetry) => {
      const program = runtimeLog(body);

      try {
        void telemetry.runPromise(program.pipe(Effect.annotateLogs(attributes))).catch(() => {
          logSafeConsoleFallback(body, attributes);
        });
      } catch {
        logSafeConsoleFallback(body, attributes);
      }
    },
  });

const reportTelemetryError = (
  state: TelemetryPluginState,
  body: 'runtime.error' | 'runtime.warning',
  attributes: Record<string, string>,
  source: 'vue' | 'app' | 'chunk',
  error: Error | undefined,
): void => {
  const captured = Option.match(Option.fromUndefinedOr(error), {
    onNone: () => false,
    onSome: (error) =>
      Match.value(source).pipe(
        Match.when('chunk', () => false),
        Match.orElse((source) => {
          try {
            return state.errorCapture?.captureError(error, { source }) === true;
          } catch {
            return false;
          }
        }),
      ),
  });

  Bool.match(captured, {
    onTrue: constVoid,
    onFalse: () => reportRuntimeError(state, body, attributes),
  });
};

// Native mutations, hook unregisters and SDK calls preserve Nuxt's synchronous teardown order.
const cleanupTelemetry = (nuxtApp: NuxtApp, state: TelemetryPluginState): void =>
  Bool.match(state.disposed, {
    onTrue: constVoid,
    onFalse: () => releaseTelemetry(nuxtApp, state),
  });

const releaseTelemetry = (nuxtApp: NuxtApp, state: TelemetryPluginState): void => {
  state.disposed = true;
  state.generation = Num.increment(state.generation);
  state.unregisterHooks?.();
  state.unregisterHooks = undefined;

  try {
    state.errorCapture?.stop();
  } catch {
    // Diagnostic shutdown must not interfere with app teardown.
  }

  state.errorCapture = undefined;

  const telemetry = state.telemetry;
  const initialization = state.initialization;
  state.telemetry = undefined;
  state.initialization = undefined;
  MutableHashMap.remove(telemetryClientApps, nuxtApp);

  Option.match(Option.fromUndefinedOr(telemetry), {
    onSome: (runtime) => {
      void runtime.dispose().catch(() => undefined);
    },
    onNone: () =>
      Option.match(Option.fromUndefinedOr(initialization), {
        onNone: () => undefined,
        onSome: (pending) => {
          void pending.then((runtime) => runtime.dispose()).catch(() => undefined);
        },
      }),
  });
};

const createPluginState = (nuxtApp: NuxtApp): TelemetryPluginState => {
  // Nuxt's mutable, cyclic app is an opaque identity. Structural hashing would read injected getters and
  // change its removal bucket after provision/mounting; the weak reference marker leaves the app unchanged.
  Equal.byReferenceUnsafe(nuxtApp);

  return Option.getOrElse(MutableHashMap.get(telemetryClientApps, nuxtApp), () => {
    const state: TelemetryPluginState = {
      telemetry: undefined,
      initialization: undefined,
      errorCapture: undefined,
      unregisterHooks: undefined,
      appTeardownRegistered: false,
      teardown: undefined,
      generation: 0,
      disposed: false,
    };

    MutableHashMap.set(telemetryClientApps, nuxtApp, state);

    return state;
  });
};

const unregisterHook = (unhook: () => void): void => {
  try {
    unhook();
  } catch {
    // A stale hook must not interfere with app or HMR teardown.
  }
};

const registerErrorHooks = (nuxtApp: NuxtApp, state: TelemetryPluginState): void => {
  state.unregisterHooks?.();

  const hooks = createTelemetryErrorHooks((body, attributes, source, error) =>
    reportTelemetryError(state, body, attributes, source, error),
  );

  const unregister = [
    nuxtApp.hook('vue:error', hooks['vue:error']),
    nuxtApp.hook('app:error', hooks['app:error']),
    nuxtApp.hook('app:chunkError', hooks['app:chunkError']),
  ];

  state.unregisterHooks = () => Iterable.forEach(unregister, unregisterHook);
};

const ensureErrorCapture = (state: TelemetryPluginState): void => {
  Bool.match(state.errorCapture === undefined, {
    onTrue: () => {
      try {
        state.errorCapture = initializeFaroErrors();
      } catch {
        logSafeConsoleFallback('runtime.warning', { 'error.source': 'browser' });
      }
    },
    onFalse: constVoid,
  });
};

const wireAppTeardown = (nuxtApp: NuxtApp, state: TelemetryPluginState): void => {
  Bool.match(state.appTeardownRegistered, {
    onFalse: () => {
      state.appTeardownRegistered = true;
      nuxtApp.vueApp.onUnmount(() => state.teardown?.());
    },
    onTrue: constVoid,
  });

  state.teardown = () => cleanupTelemetry(nuxtApp, state);
};

const setupTelemetry = async (nuxtApp: NuxtApp): Promise<{ provide: { telemetry: TelemetryRuntime } }> => {
  const state = createPluginState(nuxtApp);
  state.generation = Num.increment(state.generation);
  const generation = state.generation;
  registerErrorHooks(nuxtApp, state);
  ensureErrorCapture(state);
  wireAppTeardown(nuxtApp, state);

  const telemetry = await ensureTelemetry(state);

  Bool.match(state.generation !== generation || state.disposed, {
    onTrue: constVoid,
    onFalse: () => {
      try {
        state.errorCapture?.attachRuntime(telemetry);
      } catch {
        logSafeConsoleFallback('runtime.warning', { 'error.source': 'browser' });
      }
    },
  });

  return { provide: { telemetry } };
};

export default defineNuxtPlugin({
  enforce: 'pre',
  env: { islands: false },
  setup: setupTelemetry,
});
