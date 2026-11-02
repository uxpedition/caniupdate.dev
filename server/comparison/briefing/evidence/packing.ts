import {
  Array,
  Iterable,
  Match,
  MutableHashMap,
  MutableHashSet,
  Number,
  Option,
  Predicate,
  Result,
  Schema,
  String,
  identity,
} from 'effect';

import type {
  BriefingEvidence,
  BriefingInput,
  BriefingSource,
  BriefingSourceDraft,
} from '../../../../shared/comparison/briefing/briefing.defs';
import type { ComparisonVersion, PackageComparison } from '../../../../shared/comparison/comparison.defs';
import type { PackageReleaseNotes } from '../../../../shared/comparison/evidence/github.defs';

const MAX_PACKET_BYTES = 48 * 1024;

const MAX_SOURCES = 64;

const MAX_COVERAGE_ITEMS = 128;

const MAX_COVERAGE_REASON_BYTES = 512;

const COVERAGE_LIMITATION =
  "This is direct-package evidence, not the application's dependency tree, a runtime test, or an actual application bundle measurement.";

const textEncoder = new TextEncoder();

// TextEncoder owns UTF-8 replacement of lone surrogates; the prefix policy stays in Effect iteration.
const byteLength = (value: string): number => textEncoder.encode(value).byteLength;

const boundedText = (value: string, maxBytes: number): string => {
  if (byteLength(value) <= maxBytes) return value;

  let bytes = 0;

  const prefix = Iterable.takeWhile(value, (character) => {
    const size = byteLength(character);

    if (bytes + size > maxBytes) return false;
    bytes += size;

    return true;
  });

  const end = Iterable.reduce(prefix, 0, (length, character) => length + character.length);

  return String.takeLeft(value, end);
};

// These private iterables are consumed once, immediately by the bounding/materialization caller.
const unique = (values: Iterable<string>): Iterable<string> => {
  const seen = MutableHashSet.empty<string>();

  return Iterable.filter(values, (value) => {
    if (String.isEmpty(value) || MutableHashSet.has(seen, value)) return false;
    MutableHashSet.add(seen, value);

    return true;
  });
};

const boundedList = (values: Iterable<string>, itemBytes = MAX_COVERAGE_REASON_BYTES, totalBytes = 4096): string[] => {
  let bytes = 0;
  const items = Iterable.map(Iterable.take(values, MAX_COVERAGE_ITEMS), (value) => boundedText(value, itemBytes));

  const prefix = Iterable.takeWhile(items, (item, position) => {
    const size = (position === 0 ? 0 : 1) + byteLength(item);

    if (bytes + size > totalBytes) return false;
    bytes += size;

    return true;
  });

  return Array.fromIterable(prefix);
};

export type BriefingEvidenceCandidate = {
  source: BriefingSourceDraft;
  priority: number;
  truncated?: boolean;
};

type CoverageDetails = {
  scope: { packageName: string; from: string; to: string };
  availability: {
    releaseNotes: {
      status: PackageReleaseNotes['status'];
      reasons: string[];
      releases: number;
      repositoryChangelog: { path: string; ref: string } | null;
    };
    from: {
      advisories: { status: ComparisonVersion['vulnerabilities']['status']; count: number | null };
      bundle: { status: ComparisonVersion['bundleSize']['status']; url: string };
      tarball: { status: ComparisonVersion['tarball']['status']; reasons: string[]; changelogs: number };
    };
    to: {
      advisories: { status: ComparisonVersion['vulnerabilities']['status']; count: number | null };
      bundle: { status: ComparisonVersion['bundleSize']['status']; url: string };
      tarball: { status: ComparisonVersion['tarball']['status']; reasons: string[]; changelogs: number };
    };
  };
  comparison: {
    advisoryStatus: PackageComparison['advisories']['status'];
    advisoryCoverage: PackageComparison['advisories']['coverage'];
    advisoryUncertainGroups: number;
    sizeReasons: string[];
  };
  gaps: string[];
  omitted: { sourceIds: string[]; count: number };
  truncated: { sourceIds: string[]; count: number };
  limitations: readonly [string];
};

const boundedUrl = (value: string): string => boundedText(value, MAX_COVERAGE_REASON_BYTES);

const boundedReasons = (values: Iterable<string>): string[] => boundedList(unique(values));

type CoverageAvailability = CoverageDetails['availability'];

type PackageAvailability = CoverageAvailability['from'];

