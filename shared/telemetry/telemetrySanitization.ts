import {
  Array,
  flow,
  Iterable,
  MutableHashSet,
  Number,
  Option,
  Predicate,
  Record as Rec,
  Result,
  Schema,
} from 'effect';
import type { OtlpLogger, OtlpTracer } from 'effect/observability';

import {
  HexSpanIdSchema,
  HexTraceIdSchema,
  MAX_DROPPED_COUNT,
  MAX_LINKS,
  MAX_RECORDS,
  MAX_RESOURCE_GROUPS,
  MAX_SCOPE_GROUPS,
  TelemetryEnvironmentSchema,
  TelemetryInstrumentationNameSchema,
  TelemetryLogMessageSchema,
  TelemetryServiceNameSchema,
  TelemetrySpanNameSchema,
} from './telemetry.schema';
import { sanitizeApplicationField } from './telemetryFields';

// Native Effect records may carry private or over-budget fields; project them before shared strict decoding.
type NativeResource = OtlpTracer.TraceData['resourceSpans'][number]['resource'];

type NativeResourceSpan = OtlpTracer.TraceData['resourceSpans'][number];

type NativeScopeSpan = NativeResourceSpan['scopeSpans'][number];

type NativeSpan = NativeScopeSpan['spans'][number];

type NativeResourceLogs = OtlpLogger.LogsData['resourceLogs'][number];

type NativeScopeLogs = NativeResourceLogs['scopeLogs'][number];

type NativeLogRecord = NonNullable<NativeScopeLogs['logRecords']>[number];

type MutableNativeLogRecord = { -readonly [Key in keyof NativeLogRecord]: NativeLogRecord[Key] };

const isHexSpanId = Schema.is(HexSpanIdSchema);

const isHexTraceId = Schema.is(HexTraceIdSchema);

const isTelemetryEnvironment = Schema.is(TelemetryEnvironmentSchema);

const isTelemetryLogMessage = Schema.is(TelemetryLogMessageSchema);

const isTelemetryServiceName = Schema.is(TelemetryServiceNameSchema);

const isTelemetrySpanName = Schema.is(TelemetrySpanNameSchema);

const isTelemetryInstrumentationName = Schema.is(TelemetryInstrumentationNameSchema);

const isTelemetryServiceVersion = Schema.is(
  Schema.String.check(
    Schema.isMaxLength(64),
    Schema.isPattern(/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:[-+][0-9A-Za-z.-]+)?$/),
  ),
);

const RESOURCE_VALUE_VALIDATORS = {
  'service.name': isTelemetryServiceName,
  'service.version': isTelemetryServiceVersion,
  'deployment.environment.name': isTelemetryEnvironment,
} satisfies Readonly<Record<string, (value: string) => boolean>>;

type ResourceValueKey = keyof typeof RESOURCE_VALUE_VALIDATORS;

const isResourceValueKey = (key: string): key is ResourceValueKey =>
  Rec.has<string, (value: string) => boolean>(RESOURCE_VALUE_VALIDATORS, key);

const decodeNativeValueString = Schema.decodeUnknownResult(Schema.Struct({ stringValue: Schema.String }), {
  errors: 'all',
  onExcessProperty: 'ignore',
});

// Effect exposes the native integer guard; Schema.Int would additionally reject unsafe integers.
const isDroppedCount = Schema.is(
  Schema.Number.check(Schema.makeFilter(Number.Number.isInteger), Schema.isGreaterThanOrEqualTo(0)),
);

const projectedDroppedCount = (original: number | undefined, inputCount: number, outputCount: number): number =>
  Number.min(
    MAX_DROPPED_COUNT,
    Number.subtract(
      Number.sum(
        Option.getOrElse(
          Option.map(Option.filter(Option.fromUndefinedOr(original), isDroppedCount), capDroppedCount),
          zero,
        ),
        inputCount,
      ),
      outputCount,
    ),
  );

const capDroppedCount = (count: number) => Number.min(count, MAX_DROPPED_COUNT);

const zero = () => 0;

const readStringValue = flow(
  decodeNativeValueString,
  Result.map((envelope) => envelope.stringValue),
  Result.getOrUndefined,
);

const noValue = () => undefined;

const optionResult = Result.fromOption(noValue);

const projectAttributes = (attributes: ReadonlyArray<{ readonly key: string; readonly value: unknown }>) => {
  const seen = MutableHashSet.empty<string>();

  return Array.fromIterable(
    Iterable.filterMap(attributes, (attribute) =>
      optionResult(
        Option.flatMap(
          Option.filter(Option.some(attribute), (item) => !MutableHashSet.has(seen, item.key)),
          (item) =>
            Option.map(
              Option.fromUndefinedOr(sanitizeApplicationField(item.key, readStringValue(item.value))),
              (value) => {
                MutableHashSet.add(seen, item.key);

                return { key: item.key, value: { stringValue: value } };
              },
            ),
        ),
      ),
    ),
  );
};

