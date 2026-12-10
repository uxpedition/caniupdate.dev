import { Response, type V4FetchHandler } from 'miniflare';
import { describe, expect, it } from 'vitest';

import { openMetadataFixture } from './test/metadata.harness';

const name = '@scope/example';

const prerelease = '3.0.0-beta.1+build';

const ttlMs = 3_600_000;

const pair = (from = '1.0.0', to = '2.0.0', packageName = name) => ({ packageName, from, to });

const publishedAt = new Map([
  ['1.0.0', '2020-01-01T00:00:00.000Z'],
  ['2.0.0', '2021-01-01T00:00:00.000Z'],
  [prerelease, '2022-01-01T00:00:00.000Z'],
]);

const releaseUrl = (version: string, packageName = name) =>
  `https://api.deps.dev/v3/systems/npm/packages/${encodeURIComponent(packageName)}/versions/${encodeURIComponent(version)}`;

const available = (version: string) => ({ version, status: 'available', publishedAt: publishedAt.get(version) });

const unavailable = (version: string) => ({ version, status: 'unavailable' });

const releaseDocument = (packageName: string, version: string) => ({
  versionKey: { system: 'NPM', name: packageName, version },
  publishedAt: publishedAt.get(version),
});

function releaseProvider(
  respond: (packageName: string, version: string) => Response | Promise<Response>,
): V4FetchHandler {
  return (request) => {
    const url = new URL(request.url);
    const [, api, systems, ecosystem, packages, encodedName, versions, encodedVersion] = url.pathname.split('/');

    if (
      url.origin !== 'https://api.deps.dev' ||
      api !== 'v3' ||
      systems !== 'systems' ||
      ecosystem !== 'npm' ||
      packages !== 'packages' ||
      !encodedName ||
      versions !== 'versions' ||
      !encodedVersion
    ) {
      return new Response('Unexpected provider request', { status: 500 });
    }

    return respond(decodeURIComponent(encodedName), decodeURIComponent(encodedVersion));
  };
}

const release = (packageName: string, version: string) => Response.json(releaseDocument(packageName, version));

function npmMetadata(request: Parameters<V4FetchHandler>[0]) {
  const version = new URL(request.url).pathname.split('/').at(-1);
  const manifest = { name, version, dist: { tarball: 'https://registry.npmjs.org/example.tgz', shasum: 'abc' } };

  return request.headers.get('accept') === 'application/vnd.npm.install-v1+json'
    ? Response.json({
        name,
        modified: '2026-10-01',
        'dist-tags': {},
        versions: { '1.0.0': { ...manifest, version: '1.0.0' } },
      })
    : Response.json(manifest);
}

