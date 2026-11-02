import { Response } from 'miniflare';
import { describe, expect, it } from 'vitest';

import type { EvidenceRequest } from './index';
import { openMetadataFixture } from './test/metadata.harness';

describe('production collection admission in workerd', () => {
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