const repositoryChangelog = Match.type<PackageReleaseNotes['changelog']>().pipe(
  Match.when(null, () => null),
  Match.orElse((changelog) => ({ path: boundedUrl(changelog.path), ref: boundedUrl(changelog.ref) })),
);

function releaseAvailability(input: BriefingInput): CoverageAvailability['releaseNotes'] {
  return {
    status: input.releaseNotes.status,
    reasons: boundedReasons(input.releaseNotes.reasons),
    releases: input.releaseNotes.releases.length,
    repositoryChangelog: repositoryChangelog(input.releaseNotes.changelog),
  };
}

function packageAvailability(version: ComparisonVersion): PackageAvailability {
  return {
    advisories: { status: version.vulnerabilities.status, count: version.vulnerabilities.count },
    bundle: { status: version.bundleSize.status, url: boundedUrl(version.bundleSize.url) },
    tarball: {
      status: version.tarball.status,
      reasons: boundedReasons(version.tarball.reasons),
      changelogs: version.tarball.changelogs.length,
    },
  };
}

function comparisonAvailability(input: BriefingInput): CoverageDetails['comparison'] {
  return {
    advisoryStatus: input.comparison.advisories.status,
    advisoryCoverage: input.comparison.advisories.coverage,
    advisoryUncertainGroups: input.comparison.advisories.uncertain.length,
    sizeReasons: boundedReasons(
      Iterable.flatten([
        input.comparison.sizes.unpacked.reasons,
        input.comparison.sizes.bundle.minified.reasons,
        input.comparison.sizes.bundle.gzip.reasons,
      ]),
    ),
  };
}

function coverageDetails(
  input: BriefingInput,
  gaps: readonly string[],
  omitted: readonly string[],
  truncated: readonly string[],
): CoverageDetails {
  return {
    scope: {
      packageName: boundedUrl(input.packageName),
      from: boundedUrl(input.from.version),
      to: boundedUrl(input.to.version),
    },
    availability: {
      releaseNotes: releaseAvailability(input),
      from: packageAvailability(input.from),
      to: packageAvailability(input.to),
    },
    comparison: comparisonAvailability(input),
    gaps: boundedList(unique(gaps)),
    omitted: { sourceIds: boundedList(unique(omitted), 256), count: omitted.length },
    truncated: { sourceIds: boundedList(unique(truncated), 256), count: truncated.length },
    limitations: [COVERAGE_LIMITATION],
  };
}

function coverageSource(
  input: BriefingInput,
  gaps: readonly string[],
  omitted: readonly string[],
  truncated: readonly string[],
): BriefingSourceDraft {
  // JSON.stringify is the native serialization boundary; field order and undefined omission identify the packet.
  return {
    id: 'coverage',
    kind: 'coverage',
    label: 'Evidence coverage and limitations',
    urls: [],
    text: JSON.stringify(coverageDetails(input, gaps, omitted, truncated)),
  };
}

/**
 * Packet positions are the citation numbers: the model cites `sources[].number`, the response reports the same
 * numbers, and the evidence index renders them verbatim. Admission budgets what this returns, so the bytes and the
 * numbers it sees are the bytes and numbers the packet keeps.
 */
const numberedSources = (
  accepted: readonly BriefingEvidenceCandidate[],
  coverage: BriefingSourceDraft,
): readonly BriefingSource[] =>
  Array.fromIterable(
    Iterable.append(
      Iterable.map(accepted, ({ source }, position) => ({ ...source, number: position + 1 })),
      { ...coverage, number: accepted.length + 1 },
    ),
  );

function packetByteLength(input: BriefingInput, gaps: readonly string[], sources: readonly BriefingSource[]): number {
  const skeleton = JSON.stringify({
    packageName: input.packageName,
    from: input.from.version,
    to: input.to.version,
    sources,
    gaps,
  });

  return byteLength(skeleton);
}

const isNonBlankIdentity = Schema.is(Schema.String.check(Schema.isPattern(/\S/)));

const unwrapAdmission = Result.getOrThrowWith(identity<Error>);

const candidatePriority = (left: BriefingEvidenceCandidate, right: BriefingEvidenceCandidate): -1 | 0 | 1 => {
  const difference = Number.subtract(left.priority, right.priority);

  // Native subtraction-sort treats NaN (including equal infinities) as a stable tie, not the lowest number.
  if (Number.Equivalence(difference, NaN)) return 0;

  return Number.isLessThan(difference, 0) ? -1 : Number.isGreaterThan(difference, 0) ? 1 : 0;
};

