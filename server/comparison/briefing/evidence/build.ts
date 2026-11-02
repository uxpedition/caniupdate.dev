import { Array, Iterable, Match, MutableHashSet, Number, Predicate, String } from 'effect';

import type {
  BriefingEvidence,
  BriefingInput,
  BriefingSourceDraft,
} from '../../../../shared/comparison/briefing/briefing.defs';
import type {
  AdvisoryComparison,
  AdvisoryGroup,
  PackageComparison,
} from '../../../../shared/comparison/comparison.defs';
import type { PackageAdvisory } from '../../../../shared/comparison/evidence/osv.defs';
import { buildMaintainerCandidates } from './changelog';
import { packBriefingEvidence, type BriefingEvidenceCandidate } from './packing';

const MAX_GAP_BYTES = 512;

const textEncoder = new TextEncoder();

// TextEncoder owns UTF-8 replacement of lone surrogates; iteration retains the original code units.
const byteLength = (value: string): number => textEncoder.encode(value).byteLength;

const boundedGap = (value: string): string => {
  // UTF-8 uses at least one byte per UTF-16 code unit, so whole encoding stays bounded.
  if (
    Number.isLessThanOrEqualTo(String.length(value), MAX_GAP_BYTES) &&
    Number.isLessThanOrEqualTo(byteLength(value), MAX_GAP_BYTES)
  ) {
    return value;
  }

  let bytes = 0;

  const prefix = Iterable.takeWhile(value, (character) => {
    const size = byteLength(character);

    if (bytes + size > MAX_GAP_BYTES) return false;
    bytes += size;

    return true;
  });

  const end = Iterable.reduce(prefix, 0, (length, character) => length + character.length);

  return String.takeLeft(value, end);
};

const unique = (values: readonly string[]): string[] => {
  const seen = MutableHashSet.empty<string>();

  return Array.fromIterable(
    Iterable.filter(values, (value) => {
      if (String.isEmpty(value) || MutableHashSet.has(seen, value)) return false;
      MutableHashSet.add(seen, value);

      return true;
    }),
  );
};

const registryManifestUrl = (packageName: string, version: string): string =>
  `https://registry.npmjs.org/${encodeURIComponent(packageName)}/${encodeURIComponent(version)}`;

const versionUrls = (input: BriefingInput): string[] =>
  unique([
    registryManifestUrl(input.packageName, input.from.version),
    registryManifestUrl(input.packageName, input.to.version),
  ]);

/** Advisory details are summarized down to the reviewed fields before entering an evidence packet. */
export type AdvisorySummary =
  | PackageAdvisory
  | {
      readonly id: string;
      readonly url: string;
      readonly detailsStatus: 'available';
      readonly summary: Extract<PackageAdvisory, { detailsStatus: 'available' }>['summary'];
      readonly severity: Extract<PackageAdvisory, { detailsStatus: 'available' }>['severity'];
    };

type AdvisorySummaryGroup = Pick<AdvisoryGroup, 'ids' | 'aliases'> & {
  readonly from: readonly AdvisorySummary[];
  readonly to: readonly AdvisorySummary[];
};

/** The advisory evidence comparison reduces own side groups to summarized, bounded content. */
export type AdvisoryComparisonEvidence = Pick<AdvisoryComparison, 'status' | 'coverage' | 'reasons'> & {
  readonly detailScope: string;
  readonly fromOnly: readonly AdvisorySummaryGroup[];
  readonly both: readonly AdvisorySummaryGroup[];
  readonly toOnly: readonly AdvisorySummaryGroup[];
  readonly uncertain: readonly AdvisorySummaryGroup[];
};

function advisoryUrls(comparison: PackageComparison): string[] {
  const { fromOnly, both, toOnly, uncertain } = comparison.advisories;
  const seen = MutableHashSet.empty<string>();

  const groups = Iterable.flatten<AdvisoryGroup>([fromOnly, both, toOnly, uncertain]);
  const records = Iterable.flatMap(groups, ({ from, to }) => Iterable.appendAll(from, to));
  const urls = Iterable.map(records, ({ url }) => url);

  return Array.fromIterable(
    Iterable.filter(urls, (url) => {
      if (String.isEmpty(url) || MutableHashSet.has(seen, url)) return false;
      MutableHashSet.add(seen, url);

      return true;
    }),
  );
}

const advisorySummary = Match.type<PackageAdvisory>().pipe(
  Match.when({ detailsStatus: 'available' }, ({ id, url, detailsStatus, summary, severity }) => ({
    id,
    url,
    detailsStatus,
    summary,
    severity,
  })),
  Match.orElse((advisory) => advisory),
);

const summarizeGroups = (groups: readonly AdvisoryGroup[]): AdvisorySummaryGroup[] =>
  Array.map(groups, ({ ids, aliases, from, to }) => ({
    ids,
    aliases,
    from: Array.map(from, advisorySummary),
    to: Array.map(to, advisorySummary),
  }));

/** One evidence-field payload: a comparison member value, or the advisory summary derived from it. */
type EvidenceComparisonValue = PackageComparison[keyof PackageComparison] | AdvisoryComparisonEvidence;

function advisoryEvidence(comparison: PackageComparison): AdvisoryComparisonEvidence {
  const { status, coverage, reasons, fromOnly, both, toOnly, uncertain } = comparison.advisories;

  return {
    status,
    coverage,
    reasons,
    detailScope:
      'Match groups, identifiers, summaries and severity only; affected-version ranges and reference lists are not included.',
    fromOnly: summarizeGroups(fromOnly),
    both: summarizeGroups(both),
    toOnly: summarizeGroups(toOnly),
    uncertain: summarizeGroups(uncertain),
  };
}

