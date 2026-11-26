import { QueryClient, QueryObserver } from '@tanstack/vue-query';
import type { NitroFetchRequest } from 'nitropack/types';
import { describe, expect, it, vi } from 'vitest';
import { ref, toValue } from 'vue';

import { packagePublicationTimesQueryOptions } from './packagePublicationTimesQueryOptions';

const unusedFetch = <T, R extends NitroFetchRequest>(_url: R): Promise<T> => Promise.reject(new Error('not called'));

const dates = (from = '1.0.0', to = '2.0.0') => ({
  packageName: '@scope/pkg',
  from: { version: from, status: 'unavailable' },
  to: { version: to, status: 'available', publishedAt: '2020-02-29T00:00:00.000Z' },
});

const options = (request: typeof unusedFetch, from = '1.0.0', to = '2.0.0') =>
  packagePublicationTimesQueryOptions(request, '@scope/pkg', from, to);

const invalidResponses = [
  { ...dates(), packageName: 'another-package' },
  { ...dates(), from: { version: '0.9.0', status: 'unavailable' } },
  { ...dates(), to: { ...dates().to, version: '3.0.0' } },
  { ...dates(), to: { ...dates().to, publishedAt: '2020-02-30T00:00:00.000Z' } },
  { ...dates(), to: { ...dates().to, publishedAt: '2020-02-29T01:00:00.000+01:00' } },
  { ...dates(), publishedAtByVersion: { '1.0.0': 'PRIVATE_INDEX' } },
  { ...dates(), from: { ...dates().from, publishedAt: '2020-02-29T00:00:00.000Z' } },
];

describe('publication-time query boundary', () => {
  it('keeps a genuine date available when the other release has no date', async () => {
    const client = new QueryClient();
    const request: typeof unusedFetch = vi.fn().mockResolvedValue(dates());

    try {
      const result = await client.fetchQuery(options(request));
      expect(result.from.status).toBe('unavailable');
      expect(Object.hasOwn(result.from, 'publishedAt')).toBe(false);
      expect(result.to).toEqual({ version: '2.0.0', status: 'available', publishedAt: '2020-02-29T00:00:00.000Z' });
    } finally {
      client.clear();
    }
  });

  it.each(invalidResponses)(
    'rejects invalid or unrelated dates without replacing usable cached evidence',
    async (invalid) => {
      const client = new QueryClient();
      const request: typeof unusedFetch = vi.fn().mockResolvedValueOnce(dates()).mockResolvedValue(invalid);
      const query = options(request);

      try {
        await client.fetchQuery(query);
        await client.invalidateQueries({ queryKey: query.queryKey });
        await expect(client.fetchQuery(query)).rejects.toThrow('Invalid package publication times response');
        expect(client.getQueryData(toValue(query.queryKey))).toEqual(dates());
        expect(JSON.stringify(client.getQueryState(toValue(query.queryKey))?.error)).not.toContain('PRIVATE_INDEX');
      } finally {
        client.clear();
      }
    },
  );

  it.each([
    ['2.0.0', '1.0.0'],
    ['2.0.0', '2.0.0'],
  ])('accepts the requested direction %s to %s without inventing an order', async (from, to) => {
    const client = new QueryClient();
    const request: typeof unusedFetch = vi.fn().mockResolvedValue(dates(from, to));

    try {
      const result = await client.fetchQuery(options(request, from, to));
      expect(result.from.version).toBe(from);
      expect(result.to.version).toBe(to);
      expect(result.from.status).toBe('unavailable');
    } finally {
      client.clear();
    }
  });

  it('validates a delayed response against its captured identity rather than the current route', async () => {
    const client = new QueryClient();
    const from = ref('1.0.0');
    const pending = Promise.withResolvers<unknown>();
    let requested = false;

    const request: typeof unusedFetch = vi
      .fn()
      .mockImplementationOnce(() => {
        requested = true;

        return pending.promise;
      })
      .mockResolvedValue(dates('1.5.0'));

    const query = packagePublicationTimesQueryOptions(request, '@scope/pkg', from, '2.0.0');
    const oldKey = toValue(query.queryKey);
    const oldResult = client.fetchQuery(query);

    try {
      await vi.waitFor(() => expect(requested).toBe(true));
      from.value = '1.5.0';
      await client.fetchQuery(query);
      pending.resolve(dates());
      expect((await oldResult).from.version).toBe('1.0.0');
      expect(client.getQueryData(toValue(query.queryKey))).toEqual(dates('1.5.0'));
      expect(client.getQueryData(oldKey)).toEqual(dates());
    } finally {
      pending.resolve(dates());
      client.clear();
    }
  });

  it.each(['failure', 'partial'] as const)('fetches again on reopening after %s', async (initial) => {
    const client = new QueryClient();
    const request: typeof unusedFetch = vi.fn();
    const mock = vi.mocked(request);

    if (initial === 'failure') mock.mockRejectedValueOnce(new Error('Unavailable'));
    else mock.mockResolvedValueOnce(dates());

    const complete = {
      ...dates(),
      from: { version: '1.0.0', status: 'available', publishedAt: '2020-01-01T00:00:00.000Z' },
    };

    mock.mockResolvedValue(complete);
    const query = options(request);
    const observerOptions = { ...query, queryKey: toValue(query.queryKey), enabled: true };

    try {
      const first = new QueryObserver(client, observerOptions);
      const unsubscribe = first.subscribe(() => {});
      await vi.waitFor(() => expect(first.getCurrentResult().fetchStatus).toBe('idle'));
      expect(first.getCurrentResult().data).toEqual(initial === 'partial' ? dates() : undefined);
      unsubscribe();

      const reopened = new QueryObserver(client, observerOptions);
      const unsubscribeReopened = reopened.subscribe(() => {});
      await vi.waitFor(() => expect(reopened.getCurrentResult().data).toEqual(complete));
      expect(mock).toHaveBeenCalledTimes(2);
      unsubscribeReopened();
    } finally {
      client.clear();
    }
  });
});
