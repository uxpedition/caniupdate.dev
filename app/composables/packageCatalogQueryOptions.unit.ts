import { setTimeout } from 'node:timers/promises';

import { QueryClient } from '@tanstack/vue-query';
import type { NitroFetchRequest } from 'nitropack/types';
import { describe, expect, it, vi } from 'vitest';
import { toValue } from 'vue';

import { packageMetadataQueryOptions } from './packageMetadataQueryOptions';
import { packageSearchQueryOptions } from './packageSearchQueryOptions';

const unusedFetch = <T, R extends NitroFetchRequest>(_url: R): Promise<T> => Promise.reject(new Error('not called'));

const metadata = { name: '@scope/pkg', modified: '', distTags: { latest: '1.0.0' }, versions: ['2.0.0', '1.0.0'] };

const search = { data: [{ name: '@scope/pkg', version: '1.0.0', description: '' }], total: 1, time: '' };

// Each adapter preserves its factory's generic QueryClient contract rather than widening its query options.
const catalogs = [
  {
    name: 'metadata',
    valid: metadata,
    malformed: { ...metadata, versions: [42] },
    fetch: (client: QueryClient, request: typeof unusedFetch, term: string) =>
      client.fetchQuery(packageMetadataQueryOptions(request, term)),
    key: (term: string) => toValue(packageMetadataQueryOptions(unusedFetch, term).queryKey),
  },
  {
    name: 'search',
    valid: search,
    malformed: { ...search, data: [{ name: 'PRIVATE_PAYLOAD', version: 42 }] },
    fetch: (client: QueryClient, request: typeof unusedFetch, term: string) =>
      client.fetchQuery(packageSearchQueryOptions(request, term)),
    key: (term: string) => toValue(packageSearchQueryOptions(unusedFetch, term).queryKey),
  },
];

describe.each(catalogs)('$name query boundary', (catalog) => {
  it('rejects malformed successful data before it becomes cache data', async () => {
    const client = new QueryClient();
    const request: typeof unusedFetch = vi.fn().mockResolvedValue(catalog.malformed);
    const key = catalog.key('@scope/pkg');

    try {
      await expect(catalog.fetch(client, request, ' @scope/pkg ')).rejects.toThrow();
      expect(client.getQueryState(key)?.status).toBe('error');
      expect(client.getQueryData(key)).toBeUndefined();
    } finally {
      client.clear();
    }
  });

  it('keeps decoded values fresh for the same normalized key but fetches a changed key', async () => {
    const client = new QueryClient();
    const request: typeof unusedFetch = vi.fn().mockResolvedValue(catalog.valid);

    try {
      await expect(catalog.fetch(client, request, ' @scope/pkg ')).resolves.toEqual(catalog.valid);
      await expect(catalog.fetch(client, request, '@scope/pkg')).resolves.toEqual(catalog.valid);
      expect(request).toHaveBeenCalledTimes(1);
      await catalog.fetch(client, request, 'another');
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      client.clear();
    }
  });

  it.each([429, 503])('preserves the original sanitized %s rejection', async (statusCode) => {
    const client = new QueryClient();
    const failure = Object.assign(new Error('Unavailable'), { statusCode });
    const request: typeof unusedFetch = vi.fn().mockRejectedValue(failure);

    try {
      await expect(catalog.fetch(client, request, '@scope/pkg')).rejects.toBe(failure);
    } finally {
      client.clear();
    }
  });

  it('does not let a late completion repopulate an explicitly cancelled query', async () => {
    const client = new QueryClient();
    const pending = Promise.withResolvers<unknown>();
    const request: typeof unusedFetch = vi.fn().mockReturnValue(pending.promise);
    const result = catalog.fetch(client, request, '@scope/pkg').catch((cause: unknown) => cause);
    const key = catalog.key('@scope/pkg');

    try {
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      await client.cancelQueries({ queryKey: key });
      pending.resolve(catalog.valid);
      await result;
      await setTimeout(0);
      expect(client.getQueryData(key)).toBeUndefined();
      expect(client.getQueryState(key)?.fetchStatus).toBe('idle');
    } finally {
      client.clear();
    }
  });
});
