import { Array as Arr, flow, Match, MutableHashSet, Number as Num, Result, Schema } from 'effect';

import {
  MAX_DROPPED_COUNT,
  OtlpLogsDataSchema,
  OtlpTracesDataSchema,
  SanitizedLogsDataSchema,
  SanitizedTraceDataSchema,
  TelemetryAttributeKeySchema,
  TelemetryEnvironmentSchema,
  TelemetryInstrumentationNameSchema,
  TelemetryLogMessageSchema,
  TelemetryResourceSchema,
  TelemetryServiceNameSchema,
  TelemetrySpanNameSchema,
} from './telemetry.schema';
import type {
  OtlpAttribute,
  OtlpLogRecord,
  OtlpResource,
  OtlpSpan,
  OtlpSpanLink,
  SanitizedLogsData,
  SanitizedTraceData,
  TelemetryAttribute,
  TelemetryResource,
  TelemetryResourceAttribute,
} from './telemetry.schema';
import { decodeBoundedTelemetryValue } from './telemetryBounds';
import { sanitizeApplicationField } from './telemetryFields';

export type TelemetrySignal = 'logs' | 'traces';

export type {
  SanitizedLogsData,
  SanitizedTelemetryPayload,
  SanitizedTraceData,
  TelemetryAttribute,
  TelemetryResource,
  TelemetryServiceName,
} from './telemetry.schema';

export { TelemetryServiceNameSchema } from './telemetry.schema';

const decodeOtlpLogsData = Schema.decodeUnknownSync(OtlpLogsDataSchema, {
  errors: 'all',
  onExcessProperty: 'ignore',
});

const decodeOtlpTracesData = Schema.decodeUnknownSync(OtlpTracesDataSchema, {
  errors: 'all',
  onExcessProperty: 'ignore',
});

const decodeSanitizedLogsData = Schema.decodeUnknownSync(SanitizedLogsDataSchema, {
  errors: 'all',
  onExcessProperty: 'error',
});

const decodeSanitizedTraceData = Schema.decodeUnknownSync(SanitizedTraceDataSchema, {
  errors: 'all',
  onExcessProperty: 'error',
});

const decodeTelemetryResource = Schema.decodeUnknownSync(TelemetryResourceSchema, {
  errors: 'all',
  onExcessProperty: 'error',
});

const decodeSafeLogMessage = Schema.decodeUnknownResult(Schema.Struct({ stringValue: TelemetryLogMessageSchema }), {
  errors: 'all',
  onExcessProperty: 'ignore',
});

const decodeServiceName = Schema.decodeUnknownResult(Schema.Struct({ stringValue: TelemetryServiceNameSchema }), {
  errors: 'all',
  onExcessProperty: 'error',
});

const decodeServiceVersion = Schema.decodeUnknownResult(
  Schema.Struct({
    stringValue: Schema.String.check(
      Schema.isMaxLength(64),
      Schema.isPattern(/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:[-+][0-9A-Za-z.-]+)?$/),
    ),
  }),
  { errors: 'all', onExcessProperty: 'error' },
);

const decodeEnvironment = Schema.decodeUnknownResult(Schema.Struct({ stringValue: TelemetryEnvironmentSchema }), {
  errors: 'all',
  onExcessProperty: 'error',
});

const decodeErrorAttributeString = Schema.decodeUnknownResult(Schema.Struct({ stringValue: Schema.String }), {
  errors: 'all',
  onExcessProperty: 'error',
});

const isTelemetryInstrumentationName = Schema.is(TelemetryInstrumentationNameSchema);

const isTelemetrySpanName = Schema.is(TelemetrySpanNameSchema);

type SanitizedLogRecord = SanitizedLogsData['resourceLogs'][number]['scopeLogs'][number]['logRecords'][number];

type MutableSanitizedLogRecord = { -readonly [Key in keyof SanitizedLogRecord]: SanitizedLogRecord[Key] };

type SanitizedSpan = SanitizedTraceData['resourceSpans'][number]['scopeSpans'][number]['spans'][number];

type MutableSanitizedSpan = { -readonly [Key in keyof SanitizedSpan]: SanitizedSpan[Key] };

const isApplicationAttributeKey = Schema.is(TelemetryAttributeKeySchema);

const sanitizeAttribute = (attribute: OtlpAttribute): TelemetryAttribute | undefined => {
  if (!isApplicationAttributeKey(attribute.key)) return undefined;
  const raw = Result.getOrUndefined(decodeErrorAttributeString(attribute.value))?.stringValue;
  const value = sanitizeApplicationField(attribute.key, raw);

  return value === undefined ? undefined : { key: attribute.key, value: { stringValue: value } };
};

const sanitizeAttributes = (attributes: ReadonlyArray<OtlpAttribute>): ReadonlyArray<TelemetryAttribute> => {
  const sanitized: Array<TelemetryAttribute> = [];
  const seen = MutableHashSet.empty<string>();

  for (const attribute of attributes) {
    if (MutableHashSet.has(seen, attribute.key)) continue;
    const value = sanitizeAttribute(attribute);

    if (value === undefined) continue;
    MutableHashSet.add(seen, attribute.key);
    sanitized.push(value);
  }

  return sanitized;
};

