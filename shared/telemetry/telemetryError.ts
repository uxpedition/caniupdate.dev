import {
  Array as Arr,
  flow,
  Iterable,
  Match,
  Number as Num,
  Option,
  Record as Rec,
  Schema,
  String as Str,
} from 'effect';

const isScalarString = Schema.is(Schema.String);

type ErrorTypeName = 'Error' | 'TypeError' | 'RangeError' | 'ReferenceError' | 'SyntaxError' | 'URIError' | 'EvalError';

type ErrorSourceName =
  | 'browser'
  | 'vue'
  | 'app'
  | 'chunk'
  | 'server'
  | 'browser.vue'
  | 'browser.app'
  | 'browser.chunk'
  | 'browser.rejection'
  | 'browser.error'
  | 'browser.socket'
  | 'nuxt'
  | 'nuxt.ssr'
  | 'nuxt.vue'
  | 'evidence'
  | 'briefing'
  | 'platform';

/** Exhaustive over the union, so a new member cannot be added to the type without a table entry. */
const finiteTable =
  <T extends string>(table: Readonly<Record<T, true>>) =>
  (value: string): value is T =>
    Rec.has<string, true>(table, value);

const ERROR_TYPES: Readonly<Record<ErrorTypeName, true>> = {
  Error: true,
  TypeError: true,
  RangeError: true,
  ReferenceError: true,
  SyntaxError: true,
  URIError: true,
  EvalError: true,
};

const ERROR_SOURCES: Readonly<Record<ErrorSourceName, true>> = {
  browser: true,
  vue: true,
  app: true,
  chunk: true,
  server: true,
  'browser.vue': true,
  'browser.app': true,
  'browser.chunk': true,
  'browser.rejection': true,
  'browser.error': true,
  'browser.socket': true,
  nuxt: true,
  'nuxt.ssr': true,
  'nuxt.vue': true,
  evidence: true,
  briefing: true,
  platform: true,
};

const ERROR_KEYS: Readonly<Record<ErrorAttributeKey, true>> = {
  'exception.type': true,
  'exception.stacktrace': true,
  'error.source': true,
};

const isErrorTypeName = finiteTable(ERROR_TYPES);

const isErrorSourceName = finiteTable(ERROR_SOURCES);

const CODE_FILE = /^[A-Za-z0-9_.-]+\.(?:[cm]?js|tsx?|vue)$/;

export type ErrorAttributeKey = 'exception.type' | 'exception.stacktrace' | 'error.source';

export const isErrorAttributeKey = (key: string): key is ErrorAttributeKey => Rec.has<string, true>(ERROR_KEYS, key);

