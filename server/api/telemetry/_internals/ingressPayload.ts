import { Array, Number as Num, Result } from 'effect';

import type {
  SanitizedLogsData,
  SanitizedTelemetryPayload,
  SanitizedTraceData,
  TelemetryResource,
  TelemetrySignal,
} from '#shared/telemetry/telemetry.defs';

import { TelemetryIngressError } from './ingress';

// This private attribute is serialized to JSON; no object reference crosses the export boundary.
const browserServiceAttribute: TelemetryResource['attributes'][number] = {
  key: 'service.name',
  value: { stringValue: 'can-i-update-browser' },
};

const hasServiceName = (attribute: TelemetryResource['attributes'][number]): boolean =>
  attribute.key === 'service.name';

const forceBrowserResource = (resource: TelemetryResource): TelemetryResource => ({
  attributes: [browserServiceAttribute],
  droppedAttributesCount: Num.min(
    65_535,
    Num.subtract(
      Num.sum(resource.droppedAttributesCount, resource.attributes.length),
      Num.Number(Array.some(resource.attributes, hasServiceName)),
    ),
  ),
});

const forceLogs = (group: SanitizedLogsData['resourceLogs'][number]): SanitizedLogsData['resourceLogs'][number] => ({
  ...group,
  resource: forceBrowserResource(group.resource),
});

const forceTraces = (
  group: SanitizedTraceData['resourceSpans'][number],
): SanitizedTraceData['resourceSpans'][number] => ({
  ...group,
  resource: forceBrowserResource(group.resource),
});

const mapLogs = Array.map(forceLogs);

const mapTraces = Array.map(forceTraces);

export const forceBrowserIdentity = (
  signal: TelemetrySignal,
  payload: SanitizedTelemetryPayload,
): Result.Result<SanitizedTelemetryPayload, TelemetryIngressError> => {
  if (signal === 'logs' && 'resourceLogs' in payload) {
    return Result.succeed({ ...payload, resourceLogs: mapLogs(payload.resourceLogs) });
  }

  if (signal === 'traces' && 'resourceSpans' in payload) {
    return Result.succeed({ ...payload, resourceSpans: mapTraces(payload.resourceSpans) });
  }

  return Result.fail(new TelemetryIngressError(400));
};
