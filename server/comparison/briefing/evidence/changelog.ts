import { Array, Iterable, Match, MutableHashMap, MutableHashSet, Option, String } from 'effect';

import type { BriefingInput } from '../../../../shared/comparison/briefing/briefing.defs';
import { compareSemver, isExactSemver } from '../../../../shared/comparison/package/compareSemver';
import { extractChangelogSections } from './_internals/changelogSections';
import type { BriefingEvidenceCandidate } from './packing';

const MAX_MAINTAINER_BYTES = 4 * 1024;

const textEncoder = new TextEncoder();

// TextEncoder owns replacement-byte accounting; slices retain the original UTF-16 code units.
const byteLength = (value: string): number => textEncoder.encode(value).byteLength;

type BoundedText = { text: string; truncated: boolean };

function boundedText(value: string): BoundedText {
  // A potentially fitting whole encode is bounded by UTF-16 length; longer inputs stay lazy.
  if (String.length(value) <= MAX_MAINTAINER_BYTES && byteLength(value) <= MAX_MAINTAINER_BYTES)
    return { text: value, truncated: false };
  let bytes = 0;

  const prefix = Iterable.takeWhile(value, (character) => {
    const size = byteLength(character);

    if (bytes + size > MAX_MAINTAINER_BYTES) return false;
    bytes += size;

    return true;
  });

  const end = Iterable.reduce(prefix, 0, (length, character) => length + String.length(character));

  return { text: String.takeLeft(value, end), truncated: true };
}

function uniqueUrls(value: string): string[] {
  const seen = MutableHashSet.empty<string>();

  const urls = splitUrls(value);

  const length = Array.reduce(urls, 0, (length, url) => {
    if (String.isEmpty(url) || MutableHashSet.has(seen, url)) return length;
    MutableHashSet.add(seen, url);
    // Compact the owned split result rather than allocate a second URL array.
    urls[length] = url;

    return length + 1;
  });

  urls.length = length;

  return urls;
}

const splitUrls = String.split('\u0000');

const isPublishedChangelog = String.startsWith('Published changelog');

type MaintainerRecord = {
  version: string;
  text: string;
  label: string;
  url: string;
  origin: 'release' | 'repository-changelog' | 'published-changelog';
  truncated: boolean;
};

type ChangelogDocument = { label: string; url: string; body: string; inputTruncated: boolean };

type Release = BriefingInput['releaseNotes']['releases'][number];

const originRank: Record<MaintainerRecord['origin'], number> = {
  release: 0,
  'repository-changelog': 1,
  'published-changelog': 2,
};

// Native collation and sort preserve locale-equivalent ties and native NaN comparator ties.
// Effect Order requires normalized results; these comparators deliberately retain the native numeric ABI.
const compareRecordOrigin = Match.fn(
  (left: MaintainerRecord, right: MaintainerRecord) => originRank[left.origin] - originRank[right.origin],
).pipe(
  Match.when(0, (_rank, left, right) => left.url.localeCompare(right.url)),
  Match.orElse((rank) => rank),
);

const compareRecordText = Match.fn((left: MaintainerRecord, right: MaintainerRecord) =>
  left.text.localeCompare(right.text),
).pipe(
  Match.when(0, (_text, left, right) => compareRecordOrigin(left, right)),
  Match.orElse((text) => text),
);

const compareRecords = Match.fn((left: MaintainerRecord, right: MaintainerRecord) =>
  compareSemver(left.version, right.version),
).pipe(
  Match.when(0, (_version, left, right) => compareRecordText(left, right)),
  Match.orElse((version) => version),
);

const compareReleaseUrl = Match.fn((left: Release, right: Release) => left.url.localeCompare(right.url)).pipe(
  Match.when(0, (_url, left, right) => left.body.localeCompare(right.body)),
  Match.orElse((url) => url),
);

const compareReleases = Match.fn((left: Release, right: Release) => compareSemver(left.version, right.version)).pipe(
  Match.when(0, (_version, left, right) => compareReleaseUrl(left, right)),
  Match.orElse((version) => version),
);

function mergeMaintainerRecords(records: MaintainerRecord[]): Iterable<MaintainerRecord> {
  // Sort the owned array in place: Effect Array.sort copies before applying the same native sort.
  records.sort(compareRecords);

  // MutableHashMap keeps primitive string keys in native Map order and retains the owned record references.
  const merged = Array.reduce(records, MutableHashMap.empty<string, MaintainerRecord>(), (byKey, record) => {
    const key = `${record.version}\u0000${record.text}`;
    const existing = MutableHashMap.get(byKey, key);

    if (Option.isNone(existing)) MutableHashMap.set(byKey, key, record);
    else {
      existing.value.label = `${existing.value.label}; ${record.label}`;

      if (existing.value.url !== record.url) existing.value.url = `${existing.value.url}\u0000${record.url}`;
      existing.value.truncated ||= record.truncated;
    }

    return byKey;
  });

  return MutableHashMap.values(merged);
}

