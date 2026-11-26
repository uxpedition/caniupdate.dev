import { QueryClient } from '@tanstack/vue-query';
import { mockEvent } from 'h3';
import type { H3Event } from 'h3';
import type { H3Event$Fetch } from 'nitropack/types';
import { describe, expect, it, vi } from 'vitest';

import type { StoredBriefingResult } from '#shared/comparison/briefing/storedBriefing.defs';

import { prefetchStoredComparison, readStoredComparisonBriefing } from './comparisonSsrPrefetch';
import { packageBriefingQueryKey } from './packageBriefingQueryOptions';

const PACKAGE = 'minimist';

const FROM = '1.0.0';

const TO = '2.0.0';

const storedSuccess: StoredBriefingResult = {
  status: 'available',
  packageName: PACKAGE,
  from: FROM,
  to: TO,
  briefing: {
    status: 'available',
    model: 'test-model',
    bullets: [{ kind: 'change', basis: 'fact', text: 'The package changed.', evidenceNumbers: [0] }],
    sources: [{ number: 0, id: 'release', kind: 'fact', label: 'Release notes', urls: [], text: 'Evidence.' }],
  },
};

const missing: StoredBriefingResult = { status: 'missing', packageName: PACKAGE, from: FROM, to: TO };

type PrefetchFixture = {
  readonly readStoredBriefing: (signal: AbortSignal) => Promise<StoredBriefingResult>;
  readonly prefetchMeasurements: () => Promise<boolean>;
  readonly hydrateMeasurements: () => void;
  readonly queryClient: QueryClient;
  readonly event: Pick<H3Event, 'context'>;
};

const createPrefetchFixture = (storedResult: StoredBriefingResult | Error, measurementsSucceed = true) => {
  const readStoredBriefing = vi.fn(async (_signal: AbortSignal): Promise<StoredBriefingResult> => {
    if (storedResult instanceof Error) throw storedResult;

    return storedResult;
  });

  const prefetchMeasurements = vi.fn(async () => measurementsSucceed);

  const hydrateMeasurements = vi.fn();

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  const event = mockEvent('http://localhost/minimist/1.0.0...2.0.0');

  return { readStoredBriefing, prefetchMeasurements, hydrateMeasurements, queryClient, event };
};

const runPrefetch = (fixture: PrefetchFixture) =>
  prefetchStoredComparison({
    ...fixture,
    packageName: PACKAGE,
    from: FROM,
    to: TO,
  });