const projectResource = (resource: NativeResource): NativeResource => {
  const seen = MutableHashSet.empty<string>();

  const attributes = Array.fromIterable(
    Iterable.filterMap(resource.attributes, (attribute) =>
      optionResult(
        Option.flatMap(
          Option.filter(
            Option.filter(Option.some(attribute.key), isResourceValueKey),
            (key) => !MutableHashSet.has(seen, key),
          ),
          (key) =>
            Option.map(
              Option.filter(Option.fromUndefinedOr(readStringValue(attribute.value)), RESOURCE_VALUE_VALIDATORS[key]),
              (value) => {
                MutableHashSet.add(seen, key);

                return { key, value: { stringValue: value } };
              },
            ),
        ),
      ),
    ),
  );

  return {
    attributes,
    droppedAttributesCount: projectedDroppedCount(
      resource.droppedAttributesCount,
      resource.attributes.length,
      attributes.length,
    ),
  };
};

const isValidLink = Predicate.and(
  (link: NativeSpan['links'][number]) => isHexTraceId(link.traceId),
  (link: NativeSpan['links'][number]) => isHexSpanId(link.spanId),
);

const projectSpanLink = (link: NativeSpan['links'][number]) =>
  optionResult(
    Option.map(Option.filter(Option.some(link), isValidLink), (valid) => {
      const attributes = projectAttributes(valid.attributes);

      return {
        traceId: valid.traceId,
        spanId: valid.spanId,
        attributes,
        droppedAttributesCount: projectedDroppedCount(
          valid.droppedAttributesCount,
          valid.attributes.length,
          attributes.length,
        ),
      };
    }),
  );

// Link bounds count accepted links; group/record bounds count source positions, including holes.
const projectSpanLinks = (sourceLinks: NativeSpan['links']): NativeSpan['links'] =>
  Array.fromIterable(Iterable.take(Iterable.filterMap(sourceLinks, projectSpanLink), MAX_LINKS));

const isValidSpan = Predicate.and(
  (span: NativeSpan) => isTelemetrySpanName(span.name),
  Predicate.and(
    (span: NativeSpan) => isHexTraceId(span.traceId),
    (span: NativeSpan) => isHexSpanId(span.spanId),
  ),
);

const projectSpan = (span: NativeSpan) =>
  optionResult(
    Option.map(Option.filter(Option.some(span), isValidSpan), (valid): NativeSpan => {
      const attributes = projectAttributes(valid.attributes);
      const links = projectSpanLinks(valid.links);

      return {
        traceId: valid.traceId,
        spanId: valid.spanId,
        parentSpanId: Option.getOrUndefined(Option.filter(Option.fromUndefinedOr(valid.parentSpanId), isHexSpanId)),
        name: valid.name,
        kind: valid.kind,
        startTimeUnixNano: valid.startTimeUnixNano,
        endTimeUnixNano: valid.endTimeUnixNano,
        attributes,
        droppedAttributesCount: projectedDroppedCount(
          valid.droppedAttributesCount,
          valid.attributes.length,
          attributes.length,
        ),
        events: [],
        droppedEventsCount: projectedDroppedCount(valid.droppedEventsCount, valid.events.length, 0),
        status: { code: valid.status.code },
        links,
        droppedLinksCount: projectedDroppedCount(valid.droppedLinksCount, valid.links.length, links.length),
      };
    }),
  );

const projectPresentSpan = (span: NativeSpan | undefined) =>
  Result.flatMap(optionResult(Option.fromUndefinedOr(span)), projectSpan);

const projectScopeSpans = (scopeSpan: NativeScopeSpan) =>
  optionResult(
    Option.flatMap(Option.filter(Option.some(scopeSpan.scope.name), isTelemetryInstrumentationName), (name) => {
      const spans = Array.fromIterable(
        Iterable.filterMap(Iterable.take(scopeSpan.spans, MAX_RECORDS), projectPresentSpan),
      );

      return Option.map(Option.filter(Option.some(spans), Array.isArrayNonEmpty), (spans) => ({
        scope: { name },
        spans,
      }));
    }),
  );

const projectPresentScopeSpans = (scope: NativeScopeSpan | undefined) =>
  Result.flatMap(optionResult(Option.fromUndefinedOr(scope)), projectScopeSpans);

