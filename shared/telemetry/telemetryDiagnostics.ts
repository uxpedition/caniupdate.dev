import { Effect, Match, Number as Num, Predicate, String as Str } from 'effect';
import type { H3Event } from 'h3';

import { runWithTelemetry } from '#shared/telemetry/telemetry';
import { telemetryWaitUntil } from '#shared/telemetry/telemetryContext';
import { sanitizedErrorAttributes } from '#shared/telemetry/telemetryError';

export type ServerTelemetryBaseConfig = {
  readonly enabled: boolean;
  readonly endpoint: string;
  readonly headers: Record<string, string>;
};

export type ServerDiagnosticBody = 'runtime.error' | 'runtime.warning';

export type ServerDiagnosticSend = (body: ServerDiagnosticBody, attributes: Record<string, string>) => Promise<void>;

/** One diagnostic export per owned (request, error) pair; capacity and privacy live in send and shared policy. */
// Weak identity must not retain requests or errors after their native owners release them.
const diagnosticOwnership = new WeakMap<H3Event, WeakSet<Error>>();

const markServerDiagnosticOwned = (event: H3Event, error: Error): boolean => {
  let seen = diagnosticOwnership.get(event);

  if (seen === undefined) {
    seen = new WeakSet();
    diagnosticOwnership.set(event, seen);
  }

  if (seen.has(error)) return false;
  seen.add(error);

  return true;
};

const isTelemetryPath = Str.startsWith('/api/telemetry');

const isBelowServerErrorStatus = Num.isLessThan(500);

const diagnosticLog = Match.type<ServerDiagnosticBody>().pipe(
  Match.when('runtime.error', (body) => Effect.logError(body)),
  Match.orElse((body) => Effect.logWarning(body)),
);

/** Telemetry recursion, expected client outcomes and aborted requests are not diagnostics. */
export const isServerDiagnosticReportable = (event: H3Event, cause: unknown, status: number | undefined): boolean => {
  // URL parsing stays native: malformed paths retain their original synchronous error.
  if (isTelemetryPath(new URL(event.path ?? '/', 'http://localhost').pathname)) return false;

  // Effect's number order puts NaN below finite numbers; native `NaN < 500` was false.
  if (!Predicate.isUndefined(status) && !Num.Equivalence(status, NaN) && isBelowServerErrorStatus(status)) return false;

  if (Predicate.isError(cause) && Str.Equivalence(cause.name, 'AbortError')) return false;

  return true;
};

/** Bounded short-lived runtime; a disabled sink quietly drops, a failing sink never rejects the request. */
export const createServerDiagnosticSend =
  (event: H3Event, telemetry: ServerTelemetryBaseConfig): ServerDiagnosticSend =>
  async (body, attributes) => {
    // Native async/catch retain construction/getter failures and Promise settlement phases.
    if (!telemetry.enabled || Str.isEmpty(Str.trim(telemetry.endpoint))) return;
    await runWithTelemetry(
      diagnosticLog(body).pipe(Effect.annotateLogs(attributes)),
      {
        serviceName: 'can-i-update-nuxt',
        endpoint: telemetry.endpoint,
        headers: telemetry.headers,
      },
      telemetryWaitUntil(event.context),
    ).catch(() => {
      // Sink failures stay quiet: raw runtime errors may contain private configuration.
    });
  };

export type ServerDiagnosticReportOptions = {
  readonly send: ServerDiagnosticSend;
  readonly body: ServerDiagnosticBody;
  readonly source: string;
  readonly error: unknown;
  readonly status?: number;
};

/** Classify, own, sanitize, emit; every step must not disturb the application outcome it observes. */
export const reportServerDiagnostic = async (event: H3Event, options: ServerDiagnosticReportOptions): Promise<void> => {
  const { send, body, source, error, status } = options;

  if (!isServerDiagnosticReportable(event, error, status)) return;

  if (Predicate.isUndefined(status) && Predicate.isUndefined(error)) return;

  if (Predicate.isError(error) && !markServerDiagnosticOwned(event, error)) return;
  const attributes = sanitizedErrorAttributes(source, error);

  if (Predicate.isUndefined(attributes)) return;

  try {
    await send(body, attributes);
  } catch {
    // A closed diagnostic sink must not alter the request it observed.
  }
};
