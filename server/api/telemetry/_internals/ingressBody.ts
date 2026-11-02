import { Array, MutableRef, Number as Num, Result } from 'effect';

import { decodeTelemetryPayload } from '#shared/telemetry/telemetry.defs';
import type { SanitizedTelemetryPayload, TelemetrySignal } from '#shared/telemetry/telemetry.defs';

import {
  ignoreTelemetryFailure,
  TELEMETRY_BODY_READ_TIMEOUT_MS,
  TELEMETRY_MAX_BODY_BYTES,
  TelemetryIngressError,
  type TelemetryBodyReader,
  type TelemetryRequest,
} from './ingress';

interface TelemetryBodyChunks {
  readonly chunks: Uint8Array[];
  readonly totalBytes: number;
}

const invalidBody = (): TelemetryIngressError => new TelemetryIngressError(400);

const decodeLogs = decodeTelemetryPayload('logs');

const decodeTraces = decodeTelemetryPayload('traces');

// Native await skips own `then` properties on reader Promises. Keep this SDK loop
// native instead of allocating a separate async Promise bridge for every chunk.
const collectBoundedTelemetryChunks = async (reader: TelemetryBodyReader): Promise<TelemetryBodyChunks> => {
  // Store the original byte views, not copies or a second staging graph.
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const chunk = await reader.read();

    if (chunk.done) return { chunks, totalBytes };
    totalBytes = Num.sum(totalBytes, chunk.value.byteLength);

    if (totalBytes > TELEMETRY_MAX_BODY_BYTES) {
      // A synchronous cancel throw supersedes 413; a rejected cancel Promise does not.
      void reader.cancel().catch(ignoreTelemetryFailure);
      throw new TelemetryIngressError(413);
    }

    chunks.push(chunk.value);
  }
};

const readTelemetryChunksWithinDeadline = async (reader: TelemetryBodyReader): Promise<TelemetryBodyChunks> => {
  const timedOut = MutableRef.make(false);

  // Native timer/cancel ABI: this is cancellation, not a race against the read.
  // A read that rejects after cancellation still wins over the timeout classification.
  const timeout = setTimeout(() => {
    MutableRef.set(timedOut, true);
    void reader.cancel().catch(ignoreTelemetryFailure);
  }, TELEMETRY_BODY_READ_TIMEOUT_MS);

  try {
    const body = await collectBoundedTelemetryChunks(reader);

    return Result.getOrThrow(
      MutableRef.get(timedOut) ? Result.fail(new TelemetryIngressError(408)) : Result.succeed(body),
    );
  } catch (error) {
    if (!(error instanceof TelemetryIngressError)) throw new TelemetryIngressError(400);
    throw error;
  } finally {
    // Keep cleanup in the original read-settlement phase, before decoding, even on rejection.
    clearTimeout(timeout);
    reader.releaseLock();
  }
};

const decodeBody = (body: TelemetryBodyChunks, signal: TelemetrySignal): SanitizedTelemetryPayload => {
  // Uint8Array.set requires the original ordered byte views and native receiver.
  const bytes = new Uint8Array(body.totalBytes);
  Array.reduce(body.chunks, 0, (offset, chunk) => {
    bytes.set(chunk, offset);

    return Num.sum(offset, chunk.byteLength);
  });

  return Result.getOrThrow(
    Result.try({
      try: () => {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        const parsed: unknown = JSON.parse(text);

        // The shared decoder alone owns bounded traversal, OTLP shape and privacy filtering.
        return signal === 'logs' ? decodeLogs(parsed) : decodeTraces(parsed);
      },
      catch: invalidBody,
    }),
  );
};

export const readTelemetryBody = async (
  request: TelemetryRequest,
  signal: TelemetrySignal,
): Promise<SanitizedTelemetryPayload> => {
  const reader = Result.getOrThrow(
    Result.gen(function* () {
      if (request.body === null) return yield* Result.fail(new TelemetryIngressError(400));

      // Native getReader stays outside read/deadline cleanup: acquisition throws unchanged.
      return request.body.getReader();
    }),
  );

  const body = await readTelemetryChunksWithinDeadline(reader);

  return decodeBody(body, signal);
};