const countAfterRedaction = (original: number | undefined, inputCount: number, outputCount: number): number =>
  Num.min(MAX_DROPPED_COUNT, Num.subtract(Num.sum(original ?? 0, inputCount), outputCount));

const sanitizeResourceAttribute = (attribute: OtlpAttribute): TelemetryResourceAttribute | undefined => {
  switch (attribute.key) {
    case 'service.name': {
      const value = Result.getOrUndefined(decodeServiceName(attribute.value));

      return value === undefined ? undefined : { key: 'service.name', value };
    }

    case 'service.version': {
      const value = Result.getOrUndefined(decodeServiceVersion(attribute.value));

      return value === undefined ? undefined : { key: 'service.version', value };
    }

    case 'deployment.environment.name': {
      const value = Result.getOrUndefined(decodeEnvironment(attribute.value));

      return value === undefined ? undefined : { key: 'deployment.environment.name', value };
    }

    default:
      return undefined;
  }
};

const sanitizeResource = (resource: OtlpResource): TelemetryResource => {
  const attributes: Array<TelemetryResourceAttribute> = [];
  const seen = MutableHashSet.empty<string>();

  for (const attribute of resource.attributes) {
    if (MutableHashSet.has(seen, attribute.key)) continue;
    const sanitized = sanitizeResourceAttribute(attribute);

    if (sanitized === undefined) continue;
    MutableHashSet.add(seen, attribute.key);
    attributes.push(sanitized);
  }

  const resourceData = {
    attributes,
    droppedAttributesCount: countAfterRedaction(
      resource.droppedAttributesCount,
      resource.attributes.length,
      attributes.length,
    ),
  };

  return decodeTelemetryResource(resourceData);
};

const sanitizeLogRecord = (record: OtlpLogRecord): MutableSanitizedLogRecord | undefined => {
  const body = Result.getOrUndefined(decodeSafeLogMessage(record.body));

  if (body === undefined) return undefined;

  const attributes = sanitizeAttributes(record.attributes);

  const safeRecord: MutableSanitizedLogRecord = {
    timeUnixNano: record.timeUnixNano,
    observedTimeUnixNano: record.observedTimeUnixNano,
    severityNumber: record.severityNumber,
    severityText: record.severityText,
    body,
    attributes,
    droppedAttributesCount: countAfterRedaction(
      record.droppedAttributesCount,
      record.attributes.length,
      attributes.length,
    ),
  };

  // Absent IDs stay absent (not undefined): Schema.optionalKey rejects an explicit undefined value.
  if (record.traceId !== undefined) safeRecord.traceId = record.traceId;

  if (record.spanId !== undefined) safeRecord.spanId = record.spanId;

  return safeRecord;
};

type SanitizedScopeLogs = SanitizedLogsData['resourceLogs'][number]['scopeLogs'][number];

type SanitizedResourceLogs = SanitizedLogsData['resourceLogs'][number];

const appendLogRecord = (records: Array<SanitizedLogRecord>, record: OtlpLogRecord): Array<SanitizedLogRecord> => {
  const safeRecord = sanitizeLogRecord(record);

  if (safeRecord !== undefined) records.push(safeRecord);

  return records;
};

const appendScopeLogs = (
  scopes: Array<SanitizedScopeLogs>,
  scopeLog: (typeof OtlpLogsDataSchema.Type.resourceLogs)[number]['scopeLogs'][number],
): Array<SanitizedScopeLogs> => {
  if (!isTelemetryInstrumentationName(scopeLog.scope.name)) return scopes;
  const records: Array<SanitizedLogRecord> = [];
  const logRecords = Arr.reduce(scopeLog.logRecords, records, appendLogRecord);

  if (Arr.isArrayNonEmpty(logRecords)) scopes.push({ scope: { name: scopeLog.scope.name }, logRecords });

  return scopes;
};

const appendResourceLogs = (
  resources: Array<SanitizedResourceLogs>,
  resourceLog: (typeof OtlpLogsDataSchema.Type.resourceLogs)[number],
): Array<SanitizedResourceLogs> => {
  const scopes: Array<SanitizedScopeLogs> = [];
  const scopeLogs = Arr.reduce(resourceLog.scopeLogs, scopes, appendScopeLogs);

  if (Arr.isArrayNonEmpty(scopeLogs)) resources.push({ resource: sanitizeResource(resourceLog.resource), scopeLogs });

  return resources;
};

const sanitizeLogs = (data: typeof OtlpLogsDataSchema.Type): SanitizedLogsData => {
  const resources: Array<SanitizedResourceLogs> = [];
  const resourceLogs = Arr.reduce(data.resourceLogs, resources, appendResourceLogs);

  if (Arr.isArrayEmpty(resourceLogs)) throw new TypeError('Telemetry payload has no approved log records');

  return decodeSanitizedLogsData({ resourceLogs });
};

