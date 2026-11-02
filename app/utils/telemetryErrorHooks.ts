import { Match, Option } from 'effect';
import { constUndefined } from 'effect/Function';

import { sanitizedErrorAttributes } from '#shared/telemetry/telemetryError';

export type TelemetryErrorBody = 'runtime.error' | 'runtime.warning';

export type TelemetryErrorAttributes = Record<string, string>;

export type TelemetryErrorReporter = (
  body: TelemetryErrorBody,
  attributes: TelemetryErrorAttributes,
  source: 'vue' | 'app' | 'chunk',
  error: Error | undefined,
) => void;

export type TelemetryErrorHookHandlers = {
  'vue:error': (cause: unknown) => void;
  'app:error': (cause: unknown) => void;
  'app:chunkError': (options: { error: unknown }) => void;
};

// Native instanceof deliberately excludes Error-like and cross-realm objects at the Nuxt callback ABI.
const originalError = Option.liftPredicate((cause: unknown): cause is Error => cause instanceof Error);

const errorAttributes = Option.getOrElse((): TelemetryErrorAttributes => ({}));

const errorBody = Match.type<'vue' | 'app' | 'chunk'>().pipe(
  Match.when('chunk', () => 'runtime.warning' as const),
  Match.orElse(() => 'runtime.error' as const),
);

export const createTelemetryErrorHooks = (report: TelemetryErrorReporter): TelemetryErrorHookHandlers => {
  const capture = (source: 'vue' | 'app' | 'chunk', cause: unknown): void => {
    try {
      const error = Option.getOrUndefined(originalError(cause));
      const attributes = errorAttributes(Option.fromUndefinedOr(sanitizedErrorAttributes(source, error)));
      // Nuxt reporters are synchronous; no runner or scheduler may delay or escape this catch boundary.
      report(errorBody(source), attributes, source, error);
    } catch {
      // Error telemetry must not alter Vue or Nuxt error handling.
    }
  };

  const captureChunk = Option.match({
    onNone: constUndefined,
    onSome: (error: Error) => capture('chunk', error),
  });

  return {
    'vue:error': (error) => capture('vue', error),
    'app:error': (error) => capture('app', error),
    'app:chunkError': (options) => {
      let error: unknown;

      try {
        error = options.error;
      } catch {
        return;
      }

      captureChunk(originalError(error));
    },
  };
};
