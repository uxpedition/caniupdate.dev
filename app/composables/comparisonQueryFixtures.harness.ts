import type { PackageDeclarationsResponse, PackageMeasurementsResponse } from '#shared/comparison/comparison.defs';

const declaredVersion = (version: string): PackageDeclarationsResponse['from'] => ({
  name: '@scope/pkg',
  version,
  dist: { tarball: 'https://registry.npmjs.org/fixture.tgz' },
  licenses: [],
  deprecated: false,
  engines: {},
  dependencies: {},
  peerDependencies: {},
  optionalDependencies: {},
  optionalPeers: [],
  installScripts: [],
  installScriptCommands: {},
  moduleFormat: {},
});

export const declarationsFixture = (): PackageDeclarationsResponse => ({
  packageName: '@scope/pkg',
  from: declaredVersion('1.0.0'),
  to: { ...declaredVersion('2.0.0'), description: '', engines: { node: '>=20' } },
  comparison: {
    dependencies: [],
    peers: [],
    installScripts: [],
    node: { changed: true, from: null, to: '>=20', fromDeclared: false, toDeclared: true },
    moduleFormat: { changed: false, from: {}, to: {}, fromDeclared: false, toDeclared: false },
    exports: {
      changed: true,
      from: null,
      to: { import: './module.js', default: './index.js' },
      fromDeclared: false,
      toDeclared: true,
    },
    types: { changed: false, from: { exports: null }, to: { exports: null }, fromDeclared: false, toDeclared: false },
    licenses: { changed: false, from: [], to: [], added: [], removed: [] },
  },
});

const bundleFixture = (
  declared: PackageDeclarationsResponse['from'],
  bytes: number,
  partial: boolean,
): PackageMeasurementsResponse['from']['bundleSize'] =>
  partial
    ? {
        provider: 'bundlephobia',
        status: 'unavailable',
        url: 'https://bundlephobia.com/package/fixture',
        size: null,
        gzip: null,
      }
    : {
        provider: 'bundlephobia',
        status: 'available',
        name: declared.name,
        version: declared.version,
        url: 'https://bundlephobia.com/package/fixture',
        size: bytes,
        gzip: bytes / 2,
        retrievedAt: '2026-10-18T10:00:00.000Z',
      };

const measuredVersion = (
  declared: PackageDeclarationsResponse['from'],
  bytes: number,
  partial: boolean,
): PackageMeasurementsResponse['from'] => ({
  ...declared,
  bundledTypes: { status: 'available', matchedTargetCount: 0 },
  installAnalysis: { status: 'available', reasons: [], uninspectedPackages: [], scripts: [], findings: [] },
  vulnerabilities: partial
    ? { status: 'unavailable', count: null, advisories: [] }
    : { status: 'available', count: 0, advisories: [] },
  bundleSize: bundleFixture(declared, bytes, partial),
  tarball: {
    status: partial ? 'partial' : 'available',
    reasons: partial ? ['Archive incomplete'] : [],
    url: 'https://registry.npmjs.org/fixture.tgz',
    fileCount: 3,
    changelogCount: 0,
  },
});

export const measurementsFixture = (partial = false): PackageMeasurementsResponse => {
  const declarations = declarationsFixture();

  const size = { status: 'available' as const, from: 100, to: 200, delta: 100, percent: 100, reasons: [] };

  return {
    packageName: declarations.packageName,
    from: measuredVersion(declarations.from, 100, partial),
    to: measuredVersion(declarations.to, 200, partial),
    comparison: {
      sizes: {
        unpacked: { ...size, sources: { from: 'registry', to: 'registry' } },
        bundle: { provider: 'bundlephobia', methodology: 'provider-estimate', minified: size, gzip: size },
      },
      advisories: {
        status: partial ? 'unavailable' : 'available',
        coverage: { from: partial ? 'unavailable' : 'available', to: partial ? 'unavailable' : 'available' },
        reasons: partial ? ['Advisory provider unavailable'] : [],
        fromOnly: [],
        both: [],
        toOnly: [],
        uncertain: [],
      },
      installImplementation: { status: 'available', changedFiles: [] },
    },
  };
};