const sanitizeSpanLink = (link: OtlpSpanLink) => {
  const attributes = sanitizeAttributes(link.attributes);

  return {
    traceId: link.traceId,
    spanId: link.spanId,
    attributes,
    droppedAttributesCount: countAfterRedaction(link.droppedAttributesCount, link.attributes.length, attributes.length),
  };
};

const sanitizeSpan = (span: OtlpSpan): MutableSanitizedSpan | undefined => {
  if (!isTelemetrySpanName(span.name)) return undefined;
  const attributes = sanitizeAttributes(span.attributes);
  const events: Array<never> = [];

  const safeSpan: MutableSanitizedSpan = {
    traceId: span.traceId,
    spanId: span.spanId,
    name: span.name,
    kind: span.kind,
    startTimeUnixNano: span.startTimeUnixNano,
    endTimeUnixNano: span.endTimeUnixNano,
    attributes,
    droppedAttributesCount: countAfterRedaction(span.droppedAttributesCount, span.attributes.length, attributes.length),
    events,
    droppedEventsCount: countAfterRedaction(span.droppedEventsCount, span.events.length, events.length),
    status: { code: span.status.code },
    links: Arr.map(span.links, sanitizeSpanLink),
    droppedLinksCount: span.droppedLinksCount ?? 0,
  };

  // Root spans carry no parent; the key must stay absent so the strict sanitized-span schema accepts it.
  if (span.parentSpanId !== undefined) safeSpan.parentSpanId = span.parentSpanId;

  return safeSpan;
};

type SanitizedScopeSpans = SanitizedTraceData['resourceSpans'][number]['scopeSpans'][number];

type SanitizedResourceSpans = SanitizedTraceData['resourceSpans'][number];

const appendSpan = (spans: Array<SanitizedSpan>, span: OtlpSpan): Array<SanitizedSpan> => {
  const safeSpan = sanitizeSpan(span);

  if (safeSpan !== undefined) spans.push(safeSpan);

  return spans;
};

const appendScopeSpans = (
  scopes: Array<SanitizedScopeSpans>,
  scopeSpan: (typeof OtlpTracesDataSchema.Type.resourceSpans)[number]['scopeSpans'][number],
): Array<SanitizedScopeSpans> => {
  if (!isTelemetryInstrumentationName(scopeSpan.scope.name)) return scopes;
  const records: Array<SanitizedSpan> = [];
  const spans = Arr.reduce(scopeSpan.spans, records, appendSpan);

  if (Arr.isArrayNonEmpty(spans)) scopes.push({ scope: { name: scopeSpan.scope.name }, spans });

  return scopes;
};

const appendResourceSpans = (
  resources: Array<SanitizedResourceSpans>,
  resourceSpan: (typeof OtlpTracesDataSchema.Type.resourceSpans)[number],
): Array<SanitizedResourceSpans> => {
  const scopes: Array<SanitizedScopeSpans> = [];
  const scopeSpans = Arr.reduce(resourceSpan.scopeSpans, scopes, appendScopeSpans);

  if (Arr.isArrayNonEmpty(scopeSpans)) {
    resources.push({ resource: sanitizeResource(resourceSpan.resource), scopeSpans });
  }

  return resources;
};

const sanitizeTraces = (data: typeof OtlpTracesDataSchema.Type): SanitizedTraceData => {
  const resources: Array<SanitizedResourceSpans> = [];
  const resourceSpans = Arr.reduce(data.resourceSpans, resources, appendResourceSpans);

  if (Arr.isArrayEmpty(resourceSpans)) throw new TypeError('Telemetry payload has no approved spans');

  return decodeSanitizedTraceData({ resourceSpans });
};

const decodeTelemetryLogs = flow(decodeBoundedTelemetryValue, decodeOtlpLogsData, sanitizeLogs);

const decodeTelemetryTraces = flow(decodeBoundedTelemetryValue, decodeOtlpTracesData, sanitizeTraces);

const telemetryDecoder = Match.type<TelemetrySignal>().pipe(
  Match.when('logs', () => decodeTelemetryLogs),
  Match.when('traces', () => decodeTelemetryTraces),
  Match.orElse(() => {
    throw new TypeError('Unsupported telemetry signal');
  }),
);

/** Select the ingress decoder; bounds are checked before OTLP decoding and sanitization. */
export function decodeTelemetryPayload(signal: 'logs'): typeof decodeTelemetryLogs;
export function decodeTelemetryPayload(signal: 'traces'): typeof decodeTelemetryTraces;
export function decodeTelemetryPayload(
  signal: TelemetrySignal,
): typeof decodeTelemetryLogs | typeof decodeTelemetryTraces;
export function decodeTelemetryPayload(
  signal: TelemetrySignal,
): typeof decodeTelemetryLogs | typeof decodeTelemetryTraces {
  return telemetryDecoder(signal);
}
