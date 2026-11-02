import { Effect, flow, Option, Predicate, Schema, SchemaGetter } from 'effect';

import { decodeTraceContext, TraceContextSchema } from '../../telemetry/traceContext.defs';
import { BriefingEvidenceSchema } from './briefing.defs';
import { UnavailableReasonSchema } from './briefingJob.defs';

const JobHashSchema = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/, { expected: '64 lowercase hexadecimal characters' }),
);

// Historical explicit undefined fields decode as absent, with exact optional types for consumers.
const StoredOptionalInputSchema = Schema.optional(Schema.Unknown).pipe(
  Schema.middlewareDecoding(Effect.map(Option.filter(Predicate.isNotUndefined))),
);

const optionalStoredField = <S extends Schema.Constraint>(schema: S) =>
  StoredOptionalInputSchema.pipe(Schema.decodeTo(Schema.optionalKey(schema)));

// Diagnostics never gate durable work. The canonical decoder also discards undeclared context fields.
const StoredTraceContextSchema = Schema.optional(Schema.Unknown).pipe(
  Schema.decodeTo(Schema.optionalKey(TraceContextSchema), {
    decode: SchemaGetter.transformOptional<typeof TraceContextSchema.Type, unknown>(
      Option.flatMap(flow(decodeTraceContext, Option.fromUndefinedOr)),
    ),
    encode: SchemaGetter.passthrough(),
  }),
);

// Historical records need not have packet/context, lease, fence or reason. Missing packets and leases retain
// their existing recovery policy; the schema does not invent state-dependent fields.
export const BriefingJobRecordSchema = Schema.Struct({
  hash: JobHashSchema,
  generationId: Schema.Natural,
  revision: Schema.Natural,
  state: Schema.Literals(['queued', 'running', 'available', 'unavailable']),
  dispatchAttempts: Schema.Natural,
  traceContext: StoredTraceContextSchema,
  packet: optionalStoredField(BriefingEvidenceSchema),
  leaseUntil: optionalStoredField(Schema.Finite),
  fence: optionalStoredField(Schema.Natural),
  reason: optionalStoredField(UnavailableReasonSchema),
});

// Queue messages wake a durable owner; they never carry its evidence or provider input.
export const BriefingJobMessageSchema = Schema.Struct({
  hash: JobHashSchema,
  generationId: Schema.Natural,
});