function changelogRecords(
  document: ChangelogDocument,
  input: BriefingInput,
  addGap: (gap: string) => void,
): Iterable<MaintainerRecord> {
  if (document.inputTruncated) addGap(`${document.label} was truncated during artifact inspection`);

  if (String.isEmpty(String.trim(document.body))) {
    addGap(`${document.label} is empty`);

    return [];
  }

  const extracted = extractChangelogSections(document.body, input.packageName, input.from.version, input.to.version);

  if (extracted.reason !== null) addGap(`${document.label}: ${extracted.reason}`);

  return Iterable.map(extracted.sections, (section) => {
    const excerpt = boundedText(section.text);

    if (excerpt.truncated) addGap(`${document.label}, version ${section.version} was truncated to 4 KiB`);

    return {
      version: section.version,
      text: excerpt.text,
      label: `${document.label}, version ${section.version}`,
      url: document.url,
      origin: isPublishedChangelog(document.label) ? 'published-changelog' : 'repository-changelog',
      truncated: excerpt.truncated || document.inputTruncated,
    } satisfies MaintainerRecord;
  });
}

function releaseRecords(input: BriefingInput, addGap: (gap: string) => void): MaintainerRecord[] {
  const releases = Array.filter(
    input.releaseNotes.releases,
    (release) =>
      isExactSemver(release.version) &&
      compareSemver(release.version, input.from.version) > 0 &&
      compareSemver(release.version, input.to.version) <= 0,
  );

  // Sort the owned filter result in place: Effect Array.sort would copy it again.
  releases.sort(compareReleases);

  return Array.reduce(releases, [], (records: MaintainerRecord[], release) => {
    if (String.isEmpty(String.trim(release.body))) {
      addGap(`GitHub release ${release.version} has no release body`);

      return records;
    }

    const excerpt = boundedText(release.body);

    if (excerpt.truncated) addGap(`GitHub release ${release.version} was truncated to 4 KiB`);

    records.push({
      version: release.version,
      text: excerpt.text,
      label: `GitHub release ${release.version}${release.tag ? ` (${release.tag})` : ''}`,
      url: release.url,
      origin: 'release',
      truncated: excerpt.truncated,
    });

    return records;
  });
}

const repositoryDocument = Match.type<BriefingInput['releaseNotes']['changelog']>().pipe(
  Match.when(null, (): ChangelogDocument[] => []),
  Match.orElse((repository): ChangelogDocument[] => [
    {
      label: `Repository changelog ${repository.path} @ ${repository.ref}`,
      url: repository.url,
      body: repository.body,
      inputTruncated: false,
    },
  ]),
);

function changelogDocuments(input: BriefingInput): ChangelogDocument[] {
  const repository = repositoryDocument(input.releaseNotes.changelog);

  return Iterable.reduce(
    Iterable.map(input.to.tarball.changelogs, (changelog) => ({
      label: `Published changelog ${changelog.path} (${input.to.version})`,
      url: input.to.tarball.url,
      body: changelog.body,
      inputTruncated: changelog.truncated,
    })),
    repository,
    (documents, document) => {
      documents.push(document);

      return documents;
    },
  );
}

function toMaintainerCandidates(records: Iterable<MaintainerRecord>): BriefingEvidenceCandidate[] {
  const counters = MutableHashMap.empty<string, number>();

  return Array.fromIterable(
    Iterable.map(records, (record) => {
      const base = record.origin === 'release' ? `release.${record.version}` : `changelog.${record.version}`;
      const count = (Option.getOrUndefined(MutableHashMap.get(counters, base)) ?? 0) + 1;
      MutableHashMap.set(counters, base, count);

      const candidate: BriefingEvidenceCandidate = {
        source: {
          id: count === 1 ? base : `${base}.${count}`,
          kind: 'maintainer',
          label: record.label,
          urls: uniqueUrls(record.url),
          text: record.text,
        },
        priority: 4,
      };

      if (record.truncated) candidate.truncated = true;

      return candidate;
    }),
  );
}

export function buildMaintainerCandidates(
  input: BriefingInput,
  addGap: (gap: string) => void,
): BriefingEvidenceCandidate[] {
  // Finish release callbacks, then project every document before any parsing callback.
  const releases = releaseRecords(input, addGap);
  const documents = changelogDocuments(input);

  const records = Iterable.reduce(
    Iterable.flatMap(documents, (document) => changelogRecords(document, input, addGap)),
    releases,
    (records, record) => {
      // Append to the owned release scratch array; it is also the array sorted below.
      records.push(record);

      return records;
    },
  );

  return toMaintainerCandidates(mergeMaintainerRecords(records));
}
