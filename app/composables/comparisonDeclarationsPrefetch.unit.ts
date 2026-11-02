import { QueryClient } from '@tanstack/vue-query';
import type { NitroFetchRequest } from 'nitropack/types';
import { describe, expect, it, vi } from 'vitest';
import { toValue } from 'vue';

import { prefetchDeclarations } from './comparisonDeclarationsPrefetch';
import { declarationsFixture } from './comparisonQueryFixtures.harness';
import { packageComparisonQueryOptions } from './packageComparisonQueryOptions';

describe('declaration SSR status and recovery', () => {
  it.each([400, 404, 429, 503, undefined])('preserves the failure boundary for status %s', async (statusCode) => {
    const client = new QueryClient();

    const requestFetch = <T, R extends NitroFetchRequest>(_url: R): Promise<T> =>
      Promise.reject(Object.assign(new Error('private-provider-marker'), { statusCode }));

    const options = packageComparisonQueryOptions(requestFetch, 'minimist', '1.0.0', '2.0.0');

    const failureStatus = await prefetchDeclarations(client, options);

    expect(failureStatus).toBe(statusCode === 400 || statusCode === 404 || statusCode === 429 ? statusCode : 503);
    expect(client.getQueryState(toValue(options.queryKey))).toBeUndefined();
    client.clear();
  });

  it('keeps a successful declaration response at 200 and available for hydration', async () => {
    const client = new QueryClient();

    const declarations = declarationsFixture();
    const requestFetch = vi.fn().mockResolvedValue(declarations);
    const options = packageComparisonQueryOptions(requestFetch, '@scope/pkg', '1.0.0', '2.0.0');

    const failureStatus = await prefetchDeclarations(client, options);

    expect(failureStatus).toBeUndefined();
    expect(client.getQueryData(toValue(options.queryKey))).toEqual(declarations);
    client.clear();
  });

  it('removes malformed successful declarations rather than hydrating invalid data', async () => {
    const client = new QueryClient();
    const requestFetch = vi.fn().mockResolvedValue({ ...declarationsFixture(), comparison: null });
    const options = packageComparisonQueryOptions(requestFetch, '@scope/pkg', '1.0.0', '2.0.0');

    try {
      await expect(prefetchDeclarations(client, options)).resolves.toBe(503);
      expect(client.getQueryState(toValue(options.queryKey))).toBeUndefined();
    } finally {
      client.clear();
    }
  });
});
