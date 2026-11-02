import { flow, Option, Predicate, Result, Schema, String as Str } from 'effect';

export type TraceContext = { readonly traceId: string; readonly spanId: string };

const ZERO_TRACE_ID = '00000000000000000000000000000000';

const ZERO_SPAN_ID = '0000000000000000';

const TRACEPARENT_LENGTH = 55;

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

const isTraceHex = Schema.is(Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/)));

const isSpanHex = Schema.is(Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/)));

export const TraceContextSchema: Schema.Codec<TraceContext> = Schema.Struct({
  traceId: Schema.String.check(
    Schema.makeFilter(
      Predicate.and((value: string) => Str.length(value) === 32, isTraceHex),
      {
        expected: '32 lowercase hexadecimal characters',
      },
    ),
    Schema.makeFilter(Predicate.not(Schema.is(Schema.Literal(ZERO_TRACE_ID))), { expected: 'a nonzero trace ID' }),
  ),
  spanId: Schema.String.check(
    Schema.makeFilter(
      Predicate.and((value: string) => Str.length(value) === 16, isSpanHex),
      {
        expected: '16 lowercase hexadecimal characters',
      },
    ),
    Schema.makeFilter(Predicate.not(Schema.is(Schema.Literal(ZERO_SPAN_ID))), { expected: 'a nonzero span ID' }),
  ),
});

/** Invalid or undeclared persisted diagnostics are absent, never submission failures. */
export const decodeTraceContext = flow(
  Schema.decodeUnknownResult(TraceContextSchema, { errors: 'all', onExcessProperty: 'error' }),
  Result.getOrUndefined,
);

const decodeParentMatch = (match: RegExpExecArray) => {
  const traceId = match[1];
  const spanId = match[2];

  return Option.gen(function* () {
    const trace = yield* Option.fromUndefinedOr(traceId);
    const span = yield* Option.fromUndefinedOr(spanId);

    return yield* Option.fromUndefinedOr(decodeTraceContext({ traceId: trace, spanId: span }));
  });
};

/** Parse only the W3C version-00 shape. Incoming sampling flags do not control local console logging. */
export const parseTraceparent = flow(
  Option.fromNullishOr<string | null | undefined>,
  Option.filter((value) => Str.length(value) === TRACEPARENT_LENGTH),
  // String.match dispatches through Symbol.match; retain the original RegExp.exec capture boundary.
  Option.flatMap((value) => Option.fromNullOr(TRACEPARENT.exec(value))),
  Option.flatMap(decodeParentMatch),
  Option.getOrUndefined,
);

/** Emit the local sampled flag regardless of the inbound parent flags. */
export const formatTraceparent = ({ traceId, spanId }: TraceContext): string => {
  // Template coercion uses the string hint (unlike concat's +); read both fields before coercing either.
  const trace = Str.concat('00-', `${traceId}`);
  const parent = Str.concat(Str.concat(trace, '-'), `${spanId}`);

  return Str.concat(parent, '-01');
};