function assertIdentityFits(input: BriefingInput): Result.Result<void, Error> {
  if (
    !isNonBlankIdentity(input.packageName) ||
    !isNonBlankIdentity(input.from.version) ||
    !isNonBlankIdentity(input.to.version)
  ) {
    return Result.fail(new Error('Briefing identity is malformed'));
  }

  const minimalCoverage = coverageSource(input, [], [], []);
  const serialized = numberedSources([], minimalCoverage);

  return Number.isGreaterThan(packetByteLength(input, [], serialized), MAX_PACKET_BYTES)
    ? Result.fail(new Error('Briefing identity exceeds evidence packet bounds'))
    : Result.succeed(undefined);
}

const packetGaps = (baseGaps: readonly string[], omitted: Iterable<string>, truncated: readonly string[]): string[] =>
  boundedList(
    unique(
      Iterable.flatten([
        baseGaps,
        Iterable.map(
          omitted,
          (id) => `Evidence source ${id} was omitted to keep the briefing packet within its bounds`,
        ),
        Iterable.map(truncated, (id) => `Evidence source ${id} contains a partial prose excerpt`),
      ]),
    ),
  );

function packetFits(
  input: BriefingInput,
  accepted: readonly BriefingEvidenceCandidate[],
  coverage: BriefingSourceDraft,
  gaps: readonly string[],
): boolean {
  const sources = numberedSources(accepted, coverage);

  return (
    Number.isLessThanOrEqualTo(sources.length, MAX_SOURCES) &&
    Number.isLessThanOrEqualTo(packetByteLength(input, gaps, sources), MAX_PACKET_BYTES)
  );
}

function packetResult(
  input: BriefingInput,
  candidates: readonly BriefingEvidenceCandidate[],
  accepted: readonly BriefingEvidenceCandidate[],
  baseGaps: readonly string[],
  omitted: MutableHashMap.MutableHashMap<string, true>,
): Option.Option<BriefingEvidence> {
  const truncated = Array.fromIterable(
    unique(
      Iterable.map(
        Iterable.filter(candidates, (candidate) => Predicate.isTruthy(candidate.truncated)),
        (candidate) => candidate.source.id,
      ),
    ),
  );

  const gaps = packetGaps(baseGaps, MutableHashMap.keys(omitted), truncated);
  const coverage = coverageSource(input, gaps, Array.fromIterable(MutableHashMap.keys(omitted)), truncated);

  if (!packetFits(input, accepted, coverage, gaps)) return Option.none();

  return Option.some({
    packageName: input.packageName,
    from: input.from.version,
    to: input.to.version,
    sources: numberedSources(accepted, coverage),
    gaps,
  });
}

export function packBriefingEvidence(
  input: BriefingInput,
  candidates: readonly BriefingEvidenceCandidate[],
  baseGaps: readonly string[],
): BriefingEvidence {
  return unwrapAdmission(
    Result.gen(function* () {
      yield* assertIdentityFits(input);
      const complete = packetResult(input, candidates, candidates, baseGaps, MutableHashMap.empty<string, true>());

      if (Option.isSome(complete)) return complete.value;

      // Primitive string keys keep native Map insertion/delete/re-add order. Iterate keys directly:
      // Effect 4.0.5 MutableHashSet iteration snapshots entries and keys into two extra arrays.
      const omitted = Array.reduce(candidates, MutableHashMap.empty<string, true>(), (ids, { source }) =>
        MutableHashMap.set(ids, source.id, true),
      );

      // The owned array is scratch storage: push/pop avoids copying every accepted prefix.
      const accepted: BriefingEvidenceCandidate[] = [];

      // Budget every omission before admission. Rejecting a source must not evict smaller facts.
      Iterable.reduce(
        Iterable.takeWhile(Array.sort(candidates, candidatePriority), () =>
          Number.isLessThan(Number.sum(accepted.length, 1), MAX_SOURCES),
        ),
        accepted,
        (selected, candidate) => {
          MutableHashMap.remove(omitted, candidate.source.id);
          selected.push(candidate);

          if (Option.isNone(packetResult(input, candidates, selected, baseGaps, omitted))) {
            selected.pop();
            MutableHashMap.set(omitted, candidate.source.id, true);
          }

          return selected;
        },
      );

      return yield* Result.fromOption(
        packetResult(input, candidates, accepted, baseGaps, omitted),
        () => new Error('Briefing evidence exceeds packet bounds'),
      );
    }),
  );
}
