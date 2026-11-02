import { Array, Number, Predicate, Schema, String, pipe } from 'effect';

import type { SelectOption } from '~/components/form/select.defs';

const isNumericTerm = Schema.is(Schema.String.check(Schema.isPattern(/^[\d.]+$/)));

const isNumericSegment = Schema.is(Schema.String.check(Schema.isPattern(/^\d+$/)));

const NUMERIC_SEGMENT_SEPARATOR = /[.-]/;

const filterNumericSegments = Array.filter<string>(isNumericSegment);

const joinNumericSegments = Array.join('.');

const numericSkeleton = (text: string) =>
  pipe(String.split(text, NUMERIC_SEGMENT_SEPARATOR), filterNumericSegments, joinNumericSegments);

const createTermRank = (term: string) => {
  const numeric = isNumericTerm(term);
  const startsWithTerm = String.startsWith(term);
  const includesDotTerm = String.includes(`.${term}`);
  const includesDashTerm = String.includes(`-${term}`);
  const includesTerm = String.includes(term);

  return (text: string): number | null => {
    const target = numeric ? numericSkeleton(text) : text;

    if (startsWithTerm(target)) {
      return 0;
    }

    if (includesDotTerm(target) || includesDashTerm(target)) {
      return 1;
    }

    return includesTerm(text) ? 2 : null;
  };
};

const optionTermRank = (option: SelectOption, termRank: (text: string) => number | null): number | null => {
  const labelRank = termRank(String.toLowerCase(option.label));

  if (Predicate.isUndefined(option.description)) {
    return labelRank;
  }

  const descriptionRank = termRank(String.toLowerCase(option.description));

  if (Predicate.isNull(labelRank) || Predicate.isNull(descriptionRank)) {
    return Predicate.isNull(labelRank) ? descriptionRank : labelRank;
  }

  return Number.min(labelRank, descriptionRank);
};

export const filterVersionOptions = (options: readonly SelectOption[], rawTerm: string): readonly SelectOption[] => {
  const term = pipe(rawTerm, String.trim, String.toLowerCase);

  if (String.isEmpty(term)) {
    return options;
  }

  const termRank = createTermRank(term);

  const matches = Array.reduce(
    options,
    { prefix: Array.empty<SelectOption>(), segment: Array.empty<SelectOption>(), other: Array.empty<SelectOption>() },
    (groups, option) => {
      const rank = optionTermRank(option, termRank);

      if (Predicate.isNull(rank)) return groups;

      if (Number.Equivalence(rank, 0)) {
        groups.prefix.push(option);
      } else if (Number.Equivalence(rank, 1)) {
        groups.segment.push(option);
      } else if (Number.Equivalence(rank, 2)) {
        groups.other.push(option);
      }

      return groups;
    },
  );

  return Array.flatten([matches.prefix, matches.segment, matches.other]);
};