function structuredSource(
  id: string,
  label: string,
  value: EvidenceComparisonValue,
  urls: readonly string[],
  priority: number,
): BriefingEvidenceCandidate {
  const source: BriefingSourceDraft = { id, kind: 'fact', label, urls: unique(urls), text: JSON.stringify(value) };

  return { source, priority };
}

/**
 * One candidate in the declaration-comparison family: every member shares the Node-versions URL set, the same
 * `Computed … declaration comparison` label pattern, and the same priority, so the id and label derive from one key.
 */
const declarationCandidate = (
  id: string,
  label: string,
  versions: readonly string[],
  value: EvidenceComparisonValue,
): BriefingEvidenceCandidate =>
  structuredSource(`comparison.${id}`, `Computed ${label} declaration comparison`, value, versions, 1);

function compatibilityCandidates(input: BriefingInput, versions: readonly string[]): BriefingEvidenceCandidate[] {
  const comparison = input.comparison;

  return [
    structuredSource(
      'comparison.advisories',
      'Computed advisory comparison',
      advisoryEvidence(comparison),
      advisoryUrls(comparison),
      0,
    ),
    declarationCandidate('node', 'Node engine', versions, comparison.node),
    declarationCandidate('moduleFormat', 'module-format', versions, comparison.moduleFormat),
    declarationCandidate('exports', 'export-map', versions, comparison.exports),
    declarationCandidate('types', 'type-entry', versions, comparison.types),
    declarationCandidate('peers', 'peer-dependency', versions, comparison.peers),
    declarationCandidate('installScripts', 'lifecycle-script', versions, comparison.installScripts),
    structuredSource(
      'comparison.licenses',
      'Computed license declaration comparison',
      comparison.licenses,
      versions,
      2,
    ),
  ];
}

function measurementCandidates(input: BriefingInput, versions: readonly string[]): BriefingEvidenceCandidate[] {
  return [
    structuredSource(
      'comparison.sizes',
      'Computed package-size comparison and measurement methodology',
      input.comparison.sizes,
      [...versions, input.from.bundleSize.url, input.to.bundleSize.url, input.from.tarball.url, input.to.tarball.url],
      3,
    ),
    structuredSource(
      'comparison.dependencies',
      'Computed dependency declaration comparison',
      input.comparison.dependencies,
      versions,
      5,
    ),
  ];
}

function structuredCandidates(input: BriefingInput): BriefingEvidenceCandidate[] {
  const versions = versionUrls(input);

  return [...compatibilityCandidates(input, versions), ...measurementCandidates(input, versions)];
}

const addGap = (gaps: string[], value: string): void => {
  const bounded = boundedGap(value);

  // The maintainer-candidate callback shares this owned array; dedupe must follow bounding.
  if (!String.isEmpty(bounded) && !Array.contains(gaps, bounded)) gaps.push(bounded);
};

const availableGaps = Iterable.empty<string>();

const missingReleaseBodyGaps = Iterable.of('release notes: no matched release body or pinned changelog was collected');

const unavailableStatus = Match.type<string>().pipe(
  Match.when('available', () => availableGaps),
  Match.orElse((status) => Iterable.of(status)),
);

const missingReleaseBody = Match.type<BriefingInput['releaseNotes']>().pipe(
  Match.when({ releases: Array.isReadonlyArrayEmpty, changelog: Predicate.isNull }, () => missingReleaseBodyGaps),
  Match.orElse(() => availableGaps),
);

function versionGaps(side: 'from' | 'to', input: BriefingInput): Iterable<string> {
  const version = input[side];

  return Iterable.flatten([
    Iterable.map(
      unavailableStatus(version.vulnerabilities.status),
      (status) => `${side} advisory coverage is ${status}`,
    ),
    Iterable.map(version.tarball.reasons, (reason) => `${side} tarball: ${reason}`),
    Iterable.map(unavailableStatus(version.tarball.status), (status) => `${side} tarball coverage is ${status}`),
    Iterable.map(unavailableStatus(version.bundleSize.status), (status) => `${side} bundle measurement is ${status}`),
  ]);
}

function baseGaps(input: BriefingInput): string[] {
  const sizeReasons = Iterable.flatten([
    input.comparison.sizes.unpacked.reasons,
    input.comparison.sizes.bundle.minified.reasons,
    input.comparison.sizes.bundle.gzip.reasons,
  ]);

  const reasons = Iterable.flatten([
    Iterable.map(input.releaseNotes.reasons, (reason) => `release notes: ${reason}`),
    Iterable.map(unavailableStatus(input.releaseNotes.status), (status) => `release notes coverage is ${status}`),
    missingReleaseBody(input.releaseNotes),
    versionGaps('from', input),
    versionGaps('to', input),
    Iterable.map(input.comparison.advisories.reasons, (reason) => `advisories: ${reason}`),
    Iterable.map(sizeReasons, (reason) => `sizes: ${reason}`),
  ]);

  return Iterable.reduce(reasons, [], (gaps: string[], reason) => {
    addGap(gaps, reason);

    return gaps;
  });
}

export function buildBriefingEvidence(input: BriefingInput): BriefingEvidence {
  const gaps = baseGaps(input);
  const candidates = [...structuredCandidates(input), ...buildMaintainerCandidates(input, (gap) => addGap(gaps, gap))];

  return packBriefingEvidence(input, candidates, gaps);
}
