import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { Response } from 'miniflare';
import { pack } from 'tar-stream';
import { describe, expect, it } from 'vitest';

import { EVIDENCE_COLLECTOR_REVISION } from '../../server/comparison/collect';
import { cacheKey } from '../../server/comparison/evidence/cacheLookup';
import type { EvidenceRequest } from './index';
import { openMetadataFixture } from './test/metadata.harness';

describe('production collection admission in workerd', () => {
  it('returns the normal measurement payload from warm component records without provider calls', async () => {
    const archive = pack();
    const chunks: Buffer[] = [];
    const complete = Promise.withResolvers<Buffer>();
    archive.on('data', (chunk) => {
      if (!Buffer.isBuffer(chunk)) throw new TypeError('Expected tar stream bytes');

      chunks.push(chunk);
    });
    archive.on('error', complete.reject);
    archive.on('end', () => complete.resolve(gzipSync(Buffer.concat(chunks))));
    archive.entry({ name: 'package/index.js', type: 'file', size: 11 }, Buffer.from('hello world'));
    archive.finalize();

    const body = await complete.promise;
    const shasum = createHash('sha1').update(body).digest('hex');
    const input: EvidenceRequest = { packageName: '@scope/example', from: '1.0.0', to: '2.0.0' };
    let calls = 0;

    const fixture = await openMetadataFixture(async (request) => {
      calls += 1;
      const url = new URL(request.url);

      if (url.hostname === 'registry.npmjs.org') {
        if (url.pathname.includes('/-/')) return new Response(new Uint8Array(body));

        const version = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);

        return Response.json({
          name: input.packageName,
          version,
          repository: { type: 'git', url: 'git+https://github.com/acme/widgets.git' },
          gitHead: 'a'.repeat(40),
          dist: { tarball: `https://registry.npmjs.org/example/-/example-${version}.tgz`, shasum },
        });
      }

      if (url.hostname === 'api.osv.dev') return Response.json({ results: [{}, {}] });

      if (url.hostname === 'bundlephobia.com') {
        const version = url.searchParams.get('package')?.split('@').at(-1) ?? '';

        return Response.json({ name: input.packageName, version, size: 100, gzip: 50 });
      }

      if (url.hostname === 'api.github.com') {
        if (url.pathname.endsWith('/releases')) {
          return Response.json([
            {
              tag_name: 'v2.0.0',
              name: '2.0.0',
              body: 'Release notes',
              html_url: 'https://github.com/acme/widgets/releases/tag/v2.0.0',
              draft: false,
              prerelease: false,
            },
          ]);
        }

        if (url.pathname.endsWith('/CHANGELOG.md')) return new Response('# Changelog\n');

        return Response.json([{ name: 'CHANGELOG.md', path: 'CHANGELOG.md', type: 'file' }]);
      }

      return new Response(null, { status: 404 });
    });

    try {
      const normal = await fixture.request(input, '/measurements');
      expect(normal.status).toBe(200);

      const expected = await normal.json();

      const before = calls;

      const cached = await fixture.request(input, '/measurements', true);
      expect(cached.status).toBe(200);
      expect(await cached.json()).toEqual(expected);
      expect(calls).toBe(before);

      const briefing = await fixture.request(input, '/briefing-evidence');
      expect(briefing.status).toBe(200);

      const expectedBriefing = await briefing.json();
      const briefingCalls = calls;
      const cachedBriefing = await fixture.request(input, '/briefing-evidence', true);
      expect(cachedBriefing.status).toBe(200);
      expect(await cachedBriefing.json()).toEqual(expectedBriefing);
      expect(calls).toBe(briefingCalls);
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('uses only fresh committed entries without provider calls, cleanup, or joining held collections', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const calls: string[] = [];
    const input: EvidenceRequest = { packageName: '@scope/example', from: '1.0.0', to: '2.0.0' };
    const heldInput: EvidenceRequest = { ...input, from: 'latest', to: 'latest' };

    const fixture = await openMetadataFixture(async (request) => {
      calls.push(request.url);
      entered.resolve();
      await release.promise;

      return new Response('fixture provider unavailable', { status: 503 });
    });

    let held: Promise<Response> | undefined;

    try {
      for (const path of ['/measurements', '/briefing-evidence'] as const) {
        const cold = await fixture.request(input, path, true);
        expect(cold.status).toBe(204);
        expect(await cold.text()).toBe('');
      }

      expect(calls).toEqual([]);

      const storage = await fixture.storage();

      const key = cacheKey('manifest', {
        revision: EVIDENCE_COLLECTOR_REVISION,
        packageName: heldInput.packageName,
        version: heldInput.from,
      });

      await storage.exec('INSERT INTO evidence_records VALUES (?, 1, 1, 4)', key);
      await storage.exec("INSERT INTO evidence_chunks VALUES (?, 0, 'null')", key);

      const expired = await fixture.request(heldInput, '/measurements', true);
      expect(expired.status).toBe(204);
      expect(await storage.exec('SELECT key FROM evidence_records WHERE key = ?', key)).toHaveLength(1);
      expect(await storage.exec('SELECT key FROM evidence_chunks WHERE key = ?', key)).toHaveLength(1);

      held = fixture.request(heldInput, '/measurements');
      await entered.promise;
      const before = calls.length;
      const timeout = Promise.withResolvers<never>();
      const timer = setTimeout(() => timeout.reject(new Error('Cache-only request joined held work')), 2_000);

      const concurrent = await Promise.race([
        fixture.request(heldInput, '/measurements', true),
        timeout.promise,
      ]).finally(() => clearTimeout(timer));

      expect(concurrent.status).toBe(204);
      expect(calls).toHaveLength(before);
    } finally {
      release.resolve();

      if (held !== undefined) await held;

      await fixture.dispose();
    }
  }, 120_000);

  it('returns a storage failure rather than a cache miss for a corrupt committed manifest', async () => {
    let calls = 0;

    const fixture = await openMetadataFixture(async () => {
      calls += 1;

      return new Response('unexpected provider request', { status: 503 });
    });

    const input: EvidenceRequest = { packageName: '@scope/example', from: 'latest', to: 'latest' };

    try {
      expect((await fixture.request(input, '/measurements', true)).status).toBe(204);

      const storage = await fixture.storage();

      const key = cacheKey('manifest', {
        revision: EVIDENCE_COLLECTOR_REVISION,
        packageName: input.packageName,
        version: input.from,
      });

      await storage.exec('INSERT INTO evidence_records VALUES (?, NULL, 1, 4)', key);
      await storage.exec("INSERT INTO evidence_chunks VALUES (?, 0, 'null')", key);

      expect((await fixture.request(input, '/measurements', true)).status).toBe(503);
      expect(calls).toBe(0);
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('preserves capacity retry headers and releases a refused collection for later requests', async () => {
    const firstEntered = Promise.withResolvers<void>();
    const secondEntered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const versions: string[] = [];
    const held: Promise<Response>[] = [];

    const fixture = await openMetadataFixture(async (request) => {
      const url = new URL(request.url);

      if (url.hostname === 'registry.npmjs.org') {
        const version = url.pathname.split('/').at(-1) ?? '';
        versions.push(version);

        if (version === '1.0.0') firstEntered.resolve();

        if (version === '3.0.0') secondEntered.resolve();

        await release.promise;
      }

      return new Response('fixture provider unavailable', { status: 503 });
    });

    const input = (from: string, to: string): EvidenceRequest => ({ packageName: '@scope/example', from, to });

    try {
      held.push(fixture.request(input('1.0.0', '2.0.0'), '/measurements'));
      await firstEntered.promise;
      held.push(fixture.request(input('3.0.0', '4.0.0'), '/measurements'));
      await secondEntered.promise;

      const refused = await fixture.request(input('5.0.0', '6.0.0'), '/measurements');
      expect(refused.status).toBe(503);
      expect(refused.headers.get('retry-after')).toBe('1');
      expect(versions).not.toContain('5.0.0');
      expect(versions).not.toContain('6.0.0');

      release.resolve();
      const settled = await Promise.all(held);
      expect(settled.map((response) => response.status)).toEqual([503, 503]);
      await Promise.all(settled.map((response) => response.text()));

      const retried = await fixture.request(input('5.0.0', '6.0.0'), '/measurements');
      expect(retried.status).toBe(503);
      expect(retried.headers.get('retry-after')).toBeNull();
      expect(versions).toContain('5.0.0');
      expect(versions).toContain('6.0.0');
    } finally {
      release.resolve();
      await Promise.allSettled(held);
      await fixture.dispose();
    }
  }, 120_000);
});
