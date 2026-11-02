import { describe, expect, it } from 'vitest';

import type { ComparisonVersion } from '#shared/comparison/comparison.defs';
import type { PackageAdvisory, PackageVulnerabilities } from '#shared/comparison/evidence/osv.defs';
import { toPackageVersion } from '#shared/comparison/package/package.defs';

import { compareMeasurements } from './compare';

function version(overrides: Partial<ComparisonVersion> = {}): ComparisonVersion {
  return {
    ...toPackageVersion({
      name: 'example',
      version: '1.0.0',
      dist: { tarball: 'https://registry.npmjs.org/example/-/example-1.0.0.tgz', shasum: 'abc' },
    }),
    vulnerabilities: { status: 'available', count: 0, advisories: [] },
    bundleSize: {
      provider: 'bundlephobia',
      url: 'https://bundlephobia.com',
      status: 'unavailable',
      size: null,
      gzip: null,
    },
    tarball: {
      status: 'unavailable',
      url: '',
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

function advisory(id: string, aliases: string[] = []): PackageAdvisory {
  return {
    id,
    aliases,
    modified: '2026-09-18T00:00:00Z',
    url: `https://osv.dev/vulnerability/${id}`,
    detailsStatus: 'available',
  };
}

function vulnerabilities(
  advisories: PackageAdvisory[],
  status: 'available' | 'partial' = 'available',
): PackageVulnerabilities {
  return { status, count: advisories.length, advisories };
}

describe('measurement and advisory comparison rules', () => {
  it('uses complete tarball inventories despite partial changelog text and handles a zero baseline', () => {
    const from = version({ dist: { tarball: '', unpackedSize: 0 } });

    const to = version({
      tarball: {
        status: 'partial',
        url: '',
        reasons: ['truncated changelog'],
        changelogs: [],
        installInspection: {
          analysis: { status: 'unavailable', reasons: [], uninspectedPackages: [], scripts: [], findings: [] },
          files: [],
        },
        files: [
          { path: 'a.js', type: 'file', size: 120, sha256: 'abc' },
          { path: 'link', type: 'symlink', size: 9, sha256: null, linkTarget: 'a.js' },
        ],
      },
    });

    expect(compareMeasurements(from, to).sizes.unpacked).toEqual({
      status: 'available',
      from: 0,
      to: 120,
      delta: 120,
      percent: null,
      reasons: [],
      sources: { from: 'registry', to: 'tarball' },
    });
    expect(compareMeasurements(to, version()).sizes.unpacked).toMatchObject({
      status: 'partial',
      from: 120,
      to: null,
      delta: null,
      percent: null,
    });
    expect(compareMeasurements(to, from).sizes.unpacked).toMatchObject({ delta: -120, percent: -100 });
  });

  it('keeps provider estimates separate and suppresses deltas for builds omitting dependencies', () => {
    const from = version({
      bundleSize: {
        status: 'available',
        provider: 'bundlephobia',
        url: '',
        name: 'example',
        version: '1.0.0',
        retrievedAt: '',
        size: 100,
        gzip: 50,
      },
    });

    const to = version({
      bundleSize: {
        ...from.bundleSize,
        status: 'available',
        name: 'example',
        version: '2.0.0',
        retrievedAt: '',
        size: 120,
        gzip: 40,
      },
    });

    expect(compareMeasurements(from, to).sizes.bundle).toMatchObject({
      minified: { delta: 20, percent: 20 },
      gzip: { delta: -10, percent: -20 },
    });
    expect(compareMeasurements(from, to).sizes.unpacked.delta).toBeNull();

    const incomplete = version({
      bundleSize: {
        ...to.bundleSize,
        status: 'available',
        name: 'example',
        version: '2.0.0',
        retrievedAt: '',
        size: 120,
        gzip: 40,
        ignoredMissingDependencies: ['native'],
      },
    });

    expect(compareMeasurements(from, incomplete).sizes.bundle.minified).toMatchObject({
      status: 'partial',
      from: 100,
      to: 120,
      delta: null,
      percent: null,
    });
  });

  it('preserves provider uncertainty reasons before the missing-side reason', () => {
    const from = version({
      dist: { tarball: '', unpackedSize: 0 },
      bundleSize: {
        provider: 'bundlephobia',
        url: '',
        status: 'available',
        name: 'example',
        version: '1.0.0',
        retrievedAt: '',
        size: 100,
        gzip: 50,
        ignoredMissingDependencies: ['native'],
      },
    });

    const result = compareMeasurements(from, version());

    expect(result.sizes.bundle.minified).toEqual({
      status: 'partial',
      from: 100,
      to: null,
      delta: null,
      percent: null,
      reasons: ['Provider build omitted dependencies; estimates are not comparable', 'to measurement unavailable'],
    });
    expect(result.sizes.unpacked).toEqual({
      status: 'partial',
      from: 0,
      to: null,
      delta: null,
      percent: null,
      reasons: ['to measurement unavailable'],
      sources: { from: 'registry', to: null },
    });
    expect(compareMeasurements(version(), version()).sizes.bundle.gzip).toEqual({
      status: 'unavailable',
      from: null,
      to: null,
      delta: null,
      percent: null,
      reasons: ['from measurement unavailable', 'to measurement unavailable'],
    });
  });

  it('groups aliases transitively while preserving old-only and target-only findings', () => {
    const old = advisory('OLD', ['CVE-1']);
    const bridge = advisory('BRIDGE', ['CVE-1', 'CVE-2']);
    const target = advisory('TARGET', ['CVE-2']);

    const result = compareMeasurements(
      version({ vulnerabilities: vulnerabilities([old, advisory('FIXED')]) }),
      version({ vulnerabilities: vulnerabilities([target, bridge, advisory('NEW')]) }),
    ).advisories;

    expect(result.status).toBe('available');
    expect(result.both).toEqual([
      { ids: ['BRIDGE', 'OLD', 'TARGET'], aliases: ['CVE-1', 'CVE-2'], from: [old], to: [bridge, target] },
    ]);
    expect(result.fromOnly.map((group) => group.ids)).toEqual([['FIXED']]);
    expect(result.toOnly.map((group) => group.ids)).toEqual([['NEW']]);
    expect(result.uncertain).toEqual([]);
  });

  it('does not classify absent advisories as resolved or introduced under incomplete coverage', () => {
    const old = version({ vulnerabilities: vulnerabilities([advisory('OLD')]) });
    const target = version({ vulnerabilities: vulnerabilities([advisory('NEW')], 'partial') });
    const result = compareMeasurements(old, target).advisories;
    expect(result).toMatchObject({ status: 'partial', fromOnly: [], toOnly: [], both: [] });
    expect(result.uncertain.map((group) => group.ids)).toEqual([['NEW'], ['OLD']]);
    expect(
      compareMeasurements(old, version({ vulnerabilities: { status: 'unavailable', count: null, advisories: [] } }))
        .advisories,
    ).toMatchObject({ status: 'partial', fromOnly: [], uncertain: [{ ids: ['OLD'] }] });
  });

  it('matches unavailable details through a known alias without treating related records as identities', () => {
    const missing: PackageAdvisory = { id: 'CVE-1', url: 'https://osv.dev/CVE-1', detailsStatus: 'unavailable' };
    const known = { ...advisory('GHSA-1', ['CVE-1', 'CVE-1']), related: ['RELATED'] };
    const related = advisory('RELATED');

    const result = compareMeasurements(
      version({ vulnerabilities: vulnerabilities([related, missing], 'partial') }),
      version({ vulnerabilities: vulnerabilities([known]) }),
    ).advisories;

    expect(result.both).toEqual([{ ids: ['CVE-1', 'GHSA-1'], aliases: ['CVE-1'], from: [missing], to: [known] }]);
    expect(result.uncertain).toEqual([{ ids: ['RELATED'], aliases: [], from: [related], to: [] }]);
    expect(result.fromOnly).toEqual([]);
    expect(result.toOnly).toEqual([]);
    expect(result.reasons).toEqual(['from advisory coverage partial; absence is not proof of resolution']);
  });

  it('keeps both unavailable-side reasons in comparison order instead of claiming an empty complete result', () => {
    const unavailable = version({ vulnerabilities: { status: 'unavailable', count: null, advisories: [] } });

    expect(compareMeasurements(unavailable, unavailable).advisories).toEqual({
      status: 'unavailable',
      coverage: { from: 'unavailable', to: 'unavailable' },
      reasons: [
        'from advisory coverage unavailable; absence is not proof of resolution',
        'to advisory coverage unavailable; absence is not proof of resolution',
      ],
      fromOnly: [],
      both: [],
      toOnly: [],
      uncertain: [],
    });
  });
});
