import { Response } from 'miniflare';
import { describe, expect, it } from 'vitest';

import { openMetadataFixture } from './test/metadata.harness';

const name = '@scope/example';

const pair = (from = '1.0.0', to = '2.0.0') => ({ packageName: name, from, to });

const document = (time: Record<string, string>) => ({
  name,
  versions: { '1.0.0': {}, '2.0.0': {}, '3.0.0-beta.1+build': {} },
  time,
});

const complete = {
  '1.0.0': '2020-01-01T00:00:00.000Z',
  '2.0.0': '2021-01-01T00:00:00.000Z',
  '3.0.0-beta.1+build': '2022-01-01T00:00:00.000Z',
};

describe('publication times in the production evidence object', () => {
  it('persists a complete index across restarts and refreshes at expiry', async () => {
    let calls = 0;

    const fixture = await openMetadataFixture(async () => {
      calls++;

      return Response.json(document(complete));
    });

    try {
      const before = Date.now();
      const result = await fixture.request(pair(), '/publication-times');
      expect(await result.json()).toEqual({
        packageName: name,
        from: { version: '1.0.0', status: 'available', publishedAt: complete['1.0.0'] },
        to: { version: '2.0.0', status: 'available', publishedAt: complete['2.0.0'] },
      });
      const rows = await (await fixture.storage()).exec('SELECT key, expires_at FROM evidence_records');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.key).toBe(`package-publication-times-v1:${name}`);
      expect(rows[0]?.expires_at).toBeGreaterThanOrEqual(before + 1_800_000);
      await fixture.restart();
      expect(await (await fixture.request(pair('2.0.0', '2.0.0'), '/publication-times')).json()).toEqual({
        packageName: name,
        from: { version: '2.0.0', status: 'available', publishedAt: complete['2.0.0'] },
        to: { version: '2.0.0', status: 'available', publishedAt: complete['2.0.0'] },
      });
      expect(
        await (await fixture.request(pair('3.0.0-beta.1+build', '1.0.0'), '/publication-times')).json(),
      ).toMatchObject({
        from: { version: '3.0.0-beta.1+build', publishedAt: complete['3.0.0-beta.1+build'] },
        to: { version: '1.0.0', publishedAt: complete['1.0.0'] },
      });
      expect(calls).toBe(1);
      await (await fixture.storage()).exec('UPDATE evidence_records SET expires_at = ?', Date.now());
      expect((await fixture.request(pair(), '/publication-times')).status).toBe(200);
      expect(calls).toBe(2);
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('coalesces different pairs, then refreshes partial and failed loads', async () => {
    let calls = 0;
    const { promise: started, resolve: enter } = Promise.withResolvers<void>();
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();

    const fixture = await openMetadataFixture(async () => {
      calls++;

      if (calls === 1) {
        enter();
        await gate;

        return Response.json(document({ '1.0.0': complete['1.0.0'] }));
      }

      if (calls === 2) return new Response('private marker', { status: 503 });

      return Response.json(document(complete));
    });

    try {
      const first = fixture.request(pair(), '/publication-times');
      await started;
      const second = fixture.request(pair('3.0.0-beta.1+build', '1.0.0'), '/publication-times');
      await fixture.waitForCacheEntries(2);
      release();
      expect(await (await first).json()).toMatchObject({
        from: { status: 'available' },
        to: { status: 'unavailable' },
      });
      expect(await (await second).json()).toMatchObject({
        from: { status: 'unavailable' },
        to: { status: 'available' },
      });
      expect(calls).toBe(1);
      expect(await (await fixture.storage()).exec('SELECT key FROM evidence_records')).toHaveLength(0);
      const failure = await fixture.request(pair(), '/publication-times');
      expect(failure.status).toBe(503);
      expect(await failure.text()).not.toContain('private marker');
      expect(await (await fixture.request(pair(), '/publication-times')).json()).toMatchObject({
        to: { status: 'available', publishedAt: complete['2.0.0'] },
      });
      expect(calls).toBe(3);
    } finally {
      release();
      await fixture.dispose();
    }
  }, 120_000);

  it('rejects selectors and corrupt storage without fetching another tier', async () => {
    let calls = 0;

    const fixture = await openMetadataFixture(async () => {
      calls++;

      return Response.json(document(complete));
    });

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
      expect((await fixture.request(pair(), '/publication-times')).status).toBe(200);

      const invalid = JSON.stringify({
        packageName: name,
        status: 'unavailable',
        publishedAtByVersion: { '1.0.0': complete['1.0.0'] },
      });

      const storage = await fixture.storage();
      await storage.exec('UPDATE evidence_chunks SET payload = ?', invalid);
      await storage.exec('UPDATE evidence_records SET byte_length = ?', new TextEncoder().encode(invalid).byteLength);
      expect((await fixture.request(pair(), '/publication-times')).status).toBe(503);
      expect(calls).toBe(1);
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('keeps metadata and publication indexes separate', async () => {
    let calls = 0;

    const fixture = await openMetadataFixture(async (request) => {
      calls++;

      if (request.headers.get('accept') === 'application/json') return Response.json(document(complete));

      return Response.json({
        name,
        modified: '2026-10-01',
        'dist-tags': {},
        versions: {
          '1.0.0': {
            name,
            version: '1.0.0',
            dist: { tarball: 'https://registry.npmjs.org/example.tgz', shasum: 'abc' },
          },
        },
      });
    });

    try {
      expect((await fixture.request(pair(), '/publication-times')).status).toBe(200);
      expect((await fixture.request()).status).toBe(200);
      expect((await fixture.request(pair(), '/publication-times')).status).toBe(200);
      expect(calls).toBe(2);
      expect(await (await fixture.storage()).exec('SELECT key FROM evidence_records')).toHaveLength(2);
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('fails closed when SQLite refuses a complete index write', async () => {
    let calls = 0;

    const fixture = await openMetadataFixture(async () => {
      calls++;

      return Response.json(document(calls === 1 ? {} : complete));
    });

    try {
      expect((await fixture.request(pair(), '/publication-times')).status).toBe(200);
      const storage = await fixture.storage();
      await storage.exec(
        "CREATE TRIGGER refuse_publication_write BEFORE INSERT ON evidence_records BEGIN SELECT RAISE(ABORT, 'private storage marker'); END",
      );
      const response = await fixture.request(pair(), '/publication-times');
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain('private storage marker');
      expect(calls).toBe(2);
      expect(await storage.exec('SELECT key FROM evidence_records')).toHaveLength(0);
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('bounds publication misses independently of measurements and releases capacity after completion', async () => {
    const firstEntered = Promise.withResolvers<void>();
    const secondEntered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held: Promise<Response>[] = [];
    let publicationCalls = 0;

    const fixture = await openMetadataFixture(async (request) => {
      const url = new URL(request.url);

      if (
        url.hostname === 'registry.npmjs.org' &&
        !url.pathname.slice(1).includes('/') &&
        !url.pathname.endsWith('.tgz')
      ) {
        publicationCalls++;

        if (publicationCalls === 1) firstEntered.resolve();

        if (publicationCalls === 2) secondEntered.resolve();
        await release.promise;

        return Response.json({ ...document(complete), name: decodeURIComponent(url.pathname.slice(1)) });
      }

      if (url.hostname === 'registry.npmjs.org' && !url.pathname.endsWith('.tgz')) {
        const version = url.pathname.split('/').at(-1);

        return Response.json({
          name,
          version,
          dist: { tarball: 'https://registry.npmjs.org/example.tgz', shasum: 'abc' },
        });
      }

      return new Response('fixture provider unavailable', { status: 503 });
    });

    try {
      held.push(fixture.request(pair(), '/publication-times'));
      await firstEntered.promise;
      held.push(fixture.request({ ...pair(), packageName: '@scope/other' }, '/publication-times'));
      await secondEntered.promise;

      const refused = await fixture.request({ ...pair(), packageName: '@scope/third' }, '/publication-times');
      expect(refused.status).toBe(503);
      expect(refused.headers.get('retry-after')).toBe('1');
      expect(publicationCalls).toBe(2);

      const measurement = await fixture.request(pair(), '/measurements');
      expect(measurement.status).toBe(200);
      expect(await measurement.json()).toMatchObject({ packageName: name });

      release.resolve();
      expect((await Promise.all(held)).map((response) => response.status)).toEqual([200, 200]);
      const retried = await fixture.request({ ...pair(), packageName: '@scope/third' }, '/publication-times');
      expect(retried.status).toBe(200);
      expect(await retried.json()).toMatchObject({ to: { status: 'available', publishedAt: complete['2.0.0'] } });
      expect(publicationCalls).toBe(3);
    } finally {
      release.resolve();
      await Promise.allSettled(held);
      await fixture.dispose();
    }
  }, 120_000);

  it('does not let coalesced publication requests exhaust measurement request capacity', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held: Promise<Response>[] = [];

    const fixture = await openMetadataFixture(async (request) => {
      const url = new URL(request.url);

      if (
        url.hostname === 'registry.npmjs.org' &&
        !url.pathname.slice(1).includes('/') &&
        !url.pathname.endsWith('.tgz')
      ) {
        entered.resolve();
        await release.promise;

        return Response.json(document(complete));
      }

      if (url.hostname === 'registry.npmjs.org' && !url.pathname.endsWith('.tgz')) {
        return Response.json({
          name,
          version: url.pathname.split('/').at(-1),
          dist: { tarball: 'https://registry.npmjs.org/example.tgz', shasum: 'abc' },
        });
      }

      return new Response('fixture provider unavailable', { status: 503 });
    });

    try {
      held.push(fixture.request(pair(), '/publication-times'));
      await entered.promise;

      for (let index = 1; index < 16; index++) held.push(fixture.request(pair(), '/publication-times'));
      await fixture.waitForCacheEntries(16);

      const measurement = await fixture.request(pair(), '/measurements');
      expect(measurement.status).toBe(200);
      expect(await measurement.json()).toMatchObject({ packageName: name });
      release.resolve();
      expect((await Promise.all(held)).map((response) => response.status)).toEqual(Array(16).fill(200));
    } finally {
      release.resolve();
      await Promise.allSettled(held);
      await fixture.dispose();
    }
  }, 120_000);
});
