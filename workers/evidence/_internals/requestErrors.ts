import type * as Cloudflare from '@cloudflare/workers-types';
import { Effect, Option, flow } from 'effect';

// Response is supplied by workerd; keep its platform type at the construction boundary.
declare const Response: typeof Cloudflare.Response;

export const MAX_REQUEST_BYTES = 16 * 1024;

const filterOversizedLength = Option.filter((length: number) => Number.isFinite(length) && length > MAX_REQUEST_BYTES);

const oversizedLengthResponse = Option.match({
  onNone: () => null,
  onSome: () => jsonError('Request is too large', 413),
});

export const declaredLengthResponse = flow(filterOversizedLength, oversizedLengthResponse);

export const invalidEvidenceResponse = Effect.catchCause(() =>
  Effect.sync(() => jsonError('Invalid evidence request', 400)),
);

export const invalidMetadataResponse = Effect.catchCause(() =>
  Effect.sync(() => jsonError('Invalid metadata request', 400)),
);

export function jsonError(message: string, status: number): Cloudflare.Response {
  return Response.json({ error: message }, { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}
