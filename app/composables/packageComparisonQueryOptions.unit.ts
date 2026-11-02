import { setTimeout } from 'node:timers/promises';

import { QueryClient } from '@tanstack/vue-query';
import type { NitroFetchOptions, NitroFetchRequest } from 'nitropack/types';
import { describe, expect, it, vi } from 'vitest';
import { toValue } from 'vue';

import { declarationsFixture } from './comparisonQueryFixtures.harness';
import { packageComparisonQueryOptions } from './packageComparisonQueryOptions';

const unusedFetch = <T, R extends NitroFetchRequest>(_url: R): Promise<T> => Promise.reject(new Error('not called'));

const options = (request: typeof unusedFetch, from = '1.0.0') =>
  packageComparisonQueryOptions(request, ' @scope/pkg ', from, ' 2.0.0 ');

describe('declaration query boundary', () => {
  it('caches decoded declarations with absent, empty, null and ordered exports intact', async () => {
    const client = new QueryClient();
    const valid = declarationsFixture();
    const request: typeof unusedFetch = vi.fn().mockResolvedValue(valid);

    try {
      const decoded = await client.fetchQuery(options(request, ' 1.0.0 '));
      expect(decoded).toEqual(valid);
      expect(Object.hasOwn(decoded.from, 'description')).toBe(false);
      expect(decoded.to.description).toBe('');
      expect(decoded.comparison.node.from).toBeNull();
      expect(Object.keys(decoded.comparison.exports.to ?? {})).toEqual(['import', 'default']);
      await client.fetchQuery(options(request));
      expect(request).toHaveBeenCalledTimes(1);
      await client.fetchQuery(options(request, '0.9.0'));
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      client.clear();
    }
  });

  it('rejects malformed success without replacing previously usable cached declarations', async () => {
    const client = new QueryClient();
    const valid = declarationsFixture();

    const request = vi
      .fn()
      .mockResolvedValueOnce(valid)
      .mockResolvedValue({ ...valid, comparison: { node: 'PRIVATE_PAYLOAD' } });

    const query = options(request);

    try {
      await client.fetchQuery(query);
      await client.invalidateQueries({ queryKey: query.queryKey });
      await expect(client.fetchQuery(query)).rejects.toThrow('Invalid package declarations response');
      expect(client.getQueryData(toValue(query.queryKey))).toEqual(valid);
      expect(client.getQueryState(toValue(query.queryKey))?.status).toBe('error');
      expect(JSON.stringify(client.getQueryState(toValue(query.queryKey))?.error)).not.toContain('PRIVATE_PAYLOAD');
    } finally {
      client.clear();
    }
  });

  it.each([429, 503])('preserves the original %s rejection for SSR admission and recovery', async (statusCode) => {
    const client = new QueryClient();
    const failure = Object.assign(new Error('Unavailable'), { statusCode });
    const request: typeof unusedFetch = vi.fn().mockRejectedValue(failure);

    try {
      await expect(client.fetchQuery(options(request))).rejects.toBe(failure);
    } finally {
      client.clear();
    }
  });

  it('aborts the old identity and discards its late data without disturbing a new comparison', async () => {
    const client = new QueryClient();
    const pending = Promise.withResolvers<unknown>();
    let signal: AbortSignal | undefined;

    const request: typeof unusedFetch = vi
      .fn()
      .mockImplementationOnce((_url: string, init: NitroFetchOptions<string>) => {
        signal = init.signal ?? undefined;

        return pending.promise;
      })
      .mockResolvedValue(declarationsFixture());

    const old = options(request, '0.9.0');
    const current = options(request);
    const result = client.fetchQuery(old).catch((cause: unknown) => cause);

    try {
      await vi.waitFor(() => expect(signal).toBeDefined());
      await client.cancelQueries({ queryKey: old.queryKey });
      expect(signal?.aborted).toBe(true);
      await client.fetchQuery(current);
      pending.resolve({ ...declarationsFixture(), packageName: 'late-old' });
      await result;
      await setTimeout(0);
      expect(client.getQueryData(toValue(old.queryKey))).toBeUndefined();
      expect(client.getQueryData(toValue(current.queryKey))).toEqual(declarationsFixture());
    } finally {
      client.clear();
    }
  });
});
