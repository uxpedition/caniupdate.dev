import { Array, flow, Number, Option, String } from 'effect';

import { compareSemver, isExactSemver } from '#shared/comparison/package/compareSemver';

const stableMajor = flow(
  Option.liftPredicate(isExactSemver),
  Option.flatMap(String.match(/^(\d+)\.\d+\.\d+(?:\+|$)/)),
  Option.flatMap(Array.get(1)),
);

const distinctStableMajors = (from: string, to: string) =>
  Option.all({ from: stableMajor(from), to: stableMajor(to) }).pipe(
    Option.filter((majors) => !String.Equivalence(majors.from, majors.to)),
  );

export const comparisonHeadingParts = (packageName: string, from: string, to: string) => {
  if (String.Equivalence(from, to)) {
    return { start: `${packageName} ${from}: Same-version comparison`, target: '', end: '' };
  }

  return Option.match(distinctStableMajors(from, to), {
    onNone: () => ({ start: `${packageName} ${from} vs `, target: to, end: ': What changed?' }),
    onSome: (majors) => ({
      start: `${packageName} ${majors.from} vs ${majors.to}: What changed from ${from} to `,
      target: to,
      end: '?',
    }),
  });
};

export const comparisonPageTitle = (packageName: string, from: string, to: string): string => {
  const { start, target, end } = comparisonHeadingParts(packageName, from, to);

  return `${start}${target}${end} · Can I Update?`;
};

export const comparisonDescription = (packageName: string, from: string, to: string): string =>
  String.concat(
    `Compare ${packageName} ${from} and ${to}: `,
    'check Node.js requirements, dependencies, bundle size, and security advisories.',
  );

export const comparisonOverviewHeading = (packageName: string, from: string, to: string): string => {
  if (!isExactSemver(from) || !isExactSemver(to)) return 'At a glance';

  if (String.Equivalence(from, to)) {
    const target = Option.getOrElse(stableMajor(to), () => to);

    return `${packageName} ${target} at a glance`;
  }

  const order = Number.Order(compareSemver(from, to), 0);

  if (order === 0) return 'At a glance';

  const target = Option.match(distinctStableMajors(from, to), {
    onNone: () => to,
    onSome: (majors) => majors.to,
  });

  const action = order === -1 ? 'upgrading' : 'downgrading';

  return `Before ${action} to ${packageName} ${target}`;
};