// SDK Error accessors can throw; preserve the guarded read without inspecting other fields.
const readErrorString = (error: Error, key: 'name' | 'stack'): string | undefined => {
  try {
    const value: unknown = error[key];

    return isScalarString(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

const firstNormalizedFrames = Arr.take(20)<string>;

const normalizedFrames = Arr.filter<string>((frame) =>
  /^[A-Za-z0-9_.-]+\.(?:[cm]?js|tsx?|vue):\d{1,9}:\d{1,9}$/.test(frame),
);

const joinFrames = Arr.join('\n');

const truncateStack = Str.slice(0, 2_048);

const nonEmptyFrames = Option.liftPredicate(Arr.isReadonlyArrayNonEmpty<string>);

const joinedFrames = flow(nonEmptyFrames, Option.map(joinFrames), Option.getOrUndefined);

const normalizedStackTrace = flow(
  Str.split('\n'),
  firstNormalizedFrames,
  normalizedFrames,
  nonEmptyFrames,
  Option.map(flow(joinFrames, truncateStack)),
  Option.getOrUndefined,
);

const errorAttributeValue = Match.fn((key: ErrorAttributeKey, _value: string) => key).pipe(
  Match.when('exception.type', (_matched, _key, value) => (isErrorTypeName(value) ? value : 'Error')),
  Match.when('error.source', (_matched, _key, value) => (isErrorSourceName(value) ? value : undefined)),
  Match.orElse((_matched, _key, value) => normalizedStackTrace(value)),
);

const exceedsAttributeLength = Num.isGreaterThan(16_384);

const exceedsFilenameLength = Num.isGreaterThan(2_048);

/** Reviewed type, source and code-file stack fields only; exception prose is never exported. */
export const sanitizeErrorAttribute = (key: ErrorAttributeKey, value: string): string | undefined => {
  const length = Str.length(value);

  if (length === length && exceedsAttributeLength(length)) return undefined;

  return errorAttributeValue(key, value);
};

/** Reduce V8/JSC/SpiderMonkey stack lines to normalized code file locations; everything else is omitted. */
// Keep RegExp.exec rather than String.match: Symbol.match is not part of this parser.
const stackLineFrame = (line: string): Option.Option<string> => {
  const match = /(?:^|at\s+|@|\()(.+):(\d{1,9}):(\d{1,9})\)?$/.exec(Str.trim(line));

  if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) return Option.none();

  return Option.fromUndefinedOr(sanitizeErrorFrame(match[1], Num.Number(match[2]), Num.Number(match[3])));
};

const stackLines = flow(Str.split(/\r?\n/), Iterable.drop(1)<string>, Iterable.take(20)<string>);

export const sanitizeErrorStack = (stack: string): string | undefined => {
  const frames: string[] = [];

  const appendFrame = Option.map((frame: string) => {
    frames.push(frame);
  });

  Iterable.forEach(stackLines(stack ?? ''), (line) => appendFrame(stackLineFrame(line)));

  return joinedFrames(frames);
};

/** Canonical sanitized attribute set for one diagnostic; unreviewed sources export nothing. */
export const sanitizedErrorAttributes = (
  source: string,
  cause: unknown,
): Partial<Record<ErrorAttributeKey, string>> | undefined => {
  return Option.getOrUndefined(
    Option.gen(function* () {
      const safeSource = yield* Option.fromUndefinedOr(sanitizeErrorAttribute('error.source', source));
      const attributes: Partial<Record<ErrorAttributeKey, string>> = { 'error.source': safeSource };

      // Native instanceof admits SDK Errors without reading unrelated properties.
      if (!(cause instanceof Error)) {
        attributes['exception.type'] = 'Error';

        return attributes;
      }

      Option.map(
        Option.fromUndefinedOr(sanitizeErrorAttribute('exception.type', readErrorString(cause, 'name') ?? 'Error')),
        (safeType) => {
          attributes['exception.type'] = safeType;
        },
      );
      Option.map(Option.fromUndefinedOr(sanitizeErrorStack(readErrorString(cause, 'stack') ?? '')), (safeStack) => {
        attributes['exception.stacktrace'] = safeStack;
      });

      return attributes;
    }),
  );
};

/** Faro owns parsing; retain only a code filename and coordinates, never URL or function metadata. */
const LOCATION_MAX = 999_999_999;

const boundedLocation = Schema.is(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(LOCATION_MAX)),
);

const lastPathSegment = flow(Str.split(/[\\/]/), Arr.last);

const fileFromPath = flow(Option.flatMap(lastPathSegment), Option.getOrUndefined);

export const sanitizeErrorFrame = (filename: string, line: number, column: number): string | undefined => {
  const length = Str.length(filename);

  if ((length === length && exceedsFilenameLength(length)) || /^(?:data|blob|javascript):/i.test(filename))
    return undefined;

  if (!boundedLocation(line) || !boundedLocation(column)) return undefined;
  // Effect split has no limit argument; preserve the native first-segment read.
  const file = fileFromPath(Option.fromUndefinedOr(filename.split(/[?#]/, 1)[0]));

  if (file === undefined || !CODE_FILE.test(file)) return undefined;

  return `${file}:${line}:${column}`;
};
