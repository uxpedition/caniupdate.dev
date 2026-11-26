import { Effect } from 'effect';
import { HttpClient, HttpClientResponse } from 'effect/http';
import { TestClock } from 'effect/testing';
import { describe, expect, it, vi } from 'vitest';

import { JsonConsoleLoggerLayer } from '../../../shared/telemetry/logging';
import { bundlephobiaSizeUrl } from '../../httpDependencies/bundlephobia/client';
import { getPackageBundleSize } from './bundleSize';

const measurements = {
  '1.0.0': { name: 'widget', version: '1.0.0', size: 100, gzip: 50 },
  '2.0.0': { name: 'widget', version: '2.0.0', size: 250, gzip: 90 },
};

const isFixtureVersion = (version: string): version is keyof typeof measurements =>
  Object.hasOwn(measurements, version);

const measurementFor = (version: string) => {
  if (!isFixtureVersion(version)) throw new Error(`No fixture measurement for ${version}`);

  return measurements[version];
};

const measure = (respond: (version: string) => { status: number; body: unknown }) => {
  const client = HttpClient.make((request) => {
    const requested = decodeURIComponent(new URL(request.url).searchParams.get('package') ?? '');
    const { status, body } = respond(requested.slice(requested.indexOf('@') + 1));

    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body, { status })));
  });

  return getPackageBundleSize('widget', '1.0.0', '2.0.0').pipe(Effect.provideService(HttpClient.HttpClient, client));
};

const load = (respond: Parameters<typeof measure>[0]) => Effect.runPromise(measure(respond));

describe('getPackageBundleSize', () => {
  it('reports the measurement of each requested version', async () => {
    expect(await load((version) => ({ status: 200, body: measurementFor(version) }))).toMatchObject({
      from: { status: 'available', name: 'widget', version: '1.0.0', size: 100, gzip: 50 },
      to: { status: 'available', name: 'widget', version: '2.0.0', size: 250, gzip: 90 },
    });
  });

  it('timestamps both successful measurements using the current Effect clock', async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(946684800123);

        return yield* measure((version) => ({ status: 200, body: measurementFor(version) }));
      }).pipe(Effect.provide(TestClock.layer())),
    );

    expect(result).toMatchObject({
      from: { status: 'available', retrievedAt: '2000-01-01T00:00:00.123Z' },
      to: { status: 'available', retrievedAt: '2000-01-01T00:00:00.123Z' },
    });
  });

  it.each([
    { label: 'a failed build', status: 503, body: { message: 'Build unavailable' } },
    {
      label: 'a measurement for another version',
      status: 200,
      body: { name: 'widget', version: '9.0.0', size: 100, gzip: 50 },
    },
  ])('reports unavailable evidence for $label without affecting the other version', async ({ status, body }) => {
    const result = await load((version) =>
      version === '1.0.0' ? { status, body } : { status: 200, body: measurements['2.0.0'] },
    );

    expect(result).toMatchObject({
      from: {
        provider: 'bundlephobia',
        url: bundlephobiaSizeUrl('widget', '1.0.0'),
        status: 'unavailable',
        size: null,
        gzip: null,
      },
      to: { provider: 'bundlephobia', url: bundlephobiaSizeUrl('widget', '2.0.0'), status: 'available', size: 250 },
    });
  });

  it('distinguishes a provider rate limit from malformed evidence without logging the body', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const result = await Effect.runPromise(
        measure((version) => ({
          status: version === '1.0.0' ? 429 : 200,
          body: { message: 'PRIVATE_BUNDLE_RESPONSE' },
        })).pipe(Effect.provide(JsonConsoleLoggerLayer)),
      );

      expect(result).toMatchObject({ from: { status: 'unavailable' }, to: { status: 'unavailable' } });

      const lines = log.mock.calls.map(([line]) => String(line)).join('\n');

      expect(lines).toContain('"message":"evidence.provider.completed"');
      expect(lines).toContain('"providerStatus":"429"');
      expect(lines).toContain('"reason":"invalid-response"');
      expect(lines).toMatch(/"durationMs":"\d+"/);
      expect(lines).toMatch(/"traceId":"[0-9a-f]{32}"/);
      expect(lines).not.toContain('PRIVATE_BUNDLE_RESPONSE');
    } finally {
      log.mockRestore();
    }
  });
});
