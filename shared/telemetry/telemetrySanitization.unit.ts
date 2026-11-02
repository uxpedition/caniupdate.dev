import type { OtlpLogger, OtlpTracer } from 'effect/observability';
import { describe, expect, it } from 'vitest';

import { decodeTelemetryPayload } from './telemetry.defs';
import { MAX_DROPPED_COUNT, MAX_LINKS, MAX_RECORDS } from './telemetry.schema';
import { sanitizeTelemetryLogs, sanitizeTelemetryTraces } from './telemetrySanitization';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';

const ROOT_SPAN_ID = '00f067aa0ba902b7';

const HTTP_SPAN_ID = '00f067aa0ba902b8';

const CHILD_SPAN_ID = '00f067aa0ba902b9';

const TIME = '1700000000000000000';

const responseHeaders = Array.from({ length: 33 }, (_, index) => ({
  key: `http.response.header.x-${index}`,
  value: { stringValue: `provider-header-${index}` },
}));

const span = (
  spanId: string,
  name: string,
  options: {
    readonly parentSpanId?: string;
    readonly attributes?: OtlpTracer.TraceData['resourceSpans'][number]['scopeSpans'][number]['spans'][number]['attributes'];
    readonly events?: OtlpTracer.TraceData['resourceSpans'][number]['scopeSpans'][number]['spans'][number]['events'];
    readonly status?: OtlpTracer.TraceData['resourceSpans'][number]['scopeSpans'][number]['spans'][number]['status'];
    readonly links?: OtlpTracer.TraceData['resourceSpans'][number]['scopeSpans'][number]['spans'][number]['links'];
  } = {},
): OtlpTracer.TraceData['resourceSpans'][number]['scopeSpans'][number]['spans'][number] => ({
  traceId: TRACE_ID,
  spanId,
  parentSpanId: options.parentSpanId,
  name,
  kind: 1,
  startTimeUnixNano: TIME,
  endTimeUnixNano: TIME,
  attributes: options.attributes ?? [],
  droppedAttributesCount: 0,
  events: options.events ?? [],
  droppedEventsCount: 0,
  status: options.status ?? { code: 0 as const },
  links: options.links ?? [],
  droppedLinksCount: 0,
});

type NativeLog = NonNullable<OtlpLogger.LogsData['resourceLogs'][number]['scopeLogs'][number]['logRecords']>[number];

const logRecord = (overrides: Partial<NativeLog> = {}): NativeLog => ({
  timeUnixNano: TIME,
  observedTimeUnixNano: TIME,
  severityNumber: 9,
  severityText: 'Info',
  body: { stringValue: 'runtime.error' },
  attributes: [],
  droppedAttributesCount: 0,
  ...overrides,
});