describe('prefetchStoredComparison', () => {
  it('passes the rendering deadline to the stored-result request', async () => {
    const request = vi.fn();

    const fetcher: H3Event$Fetch = (...args) => {
      request(...args);

      return Promise.reject(new Error('Expected request'));
    };

    const signal = new AbortController().signal;

    await expect(readStoredComparisonBriefing(fetcher, PACKAGE, FROM, TO, signal, 123456)).rejects.toThrow(
      'Expected request',
    );
    expect(request).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: { 'x-comparison-ssr-deadline': '123456', 'x-comparison-evidence-cache-only': '1' },
        signal,
      }),
    );
  });

  it('renders without waiting for optional evidence and ignores a late stored result', async () => {
    vi.useFakeTimers();
    const fixture = createPrefetchFixture(storedSuccess);
    fixture.event.context.comparisonIndexable = true;
    const stored = Promise.withResolvers<StoredBriefingResult>();
    const measurements = Promise.withResolvers<boolean>();
    fixture.readStoredBriefing.mockReturnValue(stored.promise);
    fixture.prefetchMeasurements.mockReturnValue(measurements.promise);

    try {
      const rendering = runPrefetch(fixture);
      await vi.advanceTimersByTimeAsync(100);
      await rendering;
      expect(fixture.queryClient.getQueryData(packageBriefingQueryKey(PACKAGE, FROM, TO))).toBeUndefined();
      expect(fixture.event.context.comparisonHtmlCacheable).toBeUndefined();
      expect(fixture.readStoredBriefing.mock.calls[0]?.[0].aborted).toBe(true);

      stored.resolve(storedSuccess);
      measurements.resolve(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(fixture.queryClient.getQueryData(packageBriefingQueryKey(PACKAGE, FROM, TO))).toBeUndefined();
      expect(fixture.event.context.comparisonHtmlCacheable).toBeUndefined();
      expect(fixture.hydrateMeasurements).not.toHaveBeenCalled();
    } finally {
      fixture.queryClient.clear();
      vi.useRealTimers();
    }
  });

  it('retains a timely briefing when measurements finish after the SSR budget', async () => {
    vi.useFakeTimers();
    const fixture = createPrefetchFixture(storedSuccess);
    const measurements = Promise.withResolvers<boolean>();
    fixture.prefetchMeasurements.mockReturnValue(measurements.promise);

    try {
      const rendering = runPrefetch(fixture);
      await vi.advanceTimersByTimeAsync(100);
      await rendering;
      expect(fixture.queryClient.getQueryData(packageBriefingQueryKey(PACKAGE, FROM, TO))).toMatchObject({
        briefing: storedSuccess.briefing,
      });
      measurements.resolve(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(fixture.event.context.comparisonHtmlCacheable).toBeUndefined();
      expect(fixture.hydrateMeasurements).not.toHaveBeenCalled();
    } finally {
      fixture.queryClient.clear();
      vi.useRealTimers();
    }
  });

  it('retains timely reviewed measurements even when the stored briefing is slow', async () => {
    vi.useFakeTimers();
    const fixture = createPrefetchFixture(storedSuccess);
    fixture.event.context.comparisonIndexable = true;
    const stored = Promise.withResolvers<StoredBriefingResult>();
    fixture.readStoredBriefing.mockReturnValue(stored.promise);

    try {
      const rendering = runPrefetch(fixture);
      await vi.advanceTimersByTimeAsync(100);
      await rendering;
      expect(fixture.hydrateMeasurements).toHaveBeenCalledOnce();
      expect(fixture.event.context.comparisonHtmlCacheable).toBeUndefined();
      stored.resolve(storedSuccess);
      await Promise.resolve();
      expect(fixture.queryClient.getQueryData(packageBriefingQueryKey(PACKAGE, FROM, TO))).toBeUndefined();
    } finally {
      fixture.queryClient.clear();
      vi.useRealTimers();
    }
  });

  it('hydrates a stored success and enables edge caching only after measurements succeed', async () => {
    const fixture = createPrefetchFixture(storedSuccess);

    try {
      await runPrefetch(fixture);

      expect(fixture.queryClient.getQueryData(packageBriefingQueryKey(PACKAGE, FROM, TO))).toEqual({
        packageName: PACKAGE,
        from: FROM,
        to: TO,
        briefing: storedSuccess.briefing,
      });
      expect(fixture.event.context.comparisonHtmlCacheable).toBe(true);
      expect(fixture.readStoredBriefing).toHaveBeenCalledTimes(1);
      expect(fixture.prefetchMeasurements).toHaveBeenCalledTimes(1);
    } finally {
      fixture.queryClient.clear();
    }
  });

  it('leaves a stored miss unhydrated and does not prefetch measurements', async () => {
    const fixture = createPrefetchFixture(missing);

    try {
      await runPrefetch(fixture);

      expect(fixture.queryClient.getQueryData(packageBriefingQueryKey(PACKAGE, FROM, TO))).toBeUndefined();
      expect(fixture.event.context.comparisonHtmlCacheable).toBeUndefined();
      expect(fixture.readStoredBriefing).toHaveBeenCalledTimes(1);
      expect(fixture.prefetchMeasurements).not.toHaveBeenCalled();
    } finally {
      fixture.queryClient.clear();
    }
  });

  it('leaves a cold evidence-input miss unhydrated without treating it as a stored D1 miss', async () => {
    const fixture = createPrefetchFixture(missing);
    const fetcher: H3Event$Fetch = vi.fn().mockResolvedValue(undefined);

    try {
      await prefetchStoredComparison({
        ...fixture,
        readStoredBriefing: (signal, deadlineAt) =>
          readStoredComparisonBriefing(fetcher, PACKAGE, FROM, TO, signal, deadlineAt),
        packageName: PACKAGE,
        from: FROM,
        to: TO,
      });

      expect(fixture.queryClient.getQueryData(packageBriefingQueryKey(PACKAGE, FROM, TO))).toBeUndefined();
      expect(fixture.event.context.comparisonHtmlCacheable).toBeUndefined();
      expect(fixture.prefetchMeasurements).not.toHaveBeenCalled();
    } finally {
      fixture.queryClient.clear();
    }
  });

  it('keeps the briefing visible but opts out when SSR measurements fail', async () => {
    const fixture = createPrefetchFixture(storedSuccess, false);

    try {
      await runPrefetch(fixture);

      expect(fixture.queryClient.getQueryData(packageBriefingQueryKey(PACKAGE, FROM, TO))).toMatchObject({
        briefing: storedSuccess.briefing,
      });
      expect(fixture.event.context.comparisonHtmlCacheable).toBeUndefined();
      expect(fixture.prefetchMeasurements).toHaveBeenCalledTimes(1);
    } finally {
      fixture.queryClient.clear();
    }
  });

  it('fails closed on stored-result read errors and identity mismatches', async () => {
    const readFailure = createPrefetchFixture(new Error('storage unavailable'));
    const wrongIdentity = createPrefetchFixture({ ...storedSuccess, to: '9.9.9' });
    const fixtures = [readFailure, wrongIdentity];

    try {
      for (const fixture of fixtures) await runPrefetch(fixture);

      for (const fixture of fixtures) {
        expect(fixture.queryClient.getQueryData(packageBriefingQueryKey(PACKAGE, FROM, TO))).toBeUndefined();
        expect(fixture.event.context.comparisonHtmlCacheable).toBeUndefined();
        expect(fixture.prefetchMeasurements).not.toHaveBeenCalled();
      }
    } finally {
      for (const fixture of fixtures) fixture.queryClient.clear();
    }
  });

  it.each([missing, new Error('storage unavailable'), { ...storedSuccess, to: '9.9.9' }])(
    'prefetches reviewed measurements independently of stored briefing availability: %j',
    async (stored) => {
      const fixture = createPrefetchFixture(stored);
      fixture.event.context.comparisonIndexable = true;

      try {
        await runPrefetch(fixture);

        expect(fixture.prefetchMeasurements).toHaveBeenCalledTimes(1);
        expect(fixture.queryClient.getQueryData(packageBriefingQueryKey(PACKAGE, FROM, TO))).toBeUndefined();
        expect(fixture.event.context.comparisonHtmlCacheable).toBeUndefined();
      } finally {
        fixture.queryClient.clear();
      }
    },
  );

  it('reuses the reviewed measurement prefetch for stored success and preserves cache eligibility', async () => {
    const fixture = createPrefetchFixture(storedSuccess);
    fixture.event.context.comparisonIndexable = true;

    try {
      await runPrefetch(fixture);

      expect(fixture.prefetchMeasurements).toHaveBeenCalledTimes(1);
      expect(fixture.event.context.comparisonHtmlCacheable).toBe(true);
    } finally {
      fixture.queryClient.clear();
    }
  });

  it('keeps stored notes visible when reviewed measurements reject without caching incomplete HTML', async () => {
    const fixture = createPrefetchFixture(storedSuccess);
    fixture.event.context.comparisonIndexable = true;
    fixture.prefetchMeasurements.mockRejectedValue(new Error('measurement unavailable'));

    try {
      await runPrefetch(fixture);

      expect(fixture.queryClient.getQueryData(packageBriefingQueryKey(PACKAGE, FROM, TO))).toMatchObject({
        briefing: storedSuccess.briefing,
      });
      expect(fixture.event.context.comparisonHtmlCacheable).toBeUndefined();
    } finally {
      fixture.queryClient.clear();
    }
  });
});
