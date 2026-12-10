import { Effect, Fiber, Option } from 'effect';
import { FetchHttpClient } from 'effect/http';
import { TestClock } from 'effect/testing';
import { describe, expect, it, vi } from 'vitest';

import { getReleasePublishedAt } from './publicationTimes';

const name = '@scope/pkg';

const version = '3.0.0-rc.1+abc';

const versionKey = { system: 'NPM', name, version };

const publishedAt = '2020-02-29T01:00:00+01:00';

const lookup = (fetch: typeof globalThis.fetch) =>
  getReleasePublishedAt(name, version).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));

const run = (fetch: typeof globalThis.fetch) => Effect.runPromise(lookup(fetch));

describe('deps.dev publication times', () => {
  it('encodes the package and exact release once and normalizes the authority timestamp to UTC', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      expect(input).toBe('https://api.deps.dev/v3/systems/npm/packages/%40scope%2Fpkg/versions/3.0.0-rc.1%2Babc');
      expect(Object.fromEntries(new Headers(init?.headers))).toEqual({ accept: 'application/json' });
      expect(init?.redirect).toBe('manual');
      expect(init?.credentials).toBe('omit');

      return Response.json({ versionKey, publishedAt, unusedProviderField: true });
    });

    expect(await run(fetch)).toEqual(Option.some('2020-02-29T00:00:00.000Z'));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('treats a 404 or omitted date as missing without using registry bookkeeping', async () => {
    expect(await run(async () => new Response('not JSON', { status: 404 }))).toEqual(Option.none());
    expect(await run(async () => Response.json({ versionKey, modified: publishedAt }))).toEqual(Option.none());
  });

  it.each([
    ['invalid JSON', () => new Response('{'), 'decode'],
    ['missing identity', () => Response.json({ publishedAt }), 'decode'],
    ['wrong package', () => Response.json({ versionKey: { ...versionKey, name: 'other' }, publishedAt }), 'identity'],
    [
      'wrong version',
      () => Response.json({ versionKey: { ...versionKey, version: '2.0.0' }, publishedAt }),
      'identity',
    ],
    ['wrong ecosystem', () => Response.json({ versionKey: { ...versionKey, system: 'PYPI' }, publishedAt }), 'decode'],
    ['impossible date', () => Response.json({ versionKey, publishedAt: '2021-02-29T00:00:00Z' }), 'decode'],
    ['date without timezone', () => Response.json({ versionKey, publishedAt: '2020-02-29T00:00:00' }), 'decode'],
    ['redirect', () => new Response(null, { status: 302 }), 'transport'],
    ['rate limiting', () => new Response(null, { status: 429 }), 'transport'],
    ['server error', () => new Response(null, { status: 503 }), 'transport'],
  ])('does not turn %s into a cacheable miss', async (_, response, reason) => {
    await expect(run(async () => response())).rejects.toMatchObject({ reason });
  });

  it('enforces declared and streamed byte limits, cancelling both bodies', async () => {
    let cancelled = 0;

    const body = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(64 * 1024));
          controller.enqueue(new Uint8Array(1));
        },
        cancel() {
          cancelled++;
        },
      });

    await expect(
      run(async () => new Response(body(), { headers: { 'content-length': String(64 * 1024 + 1) } })),
    ).rejects.toMatchObject({ reason: 'size' });
    await expect(run(async () => new Response(body()))).rejects.toMatchObject({ reason: 'size' });
    expect(cancelled).toBe(2);
  });

  it.each(['deadline', 'caller interruption'])(
    'cancels the unfinished body and releases its lock on %s',
    async (when) => {
      let cancelled = false;
      const { promise: entered, resolve } = Promise.withResolvers<void>();

      const body = new ReadableStream<Uint8Array>(
        {
          pull() {
            resolve();
          },
          cancel() {
            cancelled = true;
          },
        },
        // Signal only when the provider reads, not when the stream prefetches.
        { highWaterMark: 0 },
      );

      const outcome = await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(lookup(async () => new Response(body)));
          yield* Effect.promise(() => entered);

          if (when === 'deadline') yield* TestClock.adjust('10 seconds');
          else yield* Fiber.interrupt(fiber);

          return yield* Fiber.await(fiber);
        }).pipe(Effect.provide(TestClock.layer())),
      );

      expect(outcome._tag).toBe('Failure');
      expect(cancelled).toBe(true);
      expect(body.locked).toBe(false);
    },
  );
});