describe('telemetry sanitization', () => {
  it('removes unreviewed oversized spans and private fields before strict bounds while retaining trace links', () => {
    const privateText = `provider-response-secret-${'x'.repeat(262_145)}`;

    const nativeBatch = {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: 'can-i-update-briefing' } },
              { key: '__proto__', value: { stringValue: privateText } },
              { key: 'constructor', value: { stringValue: privateText } },
            ],
            droppedAttributesCount: 0,
          },
          scopeSpans: [
            {
              scope: { name: 'effect' },
              spans: [
                span(ROOT_SPAN_ID, 'briefing.generation', {
                  attributes: [
                    { key: '__proto__', value: { stringValue: privateText } },
                    { key: 'constructor', value: { stringValue: privateText } },
                  ],
                }),
                span(HTTP_SPAN_ID, 'http.client POST', {
                  parentSpanId: ROOT_SPAN_ID,
                  attributes: responseHeaders,
                  status: { code: 2, message: privateText },
                  events: [
                    {
                      name: privateText,
                      timeUnixNano: TIME,
                      attributes: [{ key: 'provider.response.payload', value: { stringValue: privateText } }],
                      droppedAttributesCount: 0,
                    },
                  ],
                }),
                span(CHILD_SPAN_ID, 'briefing.generation.accepted', {
                  parentSpanId: ROOT_SPAN_ID,
                  attributes: responseHeaders,
                  status: { code: 2, message: privateText },
                  events: [
                    {
                      name: privateText,
                      timeUnixNano: TIME,
                      attributes: [{ key: 'provider.response.payload', value: { stringValue: privateText } }],
                      droppedAttributesCount: 0,
                    },
                  ],
                  links: [
                    {
                      traceId: TRACE_ID,
                      spanId: ROOT_SPAN_ID,
                      attributes: [
                        { key: 'relationship', value: { stringValue: 'shared-generation' } },
                        { key: 'provider.payload', value: { stringValue: privateText } },
                      ],
                      droppedAttributesCount: 0,
                    },
                  ],
                }),
              ],
            },
          ],
        },
      ],
    } satisfies OtlpTracer.TraceData;

    const decoded = decodeTelemetryPayload('traces')(sanitizeTelemetryTraces(nativeBatch));
    const spans = decoded.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans));
    const root = spans.find(({ name }) => name === 'briefing.generation');
    const child = spans.find(({ name }) => name === 'briefing.generation.accepted');

    expect(spans.map(({ name }) => name).sort()).toEqual(['briefing.generation', 'briefing.generation.accepted']);
    expect(root).toMatchObject({ traceId: TRACE_ID, spanId: ROOT_SPAN_ID });
    expect(child).toMatchObject({
      traceId: TRACE_ID,
      spanId: CHILD_SPAN_ID,
      parentSpanId: ROOT_SPAN_ID,
      attributes: [],
      status: { code: 2 },
      events: [],
      links: [
        {
          traceId: TRACE_ID,
          spanId: ROOT_SPAN_ID,
          attributes: [{ key: 'relationship', value: { stringValue: 'shared-generation' } }],
        },
      ],
    });
    expect(JSON.stringify(decoded)).not.toContain('provider-response-secret');
    expect(JSON.stringify(decoded)).not.toContain('provider-header-');
  });

  it('retains the first valid duplicate and omits invalid log IDs without borrowing attributes', () => {
    const attributes = [
      Object.freeze({ key: 'outcome', value: Object.freeze({ stringValue: 'invalid' }) }),
      Object.freeze({ key: 'outcome', value: Object.freeze({ stringValue: 'success' }) }),
      Object.freeze({ key: 'outcome', value: Object.freeze({ stringValue: 'failure' }) }),
    ];

    Object.freeze(attributes);
    const record = Object.freeze(logRecord({ attributes, traceId: 'invalid', spanId: '0000000000000000' }));

    const input: OtlpLogger.LogsData = {
      resourceLogs: [
        {
          resource: { attributes: [], droppedAttributesCount: 0 },
          scopeLogs: [{ scope: { name: 'effect' }, logRecords: [record] }],
        },
      ],
    };

    const projected = sanitizeTelemetryLogs(input);
    const output = projected.resourceLogs[0]?.scopeLogs[0]?.logRecords?.[0];

    expect(output).toStrictEqual({
      timeUnixNano: TIME,
      observedTimeUnixNano: TIME,
      severityNumber: 9,
      severityText: 'Info',
      body: { stringValue: 'runtime.error' },
      attributes: [{ key: 'outcome', value: { stringValue: 'success' } }],
      droppedAttributesCount: 2,
    });
    expect(output?.attributes[0]).not.toBe(attributes[1]);
    expect(decodeTelemetryPayload('logs')(projected).resourceLogs[0]?.scopeLogs[0]?.logRecords[0]).toStrictEqual(
      output,
    );
    expect(record.attributes).toBe(attributes);
    expect(sanitizeTelemetryLogs(input).resourceLogs[0]?.scopeLogs[0]?.logRecords?.[0]).not.toBe(output);
  });

  it('counts rejected links before the accepted-link cap and saturates redaction counts', () => {
    const links = [
      { traceId: 'invalid', spanId: ROOT_SPAN_ID, attributes: [], droppedAttributesCount: 0 },
      ...Array.from({ length: MAX_LINKS + 1 }, (_, index) => ({
        traceId: TRACE_ID,
        spanId: (index + 1).toString(16).padStart(16, '0'),
        attributes: [],
        droppedAttributesCount: 0,
      })),
    ];

    const input: OtlpTracer.TraceData = {
      resourceSpans: [
        {
          resource: { attributes: [], droppedAttributesCount: 0 },
          scopeSpans: [
            {
              scope: { name: 'effect' },
              spans: [
                { ...span(ROOT_SPAN_ID, 'briefing.generation', { links }), droppedLinksCount: MAX_DROPPED_COUNT },
              ],
            },
          ],
        },
      ],
    };

    const output = sanitizeTelemetryTraces(input).resourceSpans[0]?.scopeSpans[0]?.spans[0];

    expect(output?.links.map(({ spanId }) => spanId)).toEqual(
      Array.from({ length: MAX_LINKS }, (_, index) => (index + 1).toString(16).padStart(16, '0')),
    );
    expect(output?.droppedLinksCount).toBe(MAX_DROPPED_COUNT);
    expect(links[MAX_LINKS + 1]?.spanId).toBe('0000000000000011');
  });

  it('saturates unsafe integer counts across trace and log projections before strict decoding', () => {
    const count = 2 ** 53;
    const resource = { attributes: [], droppedAttributesCount: count };

    const traces: OtlpTracer.TraceData = {
      resourceSpans: [
        {
          resource,
          scopeSpans: [
            {
              scope: { name: 'effect' },
              spans: [
                {
                  ...span(ROOT_SPAN_ID, 'briefing.generation', {
                    links: [
                      {
                        traceId: TRACE_ID,
                        spanId: CHILD_SPAN_ID,
                        attributes: [],
                        droppedAttributesCount: count,
                      },
                    ],
                  }),
                  droppedAttributesCount: count,
                  droppedEventsCount: count,
                  droppedLinksCount: count,
                },
              ],
            },
          ],
        },
      ],
    };

    const logs: OtlpLogger.LogsData = {
      resourceLogs: [
        {
          resource,
          scopeLogs: [{ scope: { name: 'effect' }, logRecords: [logRecord({ droppedAttributesCount: count })] }],
        },
      ],
    };

    const projectedTraces = sanitizeTelemetryTraces(traces);
    const projectedLogs = sanitizeTelemetryLogs(logs);

    const expectedTraces = {
      resourceSpans: [
        {
          resource: { droppedAttributesCount: MAX_DROPPED_COUNT },
          scopeSpans: [
            {
              spans: [
                {
                  droppedAttributesCount: MAX_DROPPED_COUNT,
                  droppedEventsCount: MAX_DROPPED_COUNT,
                  droppedLinksCount: MAX_DROPPED_COUNT,
                  links: [{ droppedAttributesCount: MAX_DROPPED_COUNT }],
                },
              ],
            },
          ],
        },
      ],
    };

    const expectedLogs = {
      resourceLogs: [
        {
          resource: { droppedAttributesCount: MAX_DROPPED_COUNT },
          scopeLogs: [{ logRecords: [{ droppedAttributesCount: MAX_DROPPED_COUNT }] }],
        },
      ],
    };

    expect(projectedTraces).toMatchObject(expectedTraces);
    expect(projectedLogs).toMatchObject(expectedLogs);
    expect(decodeTelemetryPayload('traces')(projectedTraces)).toMatchObject(expectedTraces);
    expect(decodeTelemetryPayload('logs')(projectedLogs)).toMatchObject(expectedLogs);
  });

  it('caps source record positions before rejecting private names and messages', () => {
    const spans = [
      ...Array.from({ length: MAX_RECORDS }, () => span(ROOT_SPAN_ID, 'private-provider-operation')),
      span(CHILD_SPAN_ID, 'briefing.generation'),
    ];

    const traces: OtlpTracer.TraceData = {
      resourceSpans: [
        {
          resource: { attributes: [], droppedAttributesCount: 0 },
          scopeSpans: [{ scope: { name: 'effect' }, spans }],
        },
      ],
    };

    const logs: OtlpLogger.LogsData = {
      resourceLogs: [
        {
          resource: { attributes: [], droppedAttributesCount: 0 },
          scopeLogs: [
            {
              scope: { name: 'effect' },
              logRecords: [
                ...Array.from({ length: MAX_RECORDS }, () =>
                  logRecord({ body: { stringValue: 'private-provider-message' } }),
                ),
                logRecord(),
              ],
            },
          ],
        },
      ],
    };

    expect(sanitizeTelemetryTraces(traces)).toStrictEqual({ resourceSpans: [] });
    expect(sanitizeTelemetryLogs(logs)).toStrictEqual({ resourceLogs: [] });
  });
});