const projectResourceSpans = (resourceSpan: NativeResourceSpan) => {
  const scopeSpans = Array.fromIterable(
    Iterable.filterMap(Iterable.take(resourceSpan.scopeSpans, MAX_SCOPE_GROUPS), projectPresentScopeSpans),
  );

  return optionResult(
    Option.map(Option.filter(Option.some(scopeSpans), Array.isArrayNonEmpty), (scopeSpans) => ({
      resource: projectResource(resourceSpan.resource),
      scopeSpans,
    })),
  );
};

const projectPresentResourceSpans = (resource: NativeResourceSpan | undefined) =>
  Result.flatMap(optionResult(Option.fromUndefinedOr(resource)), projectResourceSpans);

export const sanitizeTelemetryTraces = (data: OtlpTracer.TraceData): OtlpTracer.TraceData => ({
  resourceSpans: Array.fromIterable(
    Iterable.filterMap(Iterable.take(data.resourceSpans, MAX_RESOURCE_GROUPS), projectPresentResourceSpans),
  ),
});

const hasValidLogSeverity = Schema.is(
  Schema.Struct({
    severityNumber: Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(24),
    ),
    severityText: Schema.Literals(['Trace', 'Debug', 'Info', 'Warn', 'Error', 'Fatal']),
  }),
);

const projectLogRecord = (record: NativeLogRecord) =>
  optionResult(
    Option.flatMap(Option.filter(Option.fromUndefinedOr(readStringValue(record.body)), isTelemetryLogMessage), (body) =>
      Option.map(Option.filter(Option.some(record), hasValidLogSeverity), (valid): NativeLogRecord => {
        const attributes = projectAttributes(valid.attributes);

        const projected: MutableNativeLogRecord = {
          timeUnixNano: valid.timeUnixNano,
          observedTimeUnixNano: valid.observedTimeUnixNano,
          severityNumber: valid.severityNumber,
          severityText: valid.severityText,
          body: { stringValue: body },
          attributes,
          droppedAttributesCount: projectedDroppedCount(
            valid.droppedAttributesCount,
            valid.attributes.length,
            attributes.length,
          ),
        };

        // Native SDK optional fields must be assigned only when present; undefined is observably different.
        Option.map(Option.filter(Option.fromUndefinedOr(valid.traceId), isHexTraceId), (traceId) => {
          projected.traceId = traceId;
        });
        Option.map(Option.filter(Option.fromUndefinedOr(valid.spanId), isHexSpanId), (spanId) => {
          projected.spanId = spanId;
        });

        return projected;
      }),
    ),
  );

const projectPresentLogRecord = (record: NativeLogRecord | undefined) =>
  Result.flatMap(optionResult(Option.fromUndefinedOr(record)), projectLogRecord);

const projectScopeLogs = (scopeLog: NativeScopeLogs) =>
  optionResult(
    Option.flatMap(
      Option.filter(Option.fromUndefinedOr(scopeLog.scope?.name), isTelemetryInstrumentationName),
      (name) =>
        Option.flatMap(Option.fromUndefinedOr(scopeLog.logRecords), (records) => {
          const logRecords = Array.fromIterable(
            Iterable.filterMap(Iterable.take(records, MAX_RECORDS), projectPresentLogRecord),
          );

          return Option.map(Option.filter(Option.some(logRecords), Array.isArrayNonEmpty), (logRecords) => ({
            scope: { name },
            logRecords,
          }));
        }),
    ),
  );

const projectPresentScopeLogs = (scope: NativeScopeLogs | undefined) =>
  Result.flatMap(optionResult(Option.fromUndefinedOr(scope)), projectScopeLogs);

const projectResourceLogs = (resourceLog: NativeResourceLogs) =>
  optionResult(
    Option.flatMap(Option.fromUndefinedOr(resourceLog.resource), (resource) => {
      const scopeLogs = Array.fromIterable(
        Iterable.filterMap(Iterable.take(resourceLog.scopeLogs, MAX_SCOPE_GROUPS), projectPresentScopeLogs),
      );

      return Option.map(Option.filter(Option.some(scopeLogs), Array.isArrayNonEmpty), (scopeLogs) => ({
        resource: projectResource(resource),
        scopeLogs,
      }));
    }),
  );

const projectPresentResourceLogs = (resource: NativeResourceLogs | undefined) =>
  Result.flatMap(optionResult(Option.fromUndefinedOr(resource)), projectResourceLogs);

export const sanitizeTelemetryLogs = (data: OtlpLogger.LogsData): OtlpLogger.LogsData => ({
  resourceLogs: Array.fromIterable(
    Iterable.filterMap(Iterable.take(data.resourceLogs, MAX_RESOURCE_GROUPS), projectPresentResourceLogs),
  ),
});
