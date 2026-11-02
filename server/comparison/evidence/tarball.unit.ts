import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { Effect, Schema } from 'effect';
import { FetchHttpClient } from 'effect/http';
import { pack } from 'tar-stream';
import { afterEach, expect, it, vi } from 'vitest';

import { PackageTarballSchema } from '../../../shared/comparison/evidence/tarball.defs';
import { cacheKey } from './cacheLookup';
import type { ComparisonEvidenceCache } from './services';
import { cachedTarball } from './tarball';

afterEach(() => vi.unstubAllGlobals());

it('reinspects old complete coverage for unsupported shell syntax and reuses the corrected uncertainty', async () => {
  const code = { 'first.js': 'const marker = 1;', 'second.js': 'fetch("https://example.com");' };
  const output = pack();
  const chunks: Buffer[] = [];

  const reading = (async () => {
    for await (const chunk of output) {
      if (!Buffer.isBuffer(chunk)) throw new Error('Invalid fixture chunk');
      chunks.push(chunk);
    }
  })();

  for (const [path, body] of Object.entries(code)) output.entry({ name: `package/${path}` }, body);
  output.finalize();
  await reading;
  const body = gzipSync(Buffer.concat(chunks));
  const integrity = `sha512-${createHash('sha512').update(body).digest('base64')}`;

  const manifest = {
    name: 'widget',
    version: '1.0.0',
    scripts: { postinstall: 'node first.js\nnode second.js' },
    dist: { tarball: 'https://registry.npmjs.org/widget/-/widget.tgz', integrity, shasum: '' },
  };

  const files = Object.entries(code).map(([path, source]) => ({
    path,
    type: 'file',
    size: Buffer.byteLength(source),
    sha256: createHash('sha256').update(source).digest('hex'),
  }));

  const legacy = Schema.decodeUnknownSync(PackageTarballSchema)({
    status: 'available',
    reasons: [],
    url: manifest.dist.tarball,
    files,
    changelogs: [],
    installInspection: {
      analysis: {
        status: 'available',
        reasons: [],
        uninspectedPackages: [],
        scripts: [
          { name: 'postinstall', command: manifest.scripts.postinstall, origin: 'declared', files: ['first.js'] },
        ],
        findings: [],
      },
      files: [{ path: 'first.js', sha256: createHash('sha256').update(code['first.js']).digest('hex') }],
    },
  });

  const legacyKey = cacheKey('archive', {
    revision: 'archive-inspector-v4-install-analysis-v4',
    packageName: manifest.name,
    scripts: manifest.scripts,
    integrity: { algorithm: 'sri', value: integrity },
  });

  const records = new Map<string, unknown>([[legacyKey, legacy]]);

  const cache: ComparisonEvidenceCache = {
    async load(key, loader, options) {
      const prior = records.get(key);

      if (prior !== undefined && options.isValid(prior)) return prior;
      const value = await loader();

      if (options.cacheable(value)) records.set(key, value);

      return value;
    },
  };

  let downloads = 0;
  vi.stubGlobal('fetch', async () => {
    downloads++;

    return new Response(new Uint8Array(body));
  });

  const inspect = () =>
    Effect.runPromise(cachedTarball(manifest, { cache }).pipe(Effect.provide(FetchHttpClient.layer)));

  const first = await inspect();
  expect(first.status).toBe('available');
  expect(first.files.map((file) => file.path)).toEqual(['first.js', 'second.js']);
  expect(first.installInspection.analysis.status).toBe('partial');
  expect(first.installInspection.files).toEqual([]);
  const reused = await inspect();
  expect(reused.installInspection.analysis.status).toBe('partial');
  expect(downloads).toBe(1);
});