describe('publication times in the production evidence object', () => {
  it('fetches only exact releases and reuses them across pairs and restarts until expiry', async () => {
    const calls: string[] = [];
    const provider = releaseProvider(release);

    const fixture = await openMetadataFixture((request, ...args) => {
      calls.push(request.url);

      return provider(request, ...args);
    });

    try {
      const before = Date.now();
      const result = await fixture.request(pair(), '/publication-times');
      expect(await result.json()).toEqual({ packageName: name, from: available('1.0.0'), to: available('2.0.0') });
      expect(calls.toSorted()).toEqual([releaseUrl('1.0.0'), releaseUrl('2.0.0')].toSorted());
      const rows = await (await fixture.storage()).exec('SELECT expires_at FROM evidence_records');
      expect(rows).toHaveLength(2);

      for (const row of rows) expect(row.expires_at).toBeGreaterThanOrEqual(before + ttlMs);

      await fixture.restart();
      expect(await (await fixture.request(pair('2.0.0', '2.0.0'), '/publication-times')).json()).toEqual({
        packageName: name,
        from: available('2.0.0'),
        to: available('2.0.0'),
      });
      expect(await (await fixture.request(pair(prerelease, '1.0.0'), '/publication-times')).json()).toEqual({
        packageName: name,
        from: available(prerelease),
        to: available('1.0.0'),
      });
      expect(calls.slice(2)).toEqual([releaseUrl(prerelease)]);
      await (await fixture.storage()).exec('UPDATE evidence_records SET expires_at = ?', Date.now());
      expect((await fixture.request(pair('1.0.0', '1.0.0'), '/publication-times')).status).toBe(200);
      expect(calls.slice(3)).toEqual([releaseUrl('1.0.0')]);
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('coalesces overlapping versions and retries a missing date at expiry', async () => {
    const entered = Promise.withResolvers<void>();
    const releaseResponse = Promise.withResolvers<void>();
    const calls: string[] = [];
    let missing = true;

    const fixture = await openMetadataFixture(
      releaseProvider(async (packageName, version) => {
        calls.push(version);

        if (version === '1.0.0') {
          entered.resolve();
          await releaseResponse.promise;
        }

        return version === '2.0.0' && missing
          ? new Response('private marker', { status: 404 })
          : release(packageName, version);
      }),
    );

    try {
      const first = fixture.request(pair(), '/publication-times');
      await entered.promise;
      const second = fixture.request(pair(prerelease, '1.0.0'), '/publication-times');
      await fixture.waitForCacheEntries(4);
      releaseResponse.resolve();
      expect(await (await first).json()).toMatchObject({ from: available('1.0.0'), to: unavailable('2.0.0') });
      expect(await (await second).json()).toMatchObject({ from: available(prerelease), to: available('1.0.0') });
      expect(calls.toSorted()).toEqual(['1.0.0', '2.0.0', prerelease]);
      missing = false;
      await fixture.restart();
      expect(await (await fixture.request(pair('2.0.0', '2.0.0'), '/publication-times')).json()).toMatchObject({
        from: unavailable('2.0.0'),
        to: unavailable('2.0.0'),
      });
      expect(calls).toHaveLength(3);
      await (await fixture.storage()).exec('UPDATE evidence_records SET expires_at = ?', Date.now());
      expect(await (await fixture.request(pair('2.0.0', '2.0.0'), '/publication-times')).json()).toMatchObject({
        from: available('2.0.0'),
        to: available('2.0.0'),
      });
      expect(calls.slice(3)).toEqual(['2.0.0']);
    } finally {
      releaseResponse.resolve();
      await fixture.dispose();
    }
  }, 120_000);

  it('does not cache upstream errors or refetch the other release on retry', async () => {
    const calls: string[] = [];
    let failing = true;

    const fixture = await openMetadataFixture(
      releaseProvider((packageName, version) => {
        calls.push(version);

        return failing && version === '2.0.0'
          ? new Response('private marker', { status: 503 })
          : release(packageName, version);
      }),
    );

    try {
      const response = await fixture.request(pair(), '/publication-times');
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain('private marker');
      expect(calls.toSorted()).toEqual(['1.0.0', '2.0.0']);
      failing = false;
      expect(await (await fixture.request(pair(), '/publication-times')).json()).toMatchObject({
        from: available('1.0.0'),
        to: available('2.0.0'),
      });
      expect(calls.slice(2)).toEqual(['2.0.0']);
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('rejects selectors and corrupt storage without fetching another tier', async () => {
    let calls = 0;

    const fixture = await openMetadataFixture(
      releaseProvider((packageName, version) => {
        calls++;

        return release(packageName, version);
      }),
    );

    const exact = pair('1.0.0', '1.0.0');

    try {
      for (const input of [
        pair('latest'),
        pair('^1.0.0'),
        { ...pair(), packageName: '../escape' },
        { ...pair(), extra: true },
      ]) {
        expect((await fixture.request(input, '/publication-times')).status).toBe(400);
      }

      expect(calls).toBe(0);
      expect((await fixture.request(exact, '/publication-times')).status).toBe(200);
      const invalid = JSON.stringify({ packageName: name, ...available('2.0.0') });
      const storage = await fixture.storage();
      await storage.exec('UPDATE evidence_chunks SET payload = ?', invalid);
      await storage.exec('UPDATE evidence_records SET byte_length = ?', new TextEncoder().encode(invalid).byteLength);
      expect((await fixture.request(exact, '/publication-times')).status).toBe(503);
      expect(calls).toBe(1);
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('keeps npm metadata and deps.dev release records separate', async () => {
    const calls: string[] = [];
    const provider = releaseProvider(release);

    const fixture = await openMetadataFixture((request, ...args) => {
      calls.push(new URL(request.url).hostname);

      return new URL(request.url).hostname === 'registry.npmjs.org' ? npmMetadata(request) : provider(request, ...args);
    });

    try {
      expect((await fixture.request(pair(), '/publication-times')).status).toBe(200);
      expect((await fixture.request()).status).toBe(200);
      expect((await fixture.request(pair(), '/publication-times')).status).toBe(200);
      expect(calls).toEqual(['api.deps.dev', 'api.deps.dev', 'registry.npmjs.org']);
      expect(await (await fixture.storage()).exec('SELECT key FROM evidence_records')).toHaveLength(3);
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('fails closed when SQLite refuses a release record write', async () => {
    let calls = 0;

    const fixture = await openMetadataFixture(
      releaseProvider((packageName, version) => {
        calls++;

        return release(packageName, version);
      }),
    );

    const exact = pair('1.0.0', '1.0.0');

    try {
      const storage = await fixture.storage();
      await storage.exec(
        "CREATE TRIGGER refuse_publication_write BEFORE INSERT ON evidence_records BEGIN SELECT RAISE(ABORT, 'private storage marker'); END",
      );
      const response = await fixture.request(exact, '/publication-times');
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain('private storage marker');
      expect(await storage.exec('SELECT key FROM evidence_records')).toHaveLength(0);
      await storage.exec('DROP TRIGGER refuse_publication_write');
      expect((await fixture.request(exact, '/publication-times')).status).toBe(200);
      expect(calls).toBe(2);
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('bounds publication misses independently of measurements and releases capacity after completion', async () => {
    const entered = Promise.withResolvers<void>();
    const releaseResponse = Promise.withResolvers<void>();
    let calls = 0;

    const provider = releaseProvider(async (packageName, version) => {
      calls++;

      if (calls === 4) entered.resolve();
      await releaseResponse.promise;

      return release(packageName, version);
    });

    const fixture = await openMetadataFixture((request, ...args) =>
      new URL(request.url).hostname === 'registry.npmjs.org' ? npmMetadata(request) : provider(request, ...args),
    );

    const held: Promise<Response>[] = [];

    try {
      held.push(fixture.request(pair(), '/publication-times'));
      held.push(fixture.request(pair('1.0.0', '2.0.0', '@scope/other'), '/publication-times'));
      await entered.promise;
      const next = pair('1.0.0', '2.0.0', '@scope/third');
      const refused = await fixture.request(next, '/publication-times');
      expect(refused.status).toBe(503);
      expect(refused.headers.get('retry-after')).toBe('1');
      expect(calls).toBe(4);

      const measurement = await fixture.request(pair(), '/measurements');
      expect(measurement.status).toBe(200);
      expect(await measurement.json()).toMatchObject({ packageName: name });

      releaseResponse.resolve();
      expect((await Promise.all(held)).map((response) => response.status)).toEqual([200, 200]);
      const retried = await fixture.request(next, '/publication-times');
      expect(retried.status).toBe(200);
      expect(await retried.json()).toMatchObject({ to: available('2.0.0') });
      expect(calls).toBe(6);
    } finally {
      releaseResponse.resolve();
      await Promise.allSettled(held);
      await fixture.dispose();
    }
  }, 120_000);

  it('does not let coalesced publication requests exhaust measurement request capacity', async () => {
    const entered = Promise.withResolvers<void>();
    const releaseResponse = Promise.withResolvers<void>();

    const provider = releaseProvider(async (packageName, version) => {
      entered.resolve();
      await releaseResponse.promise;

      return release(packageName, version);
    });

    const fixture = await openMetadataFixture((request, ...args) =>
      new URL(request.url).hostname === 'registry.npmjs.org' ? npmMetadata(request) : provider(request, ...args),
    );

    const held: Promise<Response>[] = [];
    const exact = pair('1.0.0', '1.0.0');

    try {
      held.push(fixture.request(exact, '/publication-times'));
      await entered.promise;

      for (let index = 1; index < 16; index++) held.push(fixture.request(exact, '/publication-times'));
      await fixture.waitForCacheEntries(16);

      const measurement = await fixture.request(pair(), '/measurements');
      expect(measurement.status).toBe(200);
      expect(await measurement.json()).toMatchObject({ packageName: name });
      releaseResponse.resolve();
      expect((await Promise.all(held)).map((response) => response.status)).toEqual(Array(16).fill(200));
    } finally {
      releaseResponse.resolve();
      await Promise.allSettled(held);
      await fixture.dispose();
    }
  }, 120_000);
});
