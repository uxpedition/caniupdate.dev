import { Effect, Fiber, Schema } from 'effect';
import { FetchHttpClient } from 'effect/http';
import { TestClock } from 'effect/testing';
import { describe, expect, it, vi } from 'vitest';

import { PackagePublicationTimesIndexSchema } from '../../../shared/comparison/package/publicationTimes.defs';
import { getPackagePublicationTimes } from './publicationTimes';

const name = '@scope/pkg';

const doc = (time?: Record<string, string>) => ({
  name,
  versions: { '1.0.0': {}, '2.0.0': {}, '3.0.0-rc.1+abc': {} },
  time,
});

const run = (fetch: typeof globalThis.fetch) =>
  Effect.runPromise(getPackagePublicationTimes(name).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)));

describe('npm publication times', () => {
  it('keeps real valid timestamps independently and ignores registry bookkeeping', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      expect(input).toBe('https://registry.npmjs.org/%40scope%2Fpkg');
      expect(new Headers(init?.headers).get('accept')).toBe('application/json');
      expect(init?.redirect).toBe('manual');
      expect(init?.credentials).toBe('omit');
      expect(new Headers(init?.headers).has('traceparent')).toBe(false);

      return Response.json(
        doc({
          created: '2020-01-01T00:00:00Z',
          modified: '2020-01-01T00:00:00Z',
          '1.0.0': '2021-01-01T01:00:00+01:00',
          '2.0.0': 'invalid',
          '3.0.0-rc.1+abc': '2022-01-01T00:00:00Z',
          '4.0.0': '2023-01-01T00:00:00Z',
        }),
      );
    });

    expect(await run(fetch)).toEqual({
      packageName: name,
      status: 'partial',
      publishedAtByVersion: { '1.0.0': '2021-01-01T00:00:00.000Z', '3.0.0-rc.1+abc': '2022-01-01T00:00:00.000Z' },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('treats a missing time map and an empty version set as unavailable', async () => {
    expect(await run(async () => Response.json(doc()))).toMatchObject({
      status: 'unavailable',
      publishedAtByVersion: {},
    });
    expect(
      await run(async () => Response.json({ name, versions: {}, time: { created: '2020-01-01T00:00:00Z' } })),
    ).toMatchObject({ status: 'unavailable' });
  });

  it('rejects impossible status and timestamp combinations at the index boundary', () => {
    const isIndex = Schema.is(PackagePublicationTimesIndexSchema);
    const date = '2020-01-01T00:00:00.000Z';

    expect(isIndex({ packageName: name, status: 'available', publishedAtByVersion: {} })).toBe(false);
    expect(isIndex({ packageName: name, status: 'partial', publishedAtByVersion: {} })).toBe(false);
    expect(isIndex({ packageName: name, status: 'unavailable', publishedAtByVersion: { '1.0.0': date } })).toBe(false);
    expect(isIndex({ packageName: name, status: 'partial', publishedAtByVersion: { '1.0.0': date } })).toBe(true);
  });

  it('rejects impossible calendar dates while preserving valid other releases', async () => {
    const index = await run(async () =>
      Response.json(doc({ '1.0.0': '2021-02-29T00:00:00Z', '2.0.0': '2020-02-29T00:00:00Z' })),
    );

    expect(index).toEqual({
      packageName: name,
      status: 'partial',
      publishedAtByVersion: { '2.0.0': '2020-02-29T00:00:00.000Z' },
    });
  });

  it('rejects malformed or mismatched documents and redirects', async () => {
    for (const response of [
      new Response('{'),
      Response.json({ name, versions: [] }),
      Response.json({ ...doc(), name: 'other' }),
      new Response(null, { status: 302 }),
    ]) {
      await expect(run(async () => response)).rejects.toBeDefined();
    }
  });

  it('enforces both declared and streamed byte limits and cancels the body', async () => {
    let cancelled = 0;

    const body = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(8 * 1024 * 1024));
          controller.enqueue(new Uint8Array(1));
        },
        cancel() {
          cancelled++;
        },
      });

    await expect(
      run(async () => new Response(body(), { headers: { 'content-length': String(8 * 1024 * 1024 + 1) } })),
    ).rejects.toMatchObject({ reason: 'size' });
    await expect(run(async () => new Response(body()))).rejects.toMatchObject({ reason: 'size' });
    expect(cancelled).toBe(2);
  });

  it('interrupts and cancels an unfinished response when the deadline expires', async () => {
    let cancelled = false;
    const { promise: entered, resolve } = Promise.withResolvers<void>();

    const fetch: typeof globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          pull() {
            resolve();
          },
          cancel() {
            cancelled = true;
          },
        }),
      );

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          getPackagePublicationTimes(name).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)),
        );

        yield* Effect.promise(() => entered);
        yield* TestClock.adjust('10 seconds');

        return yield* Fiber.await(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    expect(outcome._tag).toBe('Failure');
    expect(cancelled).toBe(true);
  });

  it('cancels a locked response when its caller interrupts', async () => {
    let cancelled = false;
    const { promise: entered, resolve } = Promise.withResolvers<void>();

    const fetch: typeof globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          pull() {
            resolve();
          },
          cancel() {
            cancelled = true;
          },
        }),
      );

    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          getPackagePublicationTimes(name).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)),
        );

        yield* Effect.promise(() => entered);
        yield* Fiber.interrupt(fiber);
      }),
    );
    expect(cancelled).toBe(true);
  });
});
