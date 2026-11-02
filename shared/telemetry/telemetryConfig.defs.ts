import { Array as Arr, flow, Match, Option, Record as Rec, Result, Schema, String as Str } from 'effect';

export const TelemetryRuntimeConfigSchema = Schema.Struct({ enabled: Schema.Boolean });

export type TelemetryRuntimeConfig = typeof TelemetryRuntimeConfigSchema.Type;

export const decodeTelemetryRuntimeConfig = Schema.decodeUnknownSync(TelemetryRuntimeConfigSchema, {
  errors: 'all',
  onExcessProperty: 'error',
});

const HeaderRecordSchema = Schema.Record(Schema.String, Schema.Unknown);

type HeaderRecord = typeof HeaderRecordSchema.Type;

const decodeHeaderRecord = Schema.decodeUnknownSync(HeaderRecordSchema, { errors: 'all' });

const isScalarString = Schema.is(Schema.String);

/** Native JSON parsing and the existing record decoder share the original catch boundary. */
const parseJsonHeaderRecord = (text: string) =>
  Result.try(() => decodeHeaderRecord(JSON.parse(text))).pipe(Result.getOrUndefined);

/** Parse JSON text into a header record; empty or malformed text yields nothing. */
const parseHeaderRecord = Match.type<string>().pipe(
  Match.when(flow(Str.trim, Str.isEmpty), () => undefined),
  Match.orElse(parseJsonHeaderRecord),
);

const headerRecordFrom = Match.type<string | HeaderRecord | undefined>().pipe(
  Match.when(isScalarString, parseHeaderRecord),
  Match.orElse((record) => record),
);

const isStringEntry = (entry: [string, unknown]): entry is [string, string] => isScalarString(entry[1]);

const projectHeaders = flow(
  // Snapshot all values before filtering. Record.toEntries does not recheck keys deleted/hidden by earlier getters.
  Object.entries<unknown>,
  Arr.filter(isStringEntry),
  Rec.fromEntries,
);

/** Decode JSON text or a header record at ingress; malformed configuration contributes no headers. */
export const decodeTelemetryHeaders = flow(
  Schema.decodeUnknownResult(Schema.Union([Schema.String, HeaderRecordSchema]), { errors: 'all' }),
  Result.getOrUndefined,
  headerRecordFrom,
  Option.fromUndefinedOr,
  Option.map(projectHeaders),
  Option.getOrElse((): Record<string, string> => ({})),
);
