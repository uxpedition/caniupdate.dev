import { Array, Boolean as Bool, Record, Schema, String } from 'effect';

import { RegistryPackagesSearchResponseSchema } from '../../../shared/comparison/package/search.defs.ts';

export const reviewNames = ['review-fixture', '@review/very-long-package-name-for-wrapping-and-comparison'] as const;

const releases = ['1.0.0', '2.0.0', '3.0.0-beta.1', '3.0.0'];

const dist = { tarball: 'https://registry.npmjs.org/review-fixture/-/fixture.tgz', shasum: 'abc' };

const commonPackageFacts = {
  dist,
  description: 'A fictional package used to review comparison evidence and long content.',
  dependencies: {
    'review-parser-for-deeply-nested-configuration-files': '^1.0.0',
    'review-network-transport-with-a-long-name': '^2.0.0',
    'review-formatting-and-rendering-engine': '^3.0.0',
    'review-internationalization-data-loader': '^4.0.0',
    'review-configuration-validation-library': '^5.0.0',
    'review-event-observer-and-dispatcher': '^6.0.0',
  },
  peerDependencies: {
    'review-peer-renderer': '^1.0.0',
    'review-peer-transpiler': '^2.0.0',
    'review-peer-testing-framework': '^3.0.0',
    'review-peer-typescript-compiler': '^4.0.0',
    'review-peer-runtime-adapter': '^5.0.0',
    'review-peer-long-plugin-interface': '^6.0.0',
  },
  peerDependenciesMeta: { 'review-peer': { optional: true }, 'review-peer-runtime-adapter': { optional: true } },
  scripts: {
    install: 'node ./scripts/a-very-long-install-script-for-reviewing-wrapped-content.js --verify --verbose',
  },
  type: 'module',
  main: './dist/cjs/index.cjs',
  module: './dist/esm/index.js',
  exports: {
    '.': { types: './dist/types/index.d.ts', import: './dist/esm/index.js', require: './dist/cjs/index.cjs' },
    './features/*': {
      types: './dist/types/features/*.d.ts',
      import: './dist/esm/features/*.js',
      default: './dist/cjs/features/*.cjs',
    },
    './deep/nested/feature/with/a/long/path': './dist/deep/nested/feature/with/a/long/path.js',
    './adapters/browser': { browser: './dist/adapters/browser.js', default: './dist/adapters/fallback.js' },
    './adapters/server': './dist/adapters/server.js',
    './utilities/format': './dist/utilities/format.js',
    './utilities/parse': './dist/utilities/parse.js',
    './utilities/validate': './dist/utilities/validate.js',
    './internal/private': null,
  },
  types: './dist/types/index.d.ts',
  typesVersions: {
    '>=5.0': { 'features/*': ['./dist/types/features/*.d.ts'], 'deep/*': ['./dist/types/deep/*.d.ts'] },
    '*': { '*': ['./dist/legacy-types/*.d.ts'] },
  },
};

const fromPackageFacts = {
  ...commonPackageFacts,
  engines: { node: '>=18 || >=20 <21' },
  dependencies: {
    'review-dependency-with-a-long-name': '^1.0.0',
    ...commonPackageFacts.dependencies,
    'review-removed-package': '^1.0.0',
  },
  optionalDependencies: { 'review-optional-native-accelerator': '^1.0.0' },
  peerDependencies: {
    'review-peer': '>=1.0.0 <3.0.0',
    ...commonPackageFacts.peerDependencies,
    'review-peer-legacy': '^1.0.0',
  },
  exports: {
    ...commonPackageFacts.exports,
    '.': { types: './dist/legacy-types/index.d.ts', import: './dist/esm/index.js', require: './dist/cjs/index.cjs' },
    './legacy': './dist/legacy.js',
  },
  types: './dist/legacy-types/index.d.ts',
  typesVersions: {
    '>=4.0': { 'features/*': ['./dist/legacy-types/features/*.d.ts'] },
    '*': { '*': ['./dist/legacy-types/*.d.ts'] },
  },
};

const toPackageFacts = {
  ...commonPackageFacts,
  engines: { node: '>=20 || >=22 <23 || >=24' },
  dependencies: {
    'review-dependency-with-a-long-name': '^2.0.0',
    ...commonPackageFacts.dependencies,
    'review-added-package': '^2.0.0',
  },
  optionalDependencies: { 'review-optional-native-accelerator': '^2.0.0' },
  peerDependencies: {
    'review-peer': '>=2.0.0 <4.0.0',
    ...commonPackageFacts.peerDependencies,
    'review-peer-modern': '^2.0.0',
  },
  exports: { ...commonPackageFacts.exports, './modern': './dist/modern.js' },
};

export const reviewManifest = (name: string, version: string) => ({
  name,
  version,
  ...Bool.match(Bool.or(String.Equivalence(version, '1.0.0'), String.Equivalence(version, '6.0.3')), {
    onTrue: () => fromPackageFacts,
    onFalse: () => toPackageFacts,
  }),
});

export const reviewMetadata = (name: string) => ({
  name,
  modified: '2026-10-01T00:00:00.000Z',
  'dist-tags': { latest: '2.0.0', next: '3.0.0-beta.1' },
  versions: Record.fromEntries(
    Array.map(releases, (version): [string, { name: string; version: string; dist: typeof dist }] => [
      version,
      { name, version, dist },
    ]),
  ),
});

export const reviewSearch = (query: string) => {
  const names = Array.filter(reviewNames, (name) =>
    String.includes(String.toLowerCase(query))(String.toLowerCase(name)),
  );

  return Schema.decodeUnknownSync(RegistryPackagesSearchResponseSchema)({
    objects: Array.map(names, (name) => ({
      package: {
        name,
        version: '2.0.0',
        description: 'Fictional comparison review package',
        date: '2026-10-01T00:00:00.000Z',
        links: { npm: `https://www.npmjs.com/package/${name}` },
        publisher: { username: 'review' },
        maintainers: [{ username: 'review' }],
      },
      score: { final: 1, detail: { quality: 1, popularity: 1, maintenance: 1 } },
      searchScore: 1,
    })),
    total: names.length,
    time: '2026-10-01T00:00:00.000Z',
  });
};
