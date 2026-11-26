import { QueryClient } from '@tanstack/vue-query';
import { Match } from 'effect';
import type { NitroFetchRequest } from 'nitropack/types';
import { describe, expect, it, vi } from 'vitest';
import { toValue } from 'vue';

import type { PackageMeasurementsResponse } from '#shared/comparison/comparison.defs';
import {
  EVIDENCE_CACHE_ONLY_HEADER,
  EVIDENCE_CACHE_ONLY_VALUE,
} from '#shared/comparison/evidence/packageEvidence.defs';

import { declarationsFixture, measurementsFixture } from './comparisonQueryFixtures.harness';
import { packageComparisonQueryOptions } from './packageComparisonQueryOptions';
import { packageMeasurementsQueryOptions, prefetchPackageMeasurements } from './packageMeasurementsQueryOptions';

const unusedFetch = <T, R extends NitroFetchRequest>(_url: R): Promise<T> => Promise.reject(new Error('not called'));

describe('measurement query boundary', () => {
  it.each([false, true])('caches a decoded measurement result, including partial uncertainty: %s', async (partial) => {
    const client = new QueryClient();
    const valid = measurementsFixture(partial);
    const request: typeof unusedFetch = vi.fn().mockResolvedValue(valid);
    const options = packageMeasurementsQueryOptions(request, ' @scope/pkg ', ' 1.0.0 ', ' 2.0.0 ');

    try {
      await expect(client.fetchQuery(options)).resolves.toEqual(valid);
      expect(client.getQueryState(toValue(options.queryKey))?.status).toBe('success');
      const cached = client.getQueryData<PackageMeasurementsResponse>(toValue(options.queryKey));
      expect(cached?.comparison.advisories.status).toBe(partial ? 'unavailable' : 'available');
      expect(cached?.from.bundleSize.size).toBe(partial ? null : 100);
    } finally {
      client.clear();
    }
  });

  it.each(['root', 'from.tarball', 'to.tarball', 'nested-scalar'])(
    'rejects malformed successful data at %s without caching private fields',
    async (location) => {
      const client = new QueryClient();
      const response = measurementsFixture();

      const invalid = Match.value(location).pipe(
        Match.when('root', () => ({ ...response, privateInventory: 'PRIVATE_PAYLOAD' })),
        Match.when('from.tarball', () => ({
          ...response,
          from: { ...response.from, tarball: { ...response.from.tarball, files: ['PRIVATE_PAYLOAD'] } },
        })),
        Match.when('to.tarball', () => ({
          ...response,
          to: { ...response.to, tarball: { ...response.to.tarball, changelogs: ['PRIVATE_PAYLOAD'] } },
        })),
        Match.orElse(() => ({
          ...response,
          from: { ...response.from, tarball: { ...response.from.tarball, fileCount: 'PRIVATE_PAYLOAD' } },
        })),
      );

      const request: typeof unusedFetch = vi.fn().mockResolvedValue(invalid);
      const options = packageMeasurementsQueryOptions(request, '@scope/pkg', '1.0.0', '2.0.0');

      try {
        await expect(client.fetchQuery(options)).rejects.toThrow('Invalid package measurements response');
        expect(client.getQueryData(toValue(options.queryKey))).toBeUndefined();
        expect(client.getQueryState(toValue(options.queryKey))?.status).toBe('error');
        expect(JSON.stringify(client.getQueryState(toValue(options.queryKey))?.error)).not.toContain('PRIVATE_PAYLOAD');
      } finally {
        client.clear();
      }
    },
  );

  it.each([429, 503])('keeps declarations usable independently of a measurement %s failure', async (statusCode) => {
    const client = new QueryClient();
    const failure = Object.assign(new Error('Unavailable'), { statusCode });
    const declarationsRequest: typeof unusedFetch = vi.fn().mockResolvedValue(declarationsFixture());
    const measurementsRequest: typeof unusedFetch = vi.fn().mockRejectedValue(failure);
    const declarations = packageComparisonQueryOptions(declarationsRequest, '@scope/pkg', '1.0.0', '2.0.0');
    const measurements = packageMeasurementsQueryOptions(measurementsRequest, '@scope/pkg', '1.0.0', '2.0.0');

    try {
      await client.fetchQuery(declarations);
      await expect(client.fetchQuery(measurements)).rejects.toBe(failure);
      expect(client.getQueryState(toValue(declarations.queryKey))?.status).toBe('success');
      expect(client.getQueryData(toValue(declarations.queryKey))).toEqual(declarationsFixture());
      expect(client.getQueryData(toValue(measurements.queryKey))).toBeUndefined();
    } finally {
      client.clear();
    }
  });

  it('removes a malformed SSR prefetch so a later valid client request can recover', async () => {
    const client = new QueryClient();
    const response = measurementsFixture();

    const request: typeof unusedFetch = vi
      .fn()
      .mockResolvedValueOnce({ ...response, privateInventory: 'PRIVATE_PAYLOAD' })
      .mockResolvedValue(response);

    const options = packageMeasurementsQueryOptions(request, '@scope/pkg', '1.0.0', '2.0.0');

    try {
      await expect(prefetchPackageMeasurements(request, client, '@scope/pkg', '1.0.0', '2.0.0')).resolves.toBe(false);
      expect(client.getQueryState(toValue(options.queryKey))).toBeUndefined();
      await expect(client.fetchQuery(options)).resolves.toEqual(response);
      expect(client.getQueryState(toValue(options.queryKey))?.status).toBe('success');
    } finally {
      client.clear();
    }
  });

  it('leaves a cold SSR measurement pending and recovers through the ordinary browser query', async () => {
    const client = new QueryClient();
    const response = measurementsFixture();

    const coldFetch: typeof unusedFetch = vi.fn().mockResolvedValue(undefined);
    const browserFetch: typeof unusedFetch = vi.fn().mockResolvedValue(response);

    const request: typeof unusedFetch = <T, R extends NitroFetchRequest>(
      url: R,
      options?: { headers?: HeadersInit },
    ): Promise<T> =>
      new Headers(options?.headers).get(EVIDENCE_CACHE_ONLY_HEADER) === EVIDENCE_CACHE_ONLY_VALUE
        ? coldFetch<T, R>(url)
        : browserFetch<T, R>(url);

    const options = packageMeasurementsQueryOptions(request, '@scope/pkg', '1.0.0', '2.0.0');

    try {
      await expect(prefetchPackageMeasurements(request, client, '@scope/pkg', '1.0.0', '2.0.0')).resolves.toBe(false);
      expect(client.getQueryState(toValue(options.queryKey))).toBeUndefined();
      await expect(client.fetchQuery(options)).resolves.toEqual(response);
      expect(client.getQueryState(toValue(options.queryKey))?.status).toBe('success');
    } finally {
      client.clear();
    }
  });
});
