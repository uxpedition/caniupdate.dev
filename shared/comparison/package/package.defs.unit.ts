import { Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import {
  RegistryPackageMetadataSchema,
  RegistryVersionManifestSchema,
  toPackageMetadata,
  toPackageVersion,
} from './package.defs';

const curate = (fixture: Schema.Json) =>
  toPackageVersion(Schema.decodeUnknownSync(RegistryVersionManifestSchema)(fixture, { errors: 'all' }));

// Live `GET https://registry.npmjs.org/{package}/{version}` slices with `Accept: application/json`.
// Registry-added `dist` keys (`signatures`, `attestations`, `npm-signature`) stay in the fixtures so the
// schema is pinned to tolerating keys we do not consume.

const vueManifest = {
  name: 'vue',
  version: '3.5.0',
  dist: {
    shasum: '39ad668cc76052b058a5160976fb23298afed5da',
    tarball: 'https://registry.npmjs.org/vue/-/vue-3.5.0.tgz',
    fileCount: 37,
    integrity: 'sha512-1t70favYoFijwfWJ7g81aTd32obGaAnKYE9FNyMgnEzn3F4YncRi/kqAHHKloG0VXTD8vBYMhbgLKCA+Sk6QDw==',
    signatures: [
      {
        sig: 'MEQCIDk3vrzSz4E1Ux5+25i+/6UZJ4Fl9t+PXbrSPe2bknrvAiBjwiYx5MXjS/haH5FVkvY+VFc5w53XIGA/nd7Ivyw/mA==',
        keyid: 'SHA256:jl3bwswu80PjjokCgh0o2w5c2U4LhQAE57gj9cz1kzA',
      },
    ],
    attestations: {
      url: 'https://registry.npmjs.org/-/npm/v1/attestations/vue@3.5.0',
      provenance: { predicateType: 'https://slsa.dev/provenance/v1' },
    },
    unpackedSize: 2374183,
  },
  license: 'MIT',
  dependencies: {
    '@vue/shared': '3.5.0',
    '@vue/runtime-dom': '3.5.0',
    '@vue/compiler-dom': '3.5.0',
    '@vue/compiler-sfc': '3.5.0',
    '@vue/server-renderer': '3.5.0',
  },
  peerDependencies: { typescript: '*' },
  peerDependenciesMeta: { typescript: { optional: true } },
  main: 'index.js',
  module: 'dist/vue.runtime.esm-bundler.js',
  // Abridged: the live map also declares `./dist/*`, `./jsx-runtime`, `./compiler-sfc`, `./jsx-dev-runtime`, `./server-renderer`.
  exports: {
    '.': {
      import: { node: './index.mjs', types: './dist/vue.d.mts', default: './dist/vue.runtime.esm-bundler.js' },
      require: { node: { default: './index.js' }, types: './dist/vue.d.ts', default: './index.js' },
    },
    './package.json': './package.json',
  },
  types: 'dist/vue.d.ts',
};

const coffeeScriptManifest = {
  name: 'coffee-script',
  version: '1.6.3',
  dist: {
    shasum: '6355d32cf1b04cdff6b484e5e711782b2f0c39be',
    tarball: 'https://registry.npmjs.org/coffee-script/-/coffee-script-1.6.3.tgz',
    integrity: 'sha512-lpusDYw9xym9ZOqFIeQuzzvTvunm2nlRL++BYhUcLn+77vuidExZG+qDPSKUfDXvuaHeFK6QavntXF+HiOq+/Q==',
    signatures: [
      {
        sig: 'MEUCIFJm1TvzPoR+R47RHSXYFFRvsM/ji9qSNRslpoZg2o2jAiEAggYEBaFf4WBM77VvBZ9MxTPW7Lmg15+mNJXRebDUKB0=',
        keyid: 'SHA256:jl3bwswu80PjjokCgh0o2w5c2U4LhQAE57gj9cz1kzA',
      },
    ],
  },
  licenses: [{ url: 'https://raw.github.com/jashkenas/coffee-script/master/LICENSE', type: 'MIT' }],
  deprecated: 'CoffeeScript on NPM has moved to "coffeescript" (no hyphen)',
  engines: { node: '>=0.8.0' },
  scripts: { test: 'node ./bin/cake test' },
  main: './lib/coffee-script/coffee-script',
};

const esbuildManifest = {
  name: 'esbuild',
  version: '0.21.5',
  dist: {
    shasum: '9ca301b120922959b766360d8ac830da0d02997d',
    tarball: 'https://registry.npmjs.org/esbuild/-/esbuild-0.21.5.tgz',
    fileCount: 7,
    integrity: 'sha512-mg3OPMV4hXywwpoDxu3Qda5xCKQi+vCTZq8S9J/EpkhB2HzKXq4SNFZE3+NK93JYxc8VMSep+lOUSC/RVKaBqw==',
    unpackedSize: 133372,
  },
  license: 'MIT',
  engines: { node: '>=12' },
  // Abridged: the live manifest declares 23 platform packages.
  optionalDependencies: {
    '@esbuild/aix-ppc64': '0.21.5',
    '@esbuild/linux-x64': '0.21.5',
    '@esbuild/win32-x64': '0.21.5',
  },
  scripts: { postinstall: 'node install.js' },
  main: 'lib/main.js',
  types: 'lib/main.d.ts',
};

const lodashManifest = {
  name: 'lodash',
  version: '0.1.0',
  dist: {
    shasum: '392617f69a947e40cec7848d85fcc3dd29d74bc5',
    tarball: 'https://registry.npmjs.org/lodash/-/lodash-0.1.0.tgz',
    integrity: 'sha512-ufIfwX7g5obXKaJhzbnAJBNf5Idxqty+AHaNadWFxtNKjGmF/ZO8ptSEjQRQRymBPZtLa0NV9sbrsH87Ae2R1A==',
  },
  licenses: [{ url: 'http://mths.be/mit', type: 'MIT' }],
  engines: ['node', 'rhino'],
  dependencies: {},
  optionalDependencies: {},
  main: 'lodash',
};

describe('toPackageVersion', () => {
  it('curates a modern manifest: string license, exports map, optional peer', () => {
    expect(curate(vueManifest)).toEqual({
      name: 'vue',
      version: '3.5.0',
      dist: {
        tarball: 'https://registry.npmjs.org/vue/-/vue-3.5.0.tgz',
        integrity: 'sha512-1t70favYoFijwfWJ7g81aTd32obGaAnKYE9FNyMgnEzn3F4YncRi/kqAHHKloG0VXTD8vBYMhbgLKCA+Sk6QDw==',
        unpackedSize: 2374183,
        fileCount: 37,
      },
      licenses: ['MIT'],
      deprecated: false,
      engines: {},
      dependencies: {
        '@vue/shared': '3.5.0',
        '@vue/runtime-dom': '3.5.0',
        '@vue/compiler-dom': '3.5.0',
        '@vue/compiler-sfc': '3.5.0',
        '@vue/server-renderer': '3.5.0',
      },
      peerDependencies: { typescript: '*' },
      optionalDependencies: {},
      optionalPeers: ['typescript'],
      installScripts: [],
      installScriptCommands: {},
      moduleFormat: {
        main: 'index.js',
        module: 'dist/vue.runtime.esm-bundler.js',
        exports: {
          '.': {
            import: { node: './index.mjs', types: './dist/vue.d.mts', default: './dist/vue.runtime.esm-bundler.js' },
            require: { node: { default: './index.js' }, types: './dist/vue.d.ts', default: './index.js' },
          },
          './package.json': './package.json',
        },
        types: 'dist/vue.d.ts',
      },
    });
  });

  it('curates a legacy manifest: licenses array, deprecation message, no published sizes', () => {
    expect(curate(coffeeScriptManifest)).toEqual({
      name: 'coffee-script',
      version: '1.6.3',
      dist: {
        tarball: 'https://registry.npmjs.org/coffee-script/-/coffee-script-1.6.3.tgz',
        integrity: 'sha512-lpusDYw9xym9ZOqFIeQuzzvTvunm2nlRL++BYhUcLn+77vuidExZG+qDPSKUfDXvuaHeFK6QavntXF+HiOq+/Q==',
      },
      licenses: ['MIT'],
      deprecated: true,
      deprecationMessage: 'CoffeeScript on NPM has moved to "coffeescript" (no hyphen)',
      engines: { node: '>=0.8.0' },
      dependencies: {},
      peerDependencies: {},
      optionalDependencies: {},
      optionalPeers: [],
      installScripts: [],
      installScriptCommands: {},
      moduleFormat: { main: './lib/coffee-script/coffee-script' },
    });
  });

  it('keeps only install lifecycle scripts and platform optional dependencies', () => {
    expect(curate(esbuildManifest)).toEqual({
      name: 'esbuild',
      version: '0.21.5',
      dist: {
        tarball: 'https://registry.npmjs.org/esbuild/-/esbuild-0.21.5.tgz',
        integrity: 'sha512-mg3OPMV4hXywwpoDxu3Qda5xCKQi+vCTZq8S9J/EpkhB2HzKXq4SNFZE3+NK93JYxc8VMSep+lOUSC/RVKaBqw==',
        unpackedSize: 133372,
        fileCount: 7,
      },
      licenses: ['MIT'],
      deprecated: false,
      engines: { node: '>=12' },
      dependencies: {},
      peerDependencies: {},
      optionalDependencies: {
        '@esbuild/aix-ppc64': '0.21.5',
        '@esbuild/linux-x64': '0.21.5',
        '@esbuild/win32-x64': '0.21.5',
      },
      optionalPeers: [],
      installScripts: ['postinstall'],
      installScriptCommands: { postinstall: 'node install.js' },
      moduleFormat: { main: 'lib/main.js', types: 'lib/main.d.ts' },
    });
  });

  it('normalizes an engine array, including a bare engine name', () => {
    expect(curate(lodashManifest).engines).toEqual({ node: '', rhino: '' });
  });

  it('splits engines at the first space, keeps the last duplicate and preserves own dictionary keys', () => {
    const engines = curate({
      ...lodashManifest,
      engines: ['node >=18', 'node  >=22  ', 'rhino', '__proto__ >=1', 'tab\t>=2'],
    }).engines;

    expect(engines).toEqual(JSON.parse('{"node":">=22","rhino":"","__proto__":">=1","tab\\t>=2":""}'));
    expect(Object.hasOwn(engines, '__proto__')).toBe(true);
  });

  it('keeps optional peers in own-key order and lifecycle commands in execution order, including empty commands', () => {
    const version = curate({
      ...vueManifest,
      peerDependenciesMeta: {
        ['__proto__']: { optional: true },
        required: { optional: false },
        unspecified: {},
        vue: { optional: true },
      },
      scripts: { postinstall: 'post', test: 'test', install: '', preinstall: 'pre' },
    });

    expect(version.optionalPeers).toEqual(['__proto__', 'vue']);
    expect(version.installScripts).toEqual(['preinstall', 'install', 'postinstall']);
    expect(Object.entries(version.installScriptCommands)).toEqual([
      ['preinstall', 'pre'],
      ['install', ''],
      ['postinstall', 'post'],
    ]);
  });

  it('preserves absent, empty and null declarations and nested export/type-mapping order', () => {
    const base = { name: 'fixture', version: '1.0.0', dist: { tarball: 'https://example.com/a.tgz', shasum: 'abc' } };

    const absent = curate(base);

    const declared = curate({
      ...base,
      deprecated: '',
      main: '',
      exports: { '.': { types: './a.d.ts', default: './a.js', import: './b.js' } },
      typesVersions: { '>=5': { '*': ['new/*'] }, '*': { '*': ['old/*'] } },
      licenses: [{ type: '' }, { type: ' MIT ' }],
    });

    expect(absent.moduleFormat).not.toHaveProperty('exports');
    expect(absent).not.toHaveProperty('deprecationMessage');
    expect(declared.deprecated).toBe(true);
    expect(declared.deprecationMessage).toBe('');
    expect(declared.licenses).toEqual([' MIT ']);
    expect(declared.moduleFormat.main).toBe('');
    expect(JSON.stringify(declared.moduleFormat.exports)).toBe(
      '{".":{"types":"./a.d.ts","default":"./a.js","import":"./b.js"}}',
    );
    expect(JSON.stringify(declared.moduleFormat.typesVersions)).toBe('{">=5":{"*":["new/*"]},"*":{"*":["old/*"]}}');
    expect(curate({ ...base, exports: null, typesVersions: null }).moduleFormat).toEqual({
      exports: null,
      typesVersions: null,
    });
  });

  it('trims a published description and drops a blank one', () => {
    // vue@3.5.0 publishes 'The progressive JavaScript framework for building modern web UI.'; dayjs shipped ''
    // for its first releases, so both padded and blank values reach the parsed version.
    expect(
      curate({ ...vueManifest, description: '  The progressive JavaScript framework for building modern web UI.  ' })
        .description,
    ).toBe('The progressive JavaScript framework for building modern web UI.');
    expect(curate({ ...coffeeScriptManifest, description: '   ' }).description).toBeUndefined();
  });

  it.each<Schema.Json>([{ type: 'WTFPL2' }, { type: 'WTFPL2', url: 'http://sam.zoy.org/wtfpl/COPYING' }])(
    'preserves a historical license object: %j',
    (license) => {
      expect(curate({ ...vueManifest, license, licenses: [{ type: 'MIT' }] }).licenses).toEqual(['WTFPL2']);
    },
  );

  it.each(['WTFPL2', ' MIT ', ''])('preserves a declared license string verbatim: %j', (license) => {
    expect(curate({ ...vueManifest, license, licenses: [{ type: 'ISC' }] }).licenses).toEqual([license]);
  });

  it('distinguishes absent licenses from an explicitly empty license declaration', () => {
    const manifest = { name: 'inherits', version: '2.0.0', dist: vueManifest.dist };
    const decoded = Schema.decodeUnknownSync(RegistryVersionManifestSchema)(manifest);

    expect(decoded).not.toHaveProperty('license');
    expect(decoded).not.toHaveProperty('licenses');
    expect(toPackageVersion(decoded).licenses).toEqual([]);
    expect(curate({ ...manifest, license: { type: '' } }).licenses).toEqual(['']);
    expect(curate({ ...manifest, licenses: [{ type: 'WTFPL2' }] }).licenses).toEqual(['WTFPL2']);
  });

  it.each<Schema.Json>([
    null,
    42,
    [],
    {},
    { url: 'https://example.com/license' },
    { type: null },
    { type: 42 },
    { type: 'MIT', url: 42 },
  ])('rejects malformed license metadata: %j', (license) => {
    expect(() => curate({ ...vueManifest, license })).toThrow(Schema.SchemaError);
  });

  it('rejects a version manifest whose published size is not a number', () => {
    expect(() => curate({ ...vueManifest, dist: { ...vueManifest.dist, unpackedSize: '2374183' } })).toThrow(
      Schema.SchemaError,
    );
  });
});

describe('latest release metadata', () => {
  const metadata = {
    name: '@types/example',
    modified: '2026-10-22T00:00:00.000Z',
    'dist-tags': { latest: '1.0.0', next: '2.0.0' },
    versions: {
      '1.0.0': { name: '@types/example', version: '1.0.0', dist: vueManifest.dist, deprecated: 'Use bundled types.' },
      '2.0.0': { name: '@types/example', version: '2.0.0', dist: vueManifest.dist },
    },
  };

  it('preserves the deprecation notice for the latest tag, not the highest version', () => {
    const result = toPackageMetadata(Schema.decodeUnknownSync(RegistryPackageMetadataSchema)(metadata));
    expect(result.latestRelease).toEqual({ version: '1.0.0', deprecated: 'Use bundled types.' });
  });

  it('does not transfer an older release warning to a nondeprecated latest release', () => {
    const result = toPackageMetadata(
      Schema.decodeUnknownSync(RegistryPackageMetadataSchema)({
        ...metadata,
        'dist-tags': { latest: '2.0.0' },
      }),
    );

    expect(result.latestRelease).toEqual({ version: '2.0.0' });
  });

  it('does not guess a latest release when the tagged manifest is unavailable', () => {
    const result = toPackageMetadata(
      Schema.decodeUnknownSync(RegistryPackageMetadataSchema)({
        ...metadata,
        'dist-tags': { latest: '3.0.0' },
      }),
    );

    expect(result.latestRelease).toBeUndefined();
  });
});
