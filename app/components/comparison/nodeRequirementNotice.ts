import { Array as Arr, flow, Match, Number as Num, Option, Schema, String as Str } from 'effect';

import type { DeclarationComparison } from '#shared/comparison/comparison.defs';

const packageLabel = Match.type<string>().pipe(
  Match.when('next', () => 'Next.js'),
  Match.when('typescript', () => 'TypeScript'),
  Match.orElse((name) => name),
);

const stableVersionParts = Str.split('.');

const isSafeComponent = Schema.is(Schema.Int);

const versionText = Option.filter((version: string) =>
  Arr.every(stableVersionParts(version), (part) => isSafeComponent(Num.Number(part))),
);

// Translate only inclusive lower bounds and caret ranges within a positive major. Do not guess at other npm ranges.
const lowerBound = flow(
  Str.match(/^>=\s*((?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){0,2})$/),
  Option.flatMap(Arr.get(1)),
  versionText,
  Option.map((version) => `${version} or later`),
);

const withinMajor = flow(
  Str.match(/^\^\s*(([1-9]\d*)(?:\.(?:0|[1-9]\d*)){0,2})$/),
  Option.flatMap((match) => Option.all({ version: versionText(Arr.get(match, 1)), major: Arr.get(match, 2) })),
  Option.map(({ version, major }) =>
    Arr.every(Arr.drop(stableVersionParts(version), 1), (part) => Str.Equivalence(part, '0'))
      ? `${major}.x`
      : `${major} (from ${version})`,
  ),
);

const rangeAlternatives = Str.split('||');

const disjunction = new Intl.ListFormat('en', { type: 'disjunction' });

const describeRange = flow(
  rangeAlternatives,
  Arr.map(flow(Str.trim, (part) => Option.orElse(lowerBound(part), () => withinMajor(part)))),
  Option.all,
  Option.map((alternatives) => `Node.js ${disjunction.format(alternatives)}`),
);

const declaredRange = (range: string, render: (label: string) => string, fallback: string) =>
  Option.match(describeRange(range), { onSome: render, onNone: () => fallback });

export const nodeRequirementNotice = (
  packageName: string,
  fromVersion: string,
  toVersion: string,
  node: DeclarationComparison['node'],
): { heading: string; detail: string } | undefined => {
  if (!node.changed) return undefined;

  const name = packageLabel(packageName);
  const from = `${name} ${fromVersion}`;
  const to = `${name} ${toVersion}`;

  return {
    heading: Option.match(Option.fromNullOr(node.to), {
      onNone: () => `${to} does not declare a Node.js requirement`,
      onSome: (range) =>
        declaredRange(range, (label) => `${to} requires ${label}`, `${to} declares a Node.js requirement`),
    }),
    detail: Option.match(Option.fromNullOr(node.from), {
      onNone: () => `${from} did not declare a Node.js requirement.`,
      onSome: (range) =>
        declaredRange(range, (label) => `${from} declared support for ${label}.`, `${from} declared a Node.js range.`),
    }),
  };
};
