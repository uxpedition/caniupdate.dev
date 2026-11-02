import { Array, MutableHashMap, Number, Option, Schema, String } from 'effect';
import type { AcceptableValue } from 'reka-ui';

import type { SelectOption } from './select.defs';

export const isPositive = Number.isGreaterThan(0);

export const nullableSelection = (value: string | null | undefined): string | null =>
  Option.getOrNull(Option.fromNullishOr(value));

const emptySearchTerm = () => '';

export const initialSearchTerm = (value: string | null | undefined): string =>
  Option.getOrElse(Option.fromNullishOr(value), emptySearchTerm);

export const hasSearchTerm = (value: string): boolean => String.isNonEmpty(String.trim(value));

export const isEmptySearchTerm = (value: string): boolean => String.isEmpty(String.trim(value));

const optionValue = (option: SelectOption): string => option.value;

export const optionValues = Array.map(optionValue);

const indexOption = (
  index: MutableHashMap.MutableHashMap<string, SelectOption>,
  option: SelectOption,
): MutableHashMap.MutableHashMap<string, SelectOption> => MutableHashMap.set(index, option.value, option);

// MutableHashMap replaces values without inspecting option fields or retaining equal duplicates.
// Rendering resolves duplicate values to the last option; selected labels use the first match.
export const indexOptions = (options: readonly SelectOption[]): MutableHashMap.MutableHashMap<string, SelectOption> =>
  Array.reduce(options, MutableHashMap.empty<string, SelectOption>(), indexOption);

export const optionLabel = Option.flatMap((option: SelectOption) => Option.fromNullishOr(option.label));

const noSeparator = () => false;

export const separatorBefore = (option: SelectOption | undefined): boolean =>
  Option.getOrElse(Option.fromNullishOr(option?.separatorBefore), noSeparator);

const isScalarString = Schema.is(Schema.String);

const scalarString = Option.liftPredicate<AcceptableValue, string>(isScalarString);

export const scalarSelection = (value: AcceptableValue): string | null => Option.getOrNull(scalarString(value));

export const searchPlaceholderOrDefault = Option.getOrElse(() => 'Search options');

export const emptyMessageOrDefault = Option.getOrElse(() => 'No matching options');

export const disabledOrDefault = Option.getOrElse(() => false);
