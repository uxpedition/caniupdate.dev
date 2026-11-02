import { Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import type { BriefingInput } from '../../../../shared/comparison/briefing/briefing.defs';
import { BriefingEvidenceSchema } from '../../../../shared/comparison/briefing/briefing.defs';
import type { ComparisonVersion } from '../../../../shared/comparison/comparison.defs';
import type { PackageReleaseNotes } from '../../../../shared/comparison/evidence/github.defs';
import type { PackageAdvisory } from '../../../../shared/comparison/evidence/osv.defs';
import { toPackageVersion } from '../../../../shared/comparison/package/package.defs';
import { compareDeclarations } from '../../declarations/compare';
import { compareMeasurements } from '../../measurements/compare';
import { buildBriefingEvidence } from './build';
import { packBriefingEvidence } from './packing';

// Keep every advisory field when decoding test output so privacy assertions can detect leaked fields.
const summaryGroupsSchema = Schema.Array(
  Schema.Struct({
    from: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
    to: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
  }),
);

const decodeAdvisorySource = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      fromOnly: summaryGroupsSchema,
      both: summaryGroupsSchema,
      toOnly: summaryGroupsSchema,
      uncertain: summaryGroupsSchema,
    }),
  ),
);

const decodePacket = Schema.decodeUnknownSync(BriefingEvidenceSchema);

const sourceCountsSchema = Schema.Struct({ sourceIds: Schema.Array(Schema.String), count: Schema.Int });

const decodeCoverage = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      availability: Schema.Struct({
        releaseNotes: Schema.Struct({
          status: Schema.String,
          reasons: Schema.Array(Schema.String),
          releases: Schema.Int,
          repositoryChangelog: Schema.Json,
        }),
      }),
      omitted: sourceCountsSchema,
      truncated: sourceCountsSchema,
    }),
  ),
);

// Keep the fixture close to the comparison boundary: briefing packaging must consume computed facts rather than
// inspect manifests or derive a second comparison.
function version(version: string, overrides: Partial<ComparisonVersion> = {}): ComparisonVersion {
  return {
    ...toPackageVersion({
      name: 'widget',
      version,
      dist: {
        tarball: `https://registry.npmjs.org/widget/-/widget-${version}.tgz`,
        shasum: 'abc',
      },
    }),
    vulnerabilities: { status: 'available', count: 0, advisories: [] },
    bundleSize: {
      provider: 'bundlephobia',
      url: `https://bundlephobia.com/api/size?package=widget%40${version}`,
      status: 'unavailable',
      size: null,
      gzip: null,
    },
    tarball: {
      status: 'unavailable',
      url: `https://registry.npmjs.org/widget/-/widget-${version}.tgz`,
      reasons: [],
      files: [],
      changelogs: [],
      installInspection: {
        analysis: { status: 'unavailable', reasons: [], uninspectedPackages: [], scripts: [], findings: [] },
        files: [],
      },
    },
    ...overrides,
  };
}

function notes(overrides: Partial<PackageReleaseNotes> = {}): PackageReleaseNotes {
  return {
    status: 'available',
    reasons: [],
    releases: [],
    changelog: null,
    ...overrides,
  };
}

function input(
  from: ComparisonVersion,
  to: ComparisonVersion,
  releaseNotes: PackageReleaseNotes = notes(),
): BriefingInput {
  return {
    packageName: 'widget',
    from,
    to,
    comparison: { ...compareDeclarations(from, to), ...compareMeasurements(from, to) },
    releaseNotes,
  };
}

