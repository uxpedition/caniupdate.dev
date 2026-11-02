import { Array, flow, Match, Number as Num, Option, Predicate, Schema, String as Str } from 'effect';

type PrereleaseIdentifier = number | string;

type ParsedSemver = {
  major: number;
  minor: number;
  patch: number;
  prerelease: readonly PrereleaseIdentifier[];
};

const SEMVER_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const NUMERIC_IDENTIFIER_PATTERN = /^\d+$/;

const splitPrerelease = Str.split('.');

const isNumericText = Schema.is(Schema.String.check(Schema.isPattern(NUMERIC_IDENTIFIER_PATTERN)));

const parsePrereleaseIdentifier = (identifier: string): PrereleaseIdentifier =>
  isNumericText(identifier) ? Num.Number(identifier) : identifier;

const numericLocaleOptions: Intl.CollatorOptions = { numeric: true };

const isAtLeastZero = Num.isGreaterThanOrEqualTo(0);

/** Full version inputs can be queried directly; tags and v-prefixed inputs need registry resolution. */
export const isExactSemver = Predicate.and(
  Predicate.not(Str.startsWith('v')),
  Schema.is(Schema.String.check(Schema.isPattern(SEMVER_PATTERN))),
);

const parseMatchedSemver = (match: RegExpMatchArray): ParsedSemver | null => {
  const [, major, minor, patch, prerelease] = match;

  if (Predicate.isUndefined(major) || Predicate.isUndefined(minor) || Predicate.isUndefined(patch)) return null;

  return {
    major: Num.Number(major),
    minor: Num.Number(minor),
    patch: Num.Number(patch),
    prerelease: Predicate.isUndefined(prerelease)
      ? []
      : Array.map(splitPrerelease(prerelease), parsePrereleaseIdentifier),
  };
};

const parseSemver = flow(
  Str.trim,
  Str.match(SEMVER_PATTERN),
  Option.match({ onNone: () => null, onSome: parseMatchedSemver }),
);

const isNumericIdentifier = Schema.is(Schema.Number);

const comparePrereleaseIdentifiers = Match.fn((left: PrereleaseIdentifier, _right: PrereleaseIdentifier) => left).pipe(
  Match.when(isNumericIdentifier, (numericLeft, _left, right) =>
    isNumericIdentifier(right) ? Num.subtract(numericLeft, right) : -1,
  ),
  Match.orElse((textLeft, _left, right) => {
    if (isNumericIdentifier(right)) return 1;

    return Str.Order(textLeft, right);
  }),
);

const comparePrerelease = (left: readonly PrereleaseIdentifier[], right: readonly PrereleaseIdentifier[]): number => {
  if (Num.Equivalence(left.length, 0) || Num.Equivalence(right.length, 0)) {
    return Num.Equivalence(left.length, right.length) ? 0 : Num.Equivalence(left.length, 0) ? 1 : -1;
  }

  return Array.findFirst(left, (leftIdentifier, index) => {
    const rightIdentifier = right[index];

    const comparison =
      Predicate.isUndefined(leftIdentifier) || Predicate.isUndefined(rightIdentifier)
        ? Num.subtract(left.length, right.length)
        : comparePrereleaseIdentifiers(leftIdentifier, rightIdentifier);

    return Num.Equivalence(comparison, 0) ? Option.none() : Option.some(comparison);
  }).pipe(Option.getOrElse(() => Num.subtract(left.length, right.length)));
};

const compareParsedSemver = Match.fn((left: ParsedSemver, right: ParsedSemver) =>
  !Num.Equivalence(left.major, right.major)
    ? 'major'
    : !Num.Equivalence(left.minor, right.minor)
      ? 'minor'
      : !Num.Equivalence(left.patch, right.patch)
        ? 'patch'
        : 'prerelease',
).pipe(
  Match.when('major', (_field, left, right) => Num.subtract(left.major, right.major)),
  Match.when('minor', (_field, left, right) => Num.subtract(left.minor, right.minor)),
  Match.when('patch', (_field, left, right) => Num.subtract(left.patch, right.patch)),
  Match.orElse((_field, left, right) => comparePrerelease(left.prerelease, right.prerelease)),
);

export const compareSemver = (left: string, right: string): number => {
  const leftVersion = parseSemver(left);
  const rightVersion = parseSemver(right);

  if (Predicate.isNull(leftVersion) || Predicate.isNull(rightVersion)) {
    // Native ICU numeric collation is not Effect's UTF-16 string order.
    return left.localeCompare(right, undefined, numericLocaleOptions);
  }

  return compareParsedSemver(leftVersion, rightVersion);
};

export const sortSemverDescendingInPlace = (versions: string[]): void => {
  const parsedVersions = Array.map(versions, (version) => ({ version, parsed: parseSemver(version) }));

  // The records are privately owned; Effect Array.sort would copy them before sorting.
  parsedVersions.sort((left, right) => {
    if (Predicate.isNull(left.parsed) || Predicate.isNull(right.parsed)) {
      return right.version.localeCompare(left.version, undefined, numericLocaleOptions);
    }

    return compareParsedSemver(right.parsed, left.parsed);
  });

  Array.forEach(parsedVersions, (entry, index) => {
    versions[index] = entry.version;
  });
};

export const createSemverAtLeastPredicate = (minimum: string): ((candidate: string) => boolean) => {
  const parsedMinimum = parseSemver(minimum);

  return (candidate: string): boolean => {
    const parsedCandidate = parseSemver(candidate);

    if (Predicate.isNull(parsedCandidate) || Predicate.isNull(parsedMinimum)) {
      return isAtLeastZero(compareSemver(candidate, minimum));
    }

    return isAtLeastZero(compareParsedSemver(parsedCandidate, parsedMinimum));
  };
};
