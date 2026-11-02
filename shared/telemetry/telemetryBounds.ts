import { Array as Arr, Iterable, Number as Num, Record as Rec, Schema, String as Str } from 'effect';

import { MAX_DEPTH, MAX_NODES, MAX_RECORDS, MAX_STRING_LENGTH, MAX_TOTAL_STRING_LENGTH } from './telemetry.schema';

type BoundedState = { visited: number; stringLength: number };

type PendingValue = { value: unknown; depth: number };

const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown);

type UnknownRecord = typeof UnknownRecordSchema.Type;

type BoundedTelemetryValue = null | boolean | number | string | ReadonlyArray<unknown> | UnknownRecord;

const isJsonString = Schema.is(Schema.String);

const isJsonNumber = Schema.is(Schema.Number);

const isJsonBoolean = Schema.is(Schema.Boolean);

const isJsonArray = Schema.is(Schema.Array(Schema.Unknown));

const isJsonContainer = Schema.is(Schema.Union([UnknownRecordSchema, Schema.Array(Schema.Unknown)]));

const isFiniteNumber = Schema.is(Schema.Finite);

const withinStringLength = Num.isLessThanOrEqualTo(MAX_STRING_LENGTH);

const withinTotalStringLength = Num.isLessThanOrEqualTo(MAX_TOTAL_STRING_LENGTH);

const exceedsRecordCount = Num.isGreaterThan(MAX_RECORDS);

const exceedsKeyCount = Num.isGreaterThan(64);

const exceedsKeyLength = Num.isGreaterThan(128);

const exceedsNodeCount = Num.isGreaterThan(MAX_NODES);

const exceedsDepth = Num.isGreaterThan(MAX_DEPTH);

const addStringLength = (state: BoundedState, value: string): boolean => {
  state.stringLength = Num.sum(state.stringLength, Str.length(value));

  return withinStringLength(Str.length(value)) && withinTotalStringLength(state.stringLength);
};

const enqueueArray = (values: ReadonlyArray<unknown>, pending: Array<PendingValue>, depth: number): boolean => {
  const count = Arr.length(values);

  // A hostile array proxy can report NaN; native `>` did not reject that length.
  if (count === count && exceedsRecordCount(count)) return false;

  Iterable.forEach(values, (value) => pending.push({ value, depth }));

  return true;
};

const enqueueRecord = (
  value: UnknownRecord,
  pending: Array<PendingValue>,
  depth: number,
  state: BoundedState,
): boolean => {
  const keys = Rec.keys(value);

  if (exceedsKeyCount(Arr.length(keys))) return false;

  return !Iterable.some(keys, (key) => {
    if (exceedsKeyLength(Str.length(key)) || !addStringLength(state, key)) return true;
    const child = value[key];

    if (child !== undefined) pending.push({ value: child, depth });

    return false;
  });
};

const isBoundedPrimitive = (value: unknown, state: BoundedState): value is string | number | boolean | null => {
  if (isJsonString(value)) return addStringLength(state, value);

  if (isJsonNumber(value)) return isFiniteNumber(value);

  return value === null || isJsonBoolean(value);
};

const enqueueChildren = (
  value: UnknownRecord | ReadonlyArray<unknown>,
  pending: Array<PendingValue>,
  depth: number,
  seen: WeakSet<object>,
  state: BoundedState,
): boolean => {
  // Weak identity must not hash or inspect SDK objects (including getters and cycles).
  if (seen.has(value)) return false;
  seen.add(value);

  return isJsonArray(value) ? enqueueArray(value, pending, depth) : enqueueRecord(value, pending, depth, state);
};

// Keep the owned LIFO array in place: Effect's immutable array operations copy it.
// The iterator only drains storage; the consumer owns admission and child scheduling.
function* pendingValues(pending: Array<PendingValue>): Generator<PendingValue | undefined> {
  while (Arr.isReadonlyArrayNonEmpty(pending)) yield pending.pop();
}

const isBoundedJson = (value: unknown): value is BoundedTelemetryValue => {
  const pending: Array<PendingValue> = [{ value, depth: 0 }];
  const seen = new WeakSet<object>();
  const state: BoundedState = { visited: 0, stringLength: 0 };

  return !Iterable.some(pendingValues(pending), (current) => {
    if (current === undefined) return true;
    state.visited = Num.increment(state.visited);

    if (exceedsNodeCount(state.visited) || exceedsDepth(current.depth)) return true;

    if (isBoundedPrimitive(current.value, state)) return false;

    if (!isJsonContainer(current.value)) return true;

    return !enqueueChildren(current.value, pending, Num.increment(current.depth), seen, state);
  });
};

const BoundedTelemetryValueSchema = Schema.declare((value: unknown): value is BoundedTelemetryValue => {
  if (!isBoundedJson(value)) throw new TypeError('Telemetry payload exceeds safety limits');

  return true;
});

/** Enforce traversal budgets before an OTLP decoder can traverse or copy the payload. */
export const decodeBoundedTelemetryValue = Schema.decodeUnknownSync(BoundedTelemetryValueSchema);