describe('buildBriefingEvidence', () => {
  it('keeps fence and Setext cursor boundaries while giving ATX headings precedence', () => {
    const section = '[Version: widget@v2.0.0] - 2026-10-29\n---\nkept cursor\n### Details\nkept detail';
    const earlier = '## 1.5.0 ###\n---\nATX wins';

    const body = [
      '# Changes',
      '```md',
      '## 2.0.0',
      'hidden',
      '~~~',
      '``` trailing',
      section,
      '## Unreleased',
      'not selected',
      earlier,
      '## 1.0.0',
      'excluded',
      '## 3.0.0',
      'later',
    ].join('\r\n');

    const result = buildBriefingEvidence(
      input(
        version('1.0.0'),
        version('2.0.0'),
        notes({
          changelog: { body, path: 'HISTORY.md', ref: 'cursor', url: 'https://example.test/history' },
        }),
      ),
    );

    expect(result.sources.filter((source) => source.kind === 'maintainer')).toEqual([
      {
        id: 'changelog.1.5.0',
        kind: 'maintainer',
        label: 'Repository changelog HISTORY.md @ cursor, version 1.5.0',
        urls: ['https://example.test/history'],
        text: earlier,
        number: 11,
      },
      {
        id: 'changelog.2.0.0',
        kind: 'maintainer',
        label: 'Repository changelog HISTORY.md @ cursor, version 2.0.0',
        urls: ['https://example.test/history'],
        text: section,
        number: 12,
      },
    ]);
  });

  it('keeps locale-equivalent ties stable but merges only exact version and text keys', () => {
    const url = 'https://example.test/é';
    const equivalentUrl = 'https://example.test/e\u0301';

    const releaseNotes = notes({
      releases: [
        { version: '1.5.0', body: 'é', url, tag: 'a', name: 'a' },
        { version: '1.5.0', body: 'e\u0301', url, tag: 'b', name: 'b' },
        { version: '1.5.0', body: 'é', url, tag: 'c', name: 'c' },
        { version: '1.5.0', body: 'é', url: equivalentUrl, tag: 'd', name: 'd' },
      ],
    });

    const result = buildBriefingEvidence(input(version('1.0.0'), version('2.0.0'), releaseNotes));

    expect(result.sources.filter((source) => source.kind === 'maintainer')).toEqual([
      {
        id: 'release.1.5.0',
        kind: 'maintainer',
        label: 'GitHub release 1.5.0 (a); GitHub release 1.5.0 (c); GitHub release 1.5.0 (d)',
        urls: [url, equivalentUrl],
        text: 'é',
        number: 11,
      },
      {
        id: 'release.1.5.0.2',
        kind: 'maintainer',
        label: 'GitHub release 1.5.0 (b)',
        urls: [url],
        text: 'e\u0301',
        number: 12,
      },
    ]);
  });

  it('stops a 4 KiB excerpt at the first overflowing code point and keeps original lone surrogates', () => {
    const releaseNotes = notes({
      releases: [
        { version: '1.1.0', body: `${'a'.repeat(4092)}🚀`, url: 'https://example.test/pair-fit', tag: '', name: '' },
        {
          version: '1.2.0',
          body: `${'b'.repeat(4093)}🚀z`,
          url: 'https://example.test/pair-overflow',
          tag: '',
          name: '',
        },
        { version: '1.3.0', body: `${'c'.repeat(4093)}\ud800z`, url: 'https://example.test/lone', tag: '', name: '' },
      ],
    });

    const result = buildBriefingEvidence(input(version('1.0.0'), version('2.0.0'), releaseNotes));

    expect(result.sources.filter((source) => source.kind === 'maintainer')).toEqual([
      {
        id: 'release.1.1.0',
        kind: 'maintainer',
        label: 'GitHub release 1.1.0',
        urls: ['https://example.test/pair-fit'],
        text: `${'a'.repeat(4092)}🚀`,
        number: 11,
      },
      {
        id: 'release.1.2.0',
        kind: 'maintainer',
        label: 'GitHub release 1.2.0',
        urls: ['https://example.test/pair-overflow'],
        text: 'b'.repeat(4093),
        number: 12,
      },
      {
        id: 'release.1.3.0',
        kind: 'maintainer',
        label: 'GitHub release 1.3.0',
        urls: ['https://example.test/lone'],
        text: `${'c'.repeat(4093)}\ud800`,
        number: 13,
      },
    ]);
    expect(result.gaps).toContain('GitHub release 1.2.0 was truncated to 4 KiB');
    expect(result.gaps).toContain('GitHub release 1.3.0 was truncated to 4 KiB');
  });

  it('keeps only version-matched changelog sections and does not mutate the body', () => {
    const body = [
      '# Changelog',
      '',
      '## Unreleased',
      'Do not attach this unreleased work.',
      '',
      '## 3.0.0',
      'Later release, outside the target.',
      '',
      '2.0.0',
      '-----',
      'Target action: update the adapter.',
      '',
      '## 1.0.0',
      'The selected from version is excluded.',
    ].join('\n');

    const releaseNotes = notes({
      changelog: {
        body,
        path: 'docs/CHANGELOG.md',
        ref: 'target-commit',
        url: 'https://github.com/acme/widget/blob/target-commit/docs/CHANGELOG.md',
      },
    });

    const result = buildBriefingEvidence(input(version('1.0.0'), version('2.0.0'), releaseNotes));
    const changelog = result.sources.find((source) => source.kind === 'maintainer');

    expect(changelog?.label).toContain('docs/CHANGELOG.md @ target-commit');
    expect(changelog?.urls).toEqual(['https://github.com/acme/widget/blob/target-commit/docs/CHANGELOG.md']);
    expect(changelog?.text).toContain('Target action: update the adapter.');
    expect(changelog?.text).not.toContain('Do not attach this unreleased work.');
    expect(changelog?.text).not.toContain('Later release, outside the target.');
    expect(changelog?.text).not.toContain('The selected from version is excluded.');
    expect(releaseNotes.changelog?.body).toBe(body);
  });

  it('defensively filters release bodies to the semver interval', () => {
    const releaseNotes = notes({
      releases: [
        {
          version: '1.0.0',
          tag: 'v1.0.0',
          name: 'from',
          body: 'From release, excluded.',
          url: 'https://github.com/acme/widget/releases/tag/v1.0.0',
        },
        {
          version: '2.0.0',
          tag: 'v2.0.0',
          name: 'target',
          body: 'Target release action.',
          url: 'https://github.com/acme/widget/releases/tag/v2.0.0',
        },
        {
          version: '3.0.0',
          tag: 'v3.0.0',
          name: 'later',
          body: 'Later release, excluded.',
          url: 'https://github.com/acme/widget/releases/tag/v3.0.0',
        },
        {
          version: 'not-a-version',
          tag: 'unreleased',
          name: 'unreleased',
          body: 'Unreleased text, excluded.',
          url: 'https://github.com/acme/widget/releases/tag/unreleased',
        },
      ],
    });

    const result = buildBriefingEvidence(input(version('1.0.0'), version('2.0.0'), releaseNotes));
    const release = result.sources.find((source) => source.id === 'release.2.0.0');

    expect(release?.text).toBe('Target release action.');
    expect(release?.urls).toEqual(['https://github.com/acme/widget/releases/tag/v2.0.0']);
    expect(result.sources.some((source) => source.text.includes('From release, excluded.'))).toBe(false);
    expect(result.sources.some((source) => source.text.includes('Later release, excluded.'))).toBe(false);
    expect(result.sources.some((source) => source.text.includes('Unreleased text, excluded.'))).toBe(false);
  });

  it('rejects ambiguous version headings instead of guessing a release section', () => {
    const releaseNotes = notes({
      changelog: {
        body: ['# Changes', '', '## 2.0.0 / 3.0.0', 'Ambiguous range heading.', '', '## 1.0.0', 'From only.'].join(
          '\n',
        ),
        path: 'CHANGELOG.md',
        ref: 'target',
        url: 'https://github.com/acme/widget/blob/target/CHANGELOG.md',
      },
    });

    const result = buildBriefingEvidence(input(version('1.0.0'), version('2.0.0'), releaseNotes));

    expect(result.sources.filter((source) => source.kind === 'maintainer')).toHaveLength(0);
    expect(result.gaps.some((gap) => gap.includes('no version-matched sections'))).toBe(true);
  });

  it('keeps the packet UTF-8 bounded and records omitted and partial evidence', () => {
    const from = version('1.0.0');
    const to = version('2.0.0');
    const base = { ...compareDeclarations(from, to), ...compareMeasurements(from, to) };

    const hugeComparison = {
      ...base,
      dependencies: Array.from({ length: 30_000 }, (_, index) => ({
        name: `dependency-${index}`,
        kind: 'changed' as const,
        from: { category: 'runtime' as const, range: '^1.0.0' },
        to: { category: 'runtime' as const, range: `^${index}.0.0` },
      })),
    };

    const longRelease = 'Release details 🚀 '.repeat(2_000);

    const releaseNotes = notes({
      releases: [
        {
          version: '2.0.0',
          tag: 'v2.0.0',
          name: '2.0.0',
          body: longRelease,
          url: 'https://github.com/acme/widget/releases/tag/v2.0.0',
        },
      ],
    });

    const evidenceInput: BriefingInput = { packageName: 'widget', from, to, comparison: hugeComparison, releaseNotes };
    const before = JSON.stringify(evidenceInput);
    const result = buildBriefingEvidence(evidenceInput);
    const bytes = new TextEncoder().encode(JSON.stringify(result)).byteLength;
    const coverage = result.sources.find((source) => source.id === 'coverage');
    const release = result.sources.find((source) => source.id.startsWith('release.'));

    expect(bytes).toBeLessThanOrEqual(48 * 1024);
    expect(result.sources.length).toBeLessThanOrEqual(64);
    expect(coverage?.text).toMatch(/"omitted":\{"sourceIds":\[[^\]]*comparison\.dependencies/);
    expect(coverage?.text).toMatch(/"truncated":\{"sourceIds":\[[^\]]*release\.2\.0\.0/);
    expect(new TextEncoder().encode(release?.text ?? '').byteLength).toBeLessThanOrEqual(4096);
    expect(result.gaps.some((gap) => gap.includes('omitted'))).toBe(true);
    expect(JSON.stringify(evidenceInput)).toBe(before);
  });

  it('retains advisory matches and summaries when provider detail records exceed the packet budget', () => {
    const advisory: PackageAdvisory = {
      id: 'GHSA-example',
      url: 'https://osv.dev/vulnerability/GHSA-example',
      detailsStatus: 'available',
      modified: '2026-01-01T00:00:00Z',
      published: '2025-12-01T00:00:00Z',
      aliases: ['CVE-2025-0001'],
      summary: 'Development server can expose files outside its root.',
      severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:U/C:H/I:N/A:N' }],
      references: Array.from({ length: 1_000 }, (_, index) => ({
        type: 'WEB',
        url: `https://example.com/security/references/${index}`,
      })),
      affected: [{ package: { ecosystem: 'npm', name: 'widget' }, versions: ['1.0.0', '2.0.0'] }],
    };

    const vulnerabilities = { status: 'available' as const, count: 1, advisories: [advisory] };

    const result = buildBriefingEvidence(
      input(version('1.0.0', { vulnerabilities }), version('2.0.0', { vulnerabilities })),
    );

    const source = result.sources.find(({ id }) => id === 'comparison.advisories');

    expect(JSON.parse(source?.text ?? 'null')).toMatchObject({
      status: 'available',
      fromOnly: [],
      toOnly: [],
      both: [
        {
          ids: ['GHSA-example'],
          from: [{ id: 'GHSA-example', summary: 'Development server can expose files outside its root.' }],
          to: [
            {
              id: 'GHSA-example',
              severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:U/C:H/I:N/A:N' }],
            },
          ],
        },
      ],
    });

    const summary = {
      id: advisory.id,
      url: advisory.url,
      detailsStatus: 'available',
      summary: advisory.summary,
      severity: advisory.severity,
    };

    const projected = decodeAdvisorySource(source?.text ?? 'null');

    expect(projected.both).toEqual([{ from: [summary], to: [summary] }]);

    for (const record of projected.both.flatMap(({ from, to }) => [...from, ...to])) {
      for (const field of ['modified', 'published', 'aliases', 'references', 'affected']) {
        expect(record).not.toHaveProperty(field);
      }
    }

    expect(source?.urls).toEqual(['https://osv.dev/vulnerability/GHSA-example']);
    expect(new TextEncoder().encode(JSON.stringify(result)).byteLength).toBeLessThanOrEqual(48 * 1024);
  });

  it('keeps advisory URL first occurrences in group and side order without changing frozen inputs', () => {
    const evidenceInput = input(version('1.0.0'), version('2.0.0'));

    const record = (id: string, url: string): PackageAdvisory =>
      Object.freeze({ id, url, detailsStatus: 'unavailable' });

    const group = (id: string, from: readonly PackageAdvisory[], to: readonly PackageAdvisory[]) => {
      const value = { ids: [id], aliases: [], from: [...from], to: [...to] };
      Object.freeze(value.ids);
      Object.freeze(value.aliases);
      Object.freeze(value.from);
      Object.freeze(value.to);

      return Object.freeze(value);
    };

    const comparison = {
      ...evidenceInput.comparison,
      advisories: {
        ...evidenceInput.comparison.advisories,
        fromOnly: [group('from', [record('f1', 'https://osv.dev/first'), record('f2', '')], [])],
        both: [
          group(
            'both',
            [record('b1', 'https://osv.dev/second')],
            [record('b2', 'https://osv.dev/first'), record('b3', 'https://osv.dev/third')],
          ),
        ],
        toOnly: [group('to', [], [record('t1', 'https://osv.dev/fourth')])],
        uncertain: [
          group('uncertain', [record('u1', 'https://osv.dev/third')], [record('u2', 'https://osv.dev/fifth')]),
        ],
      },
    };

    Object.freeze(comparison.advisories.fromOnly);
    Object.freeze(comparison.advisories.both);
    Object.freeze(comparison.advisories.toOnly);
    Object.freeze(comparison.advisories.uncertain);
    Object.freeze(comparison.advisories);
    const before = JSON.stringify(comparison);
    const result = buildBriefingEvidence({ ...evidenceInput, comparison });
    const source = result.sources.find(({ id }) => id === 'comparison.advisories');

    expect(source?.urls).toEqual([
      'https://osv.dev/first',
      'https://osv.dev/second',
      'https://osv.dev/third',
      'https://osv.dev/fourth',
      'https://osv.dev/fifth',
    ]);

    const projected = decodeAdvisorySource(source?.text ?? 'null');

    expect(projected.fromOnly.map(({ from }) => from)).toEqual(comparison.advisories.fromOnly.map(({ from }) => from));
    expect(projected.both.map(({ from, to }) => ({ from, to }))).toEqual(
      comparison.advisories.both.map(({ from, to }) => ({ from, to })),
    );
    expect(projected.toOnly.map(({ to }) => to)).toEqual(comparison.advisories.toOnly.map(({ to }) => to));
    expect(projected.uncertain.map(({ from, to }) => ({ from, to }))).toEqual(
      comparison.advisories.uncertain.map(({ from, to }) => ({ from, to })),
    );
    expect(JSON.stringify(comparison)).toBe(before);
  });

  it('preserves absent versus empty advisory details in serialized evidence', () => {
    const advisories: PackageAdvisory[] = [
      { id: 'absent', url: '', detailsStatus: 'available', modified: '2026-01-01' },
      { id: 'empty', url: '', detailsStatus: 'available', modified: '2026-01-01', summary: '', severity: [] },
      { id: 'unavailable', url: '', detailsStatus: 'unavailable' },
    ];

    const vulnerabilities = { status: 'partial' as const, count: 3, advisories };

    const result = buildBriefingEvidence(
      input(version('1.0.0', { vulnerabilities }), version('2.0.0', { vulnerabilities })),
    );

    const source = result.sources.find(({ id }) => id === 'comparison.advisories');
    const projected = decodeAdvisorySource(source?.text ?? 'null');

    expect(projected.both.map(({ from }) => from)).toEqual([
      [{ id: 'absent', url: '', detailsStatus: 'available' }],
      [{ id: 'empty', url: '', detailsStatus: 'available', summary: '', severity: [] }],
      [{ id: 'unavailable', url: '', detailsStatus: 'unavailable' }],
    ]);
    expect(source?.urls).toEqual([]);
  });

  it('keeps smaller compatibility facts when a high-priority source cannot fit even by itself', () => {
    const advisory: PackageAdvisory = {
      id: 'GHSA-oversized',
      url: 'https://osv.dev/vulnerability/GHSA-oversized',
      detailsStatus: 'available',
      modified: '2026-01-01T00:00:00Z',
      summary: 'Oversized provider summary. '.repeat(3_000),
    };

    const result = buildBriefingEvidence(
      input(
        version('1.0.0', { engines: { node: '>=18' } }),
        version('2.0.0', {
          engines: { node: '>=20' },
          vulnerabilities: { status: 'available', count: 1, advisories: [advisory] },
        }),
      ),
    );

    const node = result.sources.find(({ id }) => id === 'comparison.node');
    const coverage = result.sources.find(({ id }) => id === 'coverage');

    expect(JSON.parse(node?.text ?? 'null')).toMatchObject({ changed: true, from: '>=18', to: '>=20' });
    expect(JSON.parse(coverage?.text ?? 'null')).toMatchObject({
      omitted: { sourceIds: ['comparison.advisories'], count: 1 },
    });
    expect(new TextEncoder().encode(JSON.stringify(result)).byteLength).toBeLessThanOrEqual(48 * 1024);
  });

  it('prefixes empty gap reasons and deduplicates only after bounding, in provider order', () => {
    const prefix = 'x'.repeat(497);
    const from = version('1.0.0');
    const to = version('2.0.0');

    const evidenceInput = input(
      { ...from, tarball: { ...from.tarball, reasons: ['', 'from reason'] } },
      { ...to, tarball: { ...to.tarball, reasons: ['to reason'] } },
      notes({ status: 'partial', reasons: ['', prefix + 'first', prefix + 'second', 'last'] }),
    );

    const before = JSON.stringify(evidenceInput);
    const packet = decodePacket(buildBriefingEvidence(evidenceInput));

    expect(packet.gaps.slice(0, 12)).toEqual([
      'release notes: ',
      'release notes: ' + prefix,
      'release notes: last',
      'release notes coverage is partial',
      'release notes: no matched release body or pinned changelog was collected',
      'from tarball: ',
      'from tarball: from reason',
      'from tarball coverage is unavailable',
      'from bundle measurement is unavailable',
      'to tarball: to reason',
      'to tarball coverage is unavailable',
      'to bundle measurement is unavailable',
    ]);
    expect(packet.gaps.filter((gap) => gap === 'release notes: ' + prefix)).toHaveLength(1);
    expect(JSON.stringify(evidenceInput)).toBe(before);
  });

  it('bounds gap prefixes at the first UTF-8 overflow without splitting pairs or replacing lone surrogates', () => {
    const reasons = [
      'a'.repeat(495) + '🚀z',
      'b'.repeat(493) + '🚀z',
      'c'.repeat(494) + '\ud800z',
      'd'.repeat(494) + '\udc00z',
    ];

    const evidenceInput = input(version('1.0.0'), version('2.0.0'), notes({ reasons }));
    Object.freeze(reasons);
    Object.freeze(evidenceInput.releaseNotes);
    const before = JSON.stringify(evidenceInput);
    const packet = decodePacket(buildBriefingEvidence(evidenceInput));

    expect(packet.gaps.slice(0, 4)).toEqual([
      'release notes: ' + 'a'.repeat(495),
      'release notes: ' + 'b'.repeat(493) + '🚀',
      'release notes: ' + 'c'.repeat(494) + '\ud800',
      'release notes: ' + 'd'.repeat(494) + '\udc00',
    ]);
    expect(JSON.stringify(evidenceInput)).toBe(before);
  });

  it('deduplicates original coverage reasons before bounding their UTF-8 prefixes', () => {
    const repeatedPrefix = 'x'.repeat(512);
    const multibyte = 'a'.repeat(510) + '🚀';
    const loneHigh = 'b'.repeat(509) + '\ud800c';
    const loneLow = 'c'.repeat(509) + '\udc00d';
    const reasons = ['', 'first', 'first', repeatedPrefix + 'a', repeatedPrefix + 'b', multibyte, loneHigh, loneLow];
    const evidenceInput = input(version('1.0.0'), version('2.0.0'), notes({ reasons }));
    const before = JSON.stringify(evidenceInput);
    const packet = decodePacket(buildBriefingEvidence(evidenceInput));
    const coverage = decodeCoverage(packet.sources.at(-1)?.text ?? 'null');

    expect(coverage.availability.releaseNotes).toEqual({
      status: 'available',
      reasons: [
        'first',
        repeatedPrefix,
        repeatedPrefix,
        'a'.repeat(510),
        'b'.repeat(509) + '\ud800',
        'c'.repeat(509) + '\udc00',
      ],
      releases: 0,
      repositoryChangelog: null,
    });
    expect(JSON.stringify(evidenceInput)).toBe(before);
  });

  it('stops coverage reasons at the first total-byte overflow instead of admitting a later short reason', () => {
    const prefix = Array.from({ length: 7 }, (_, index) => `${index}`.repeat(512));
    const reasons = [...prefix, 'overflow'.repeat(100), 'later'];
    const packet = decodePacket(buildBriefingEvidence(input(version('1.0.0'), version('2.0.0'), notes({ reasons }))));
    const coverage = decodeCoverage(packet.sources.at(-1)?.text ?? 'null');

    expect(coverage.availability.releaseNotes.reasons).toEqual(prefix);
  });

  it('keeps the first 128 unique nonempty coverage reasons in their original order', () => {
    const reasons = ['', ...Array.from({ length: 129 }, (_, index) => `reason-${index}`)];
    reasons.splice(2, 0, 'reason-0');
    const packet = decodePacket(buildBriefingEvidence(input(version('1.0.0'), version('2.0.0'), notes({ reasons }))));
    const coverage = decodeCoverage(packet.sources.at(-1)?.text ?? 'null');

    expect(coverage.availability.releaseNotes.reasons).toEqual(
      Array.from({ length: 128 }, (_, index) => `reason-${index}`),
    );
  });

  it('reserves the last source for coverage and counts originals whose bounded IDs collide', () => {
    const sourceIdPrefix = 's'.repeat(256);

    const candidates = Array.from({ length: 65 }, (_, index) => ({
      source: {
        id: index < 63 ? `fact-${index}` : sourceIdPrefix + index,
        kind: 'fact' as const,
        label: `Fact ${index}`,
        urls: [],
        text: `Fact ${index}`,
      },
      priority: index === 0 ? 0 : 1,
      truncated: index >= 63,
    }));

    const before = JSON.stringify(candidates);
    const packet = decodePacket(packBriefingEvidence(input(version('1.0.0'), version('2.0.0')), candidates, []));
    const coverage = decodeCoverage(packet.sources.at(-1)?.text ?? 'null');

    expect(packet.sources.map(({ id, number }) => ({ id, number }))).toEqual([
      ...Array.from({ length: 63 }, (_, index) => ({ id: `fact-${index}`, number: index + 1 })),
      { id: 'coverage', number: 64 },
    ]);
    expect(coverage.omitted).toEqual({ sourceIds: [sourceIdPrefix, sourceIdPrefix], count: 2 });
    expect(coverage.truncated).toEqual({ sourceIds: [sourceIdPrefix, sourceIdPrefix], count: 2 });
    expect(JSON.stringify(candidates)).toBe(before);
  });

  it('numbers each packed source by its packet position, with coverage last', () => {
    const result = buildBriefingEvidence(
      input(version('1.0.0', { engines: { node: '>=18' } }), version('2.0.0', { engines: { node: '>=20' } })),
    );

    expect(result.sources.length).toBeGreaterThan(1);
    expect(result.sources.map(({ number }) => number)).toEqual(
      Array.from({ length: result.sources.length }, (_, position) => position + 1),
    );
    expect(result.sources.at(-1)).toMatchObject({ id: 'coverage', number: result.sources.length });
  });

  it('rejects malformed or oversized identity instead of exceeding the packet bound', () => {
    const from = version('1.0.0');
    const to = version('2.0.0');
    const normal = input(from, to);

    expect(() => buildBriefingEvidence({ ...normal, packageName: 'widget'.repeat(10_000) })).toThrow(
      'Briefing identity exceeds evidence packet bounds',
    );
    expect(() => buildBriefingEvidence({ ...normal, packageName: '' })).toThrow('Briefing identity is malformed');
    expect(() => buildBriefingEvidence({ ...normal, from: { ...from, version: '' } })).toThrow(
      'Briefing identity is malformed',
    );
  });

  it('keeps complete-fit source order but uses stable priority ties when admission is needed', () => {
    const evidenceInput = input(version('1.0.0'), version('2.0.0'));

    const candidates = Array.from({ length: 64 }, (_, index) => ({
      source: { id: `fact-${index}`, kind: 'fact' as const, label: 'Fact', urls: [], text: 'Fact' },
      priority: index === 63 ? 0 : 1,
    }));

    const complete = decodePacket(packBriefingEvidence(evidenceInput, candidates.slice(0, 63), []));
    const limited = decodePacket(packBriefingEvidence(evidenceInput, candidates, []));

    expect(complete.sources.map(({ id }) => id)).toEqual([
      ...Array.from({ length: 63 }, (_, index) => `fact-${index}`),
      'coverage',
    ]);
    expect(limited.sources.map(({ id }) => id)).toEqual([
      'fact-63',
      ...Array.from({ length: 62 }, (_, index) => `fact-${index}`),
      'coverage',
    ]);
    expect(decodeCoverage(limited.sources.at(-1)?.text ?? 'null').omitted).toEqual({
      sourceIds: ['fact-62'],
      count: 1,
    });
  });

  it.each([
    ['positive infinity', Infinity],
    ['negative infinity', -Infinity],
    ['NaN among finite priorities', NaN],
  ] as const)('preserves native subtraction-sort admission ties for %s', (_name, priority) => {
    const evidenceInput = input(version('1.0.0'), version('2.0.0'));

    const candidates = Array.from({ length: 65 }, (_, index) => ({
      source: { id: `fact-${index}`, kind: 'fact' as const, label: 'Fact', urls: [], text: 'Fact' },
      priority: globalThis.Number.isNaN(priority) && index % 3 !== 0 ? 64 - index : priority,
    }));

    const expected = candidates.toSorted((left, right) => left.priority - right.priority).slice(0, 63);
    const selectedIds = new Set(expected.map(({ source }) => source.id));
    const omittedIds = candidates.flatMap(({ source }) => (selectedIds.has(source.id) ? [] : [source.id]));
    const packet = decodePacket(packBriefingEvidence(evidenceInput, candidates, []));

    expect(packet.sources.map(({ id, number }) => ({ id, number }))).toEqual([
      ...expected.map(({ source }, index) => ({ id: source.id, number: index + 1 })),
      { id: 'coverage', number: 64 },
    ]);
    expect(decodeCoverage(packet.sources.at(-1)?.text ?? 'null').omitted).toEqual({
      sourceIds: omittedIds,
      count: 2,
    });
  });

  it('keeps omission reinsertion order and removes an omitted duplicate ID when a smaller duplicate fits', () => {
    const evidenceInput = input(version('1.0.0'), version('2.0.0'));

    const candidate = (id: string, text: string, priority: number) => ({
      source: { id, kind: 'fact' as const, label: id, urls: [], text },
      priority,
      truncated: true,
    });

    const huge = 'x'.repeat(48 * 1024);

    const candidates = [
      candidate('second', huge, 2),
      candidate('first', huge, 0),
      candidate('duplicate', huge, 1),
      candidate('duplicate', 'small fact', 3),
    ];

    const before = JSON.stringify(candidates);
    const packet = decodePacket(packBriefingEvidence(evidenceInput, candidates, []));
    const coverage = decodeCoverage(packet.sources.at(-1)?.text ?? 'null');

    expect(packet.sources.map(({ id }) => id)).toEqual(['duplicate', 'coverage']);
    expect(coverage.omitted).toEqual({ sourceIds: ['first', 'second'], count: 2 });
    expect(coverage.truncated).toEqual({ sourceIds: ['second', 'first', 'duplicate'], count: 3 });
    expect(packet.gaps.filter((gap) => gap.includes('was omitted'))).toEqual([
      'Evidence source first was omitted to keep the briefing packet within its bounds',
      'Evidence source second was omitted to keep the briefing packet within its bounds',
    ]);
    expect(JSON.stringify(candidates)).toBe(before);
  });

  it('admits exactly 48 KiB of serialized UTF-8 but omits a source one byte over', () => {
    const evidenceInput = input(version('1.0.0'), version('2.0.0'));
    const source = { id: 'boundary', kind: 'fact' as const, label: 'Boundary', urls: [], text: '🚀\ud800' };
    const first = packBriefingEvidence(evidenceInput, [{ source, priority: 0 }], []);
    const remaining = 48 * 1024 - new TextEncoder().encode(JSON.stringify(first)).byteLength;
    const exactSource = { ...source, text: source.text + 'x'.repeat(remaining) };
    const exact = decodePacket(packBriefingEvidence(evidenceInput, [{ source: exactSource, priority: 0 }], []));

    const overflow = decodePacket(
      packBriefingEvidence(
        evidenceInput,
        [{ source: { ...exactSource, text: exactSource.text + 'x' }, priority: 0 }],
        [],
      ),
    );

    expect(new TextEncoder().encode(JSON.stringify(exact)).byteLength).toBe(48 * 1024);
    expect(exact.sources[0]?.text).toBe(exactSource.text);
    expect(overflow.sources.map(({ id }) => id)).toEqual(['coverage']);
    expect(decodeCoverage(overflow.sources[0]?.text ?? 'null').omitted).toEqual({
      sourceIds: ['boundary'],
      count: 1,
    });
  });

  it('preserves nonblank identity whitespace, malformed precedence, and fresh owned outputs', () => {
    const evidenceInput = input(version('1.0.0'), version('2.0.0'));

    const source = Object.freeze({
      id: 'borrowed',
      kind: 'fact' as const,
      label: 'Borrowed',
      urls: Object.freeze(['https://example.test/fact']),
      text: 'Fact',
    });

    const candidates = Object.freeze([Object.freeze({ source, priority: 0 })]);
    const gaps = Object.freeze(['known gap']);
    const first = packBriefingEvidence({ ...evidenceInput, packageName: ' widget ' }, candidates, gaps);
    const second = packBriefingEvidence({ ...evidenceInput, packageName: ' widget ' }, candidates, gaps);

    expect(first.packageName).toBe(' widget ');
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    expect(first.sources).not.toBe(second.sources);
    expect(first.sources[0]).not.toBe(source);
    expect(first.gaps).not.toBe(gaps);
    expect(() =>
      packBriefingEvidence(
        { ...evidenceInput, packageName: 'x'.repeat(60_000), to: { ...evidenceInput.to, version: '\ufeff \n' } },
        [],
        [],
      ),
    ).toThrow('Briefing identity is malformed');
  });

  it('retains uncertain advisory groups and their incomplete-coverage caveat', () => {
    const advisory: PackageAdvisory = {
      id: 'GHSA-example',
      url: 'https://osv.dev/vulnerability/GHSA-example',
      detailsStatus: 'unavailable',
    };

    const from = version('1.0.0', {
      vulnerabilities: { status: 'available', count: 1, advisories: [advisory] },
    });

    const to = version('2.0.0', { vulnerabilities: { status: 'partial', count: 0, advisories: [] } });
    const result = buildBriefingEvidence(input(from, to));
    const advisories = result.sources.find((source) => source.id === 'comparison.advisories');

    expect(advisories?.text).toContain('"status":"partial"');
    expect(advisories?.text).toContain('"uncertain":[{"ids":["GHSA-example"]');
    expect(advisories?.urls).toEqual(['https://osv.dev/vulnerability/GHSA-example']);
    expect(result.gaps.some((gap) => gap.includes('absence is not proof of resolution'))).toBe(true);
  });
});
