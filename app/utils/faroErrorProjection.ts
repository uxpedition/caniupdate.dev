import type { ExceptionEvent, ExceptionEventExtended, ExceptionStackFrame } from '@grafana/faro-web-sdk';
import { Array as Arr, Iterable, Match, Number as Num, Option, Result, Schema, String as Str } from 'effect';
import { constUndefined } from 'effect/Function';

import { isErrorAttributeKey, sanitizeErrorAttribute, sanitizeErrorFrame } from '#shared/telemetry/telemetryError';

const isScalarString = Schema.is(Schema.String);

const nonEmptyAttribute = Option.filter(Str.isNonEmpty);

const errorAttributeKey = Option.liftPredicate(isErrorAttributeKey);

export const addErrorAttribute = (attributes: Record<string, string>, key: string, value: string | undefined): void => {
  Option.gen(function* () {
    const present = yield* Option.fromUndefinedOr(value);
    const acceptedKey = yield* errorAttributeKey(key);
    const sanitized = yield* nonEmptyAttribute(Option.fromUndefinedOr(sanitizeErrorAttribute(acceptedKey, present)));

    attributes[acceptedKey] = sanitized;
  });
};

// Effect lastIndexOf has no position; keep Faro's bounded last-colon codec native.
// Effect's numeric constructor retains the SDK coordinate coercion.
const locationFrame = (
  location: string,
  columnSeparator = location.lastIndexOf(':'),
  lineSeparator = location.lastIndexOf(':', Num.subtract(columnSeparator, 1)),
): ExceptionStackFrame => ({
  filename: Str.slice(0, lineSeparator)(location),
  lineno: Num.Number(Str.slice(Num.sum(lineSeparator, 1), columnSeparator)(location)),
  colno: Num.Number(Str.slice(Num.sum(columnSeparator, 1))(location)),
  function: '',
});

type LocatedFrame = ExceptionStackFrame & { filename: string; lineno: number; colno: number };

const frameWithCoordinates = Result.liftPredicate(
  (frame: ExceptionStackFrame): frame is LocatedFrame =>
    isScalarString(frame.filename) && frame.lineno !== undefined && frame.colno !== undefined,
  constUndefined,
);

const locationEvidence = Result.fromOption(constUndefined);

const nonNegativeIndex = Result.liftPredicate((index: number) => !(index < 0), constUndefined);

const sanitizedFrame = (frame: ExceptionStackFrame): Result.Result<ExceptionStackFrame, void> =>
  Result.gen(function* () {
    const located = yield* frameWithCoordinates(frame);

    const location = yield* locationEvidence(
      Option.fromUndefinedOr(sanitizeErrorFrame(located.filename, located.lineno, located.colno)),
    );

    const columnSeparator = location.lastIndexOf(':');
    const lineSeparator = location.lastIndexOf(':', Num.subtract(columnSeparator, 1));

    yield* nonNegativeIndex(columnSeparator);
    yield* nonNegativeIndex(lineSeparator);

    return locationFrame(location, columnSeparator, lineSeparator);
  });

const projectStackFrames = Option.match({
  onNone: (): ExceptionStackFrame[] => [],
  // Snapshot via the SDK array's own slice; forEach keeps native iterator/getter/close phases.
  onSome: (frames: ReadonlyArray<ExceptionStackFrame>) => {
    const safe: ExceptionStackFrame[] = [];

    const outcomes = {
      onFailure: constUndefined,
      onSuccess: (frame: ExceptionStackFrame) => {
        safe.push(frame);
      },
    };

    Iterable.forEach(frames.slice(0, 20), (frame) => {
      Result.match(sanitizedFrame(frame), outcomes);
    });

    return safe;
  },
});

export const safeStackFrames = (frames: ReadonlyArray<ExceptionStackFrame> | undefined): ExceptionStackFrame[] =>
  projectStackFrames(Option.fromUndefinedOr(frames));

const frameLocations = Arr.map(({ filename, lineno, colno }: ExceptionStackFrame) => `${filename}:${lineno}:${colno}`);

const joinLocations = Arr.join('\n');

export const stackLocations = (frames: ReadonlyArray<ExceptionStackFrame>): string =>
  joinLocations(frameLocations(frames));

const parseLocations = Arr.map((location: string) => locationFrame(location));

const retainedStackFrames = Option.map((stack: string) => safeStackFrames(parseLocations(Str.split(stack, '\n'))));

const eventType = Match.fn((event: ExceptionEventExtended) => isScalarString(event.type)).pipe(
  Match.when(true, (_scalar, event) => event.type),
  Match.orElse(() => 'Error'),
);

const eventTimestamp = Match.fn((event: ExceptionEventExtended) => isScalarString(event.timestamp)).pipe(
  Match.when(true, (_scalar, event) => event.timestamp),
  Match.orElse(() => ''),
);

const typeOrDefault = Option.getOrElse(() => 'Error');

const isNonEmptyFrames = (frames: ExceptionStackFrame[]) => Arr.isReadonlyArrayNonEmpty(frames);

const frameEvidence = Option.liftPredicate(isNonEmptyFrames);

const nonEmptyRetainedFrames = Option.filter(isNonEmptyFrames);

const stackText = Option.flatMap((frames: ExceptionStackFrame[]) =>
  Option.fromUndefinedOr(sanitizeErrorAttribute('exception.stacktrace', stackLocations(frames))),
);

export const safeExceptionEvent = (event: ExceptionEventExtended): ExceptionEvent => {
  const type = typeOrDefault(Option.fromNullishOr(sanitizeErrorAttribute('exception.type', eventType(event))));
  const frames = safeStackFrames(event.stacktrace?.frames);
  const retained = retainedStackFrames(stackText(frameEvidence(frames)));

  // Faro routes exceptions by a string value. Prose stays empty; absent stacktrace stays absent.
  const safeEvent = { timestamp: eventTimestamp(event), type, value: '' };

  return Option.match(nonEmptyRetainedFrames(retained), {
    onNone: () => safeEvent,
    onSome: (retainedFrames) => ({ ...safeEvent, stacktrace: { frames: retainedFrames } }),
  });
};
