import { Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import type { BriefingEvidence } from '#shared/comparison/briefing/briefing.defs';
import type {
  PackageEvidenceNamespace,
  PackageEvidenceResponse,
} from '#shared/comparison/evidence/packageEvidence.defs';

import {
  decodePackageEvidenceRequest,
  getBriefingEvidence,
  getPackageMeasurements,
  getPackageMetadata,
  getPackagePublicationTimes,
  PackageEvidenceClientError,
} from './evidenceClient';

const request = { packageName: 'minimist', from: '1.0.0', to: '2.0.0' };

const evidence: BriefingEvidence = {
  packageName: 'minimist',
  from: '1.0.0',
  to: '2.0.0',
  sources: [
    {
      number: 1,
      id: 'comparison.node',
      kind: 'fact',
      label: 'Computed Node engine declaration comparison',
      urls: ['https://registry.npmjs.org/minimist/1.0.0', 'https://registry.npmjs.org/minimist/2.0.0'],
      text: JSON.stringify({ changed: true, from: '>=18', to: '>=20' }),
    },
  ],
  gaps: [],
};

const response = (value: Schema.Json | BriefingEvidence, status = 200): PackageEvidenceResponse =>
  Response.json(value, { status });

const binding = (fetch: () => Promise<PackageEvidenceResponse>): PackageEvidenceNamespace => ({
  idFromName: () => ({}),
  get: () => ({ fetch: async () => await fetch() }),
});

const publication = {
  packageName: 'minimist',
  from: { version: '1.0.0', status: 'available', publishedAt: '2020-01-02T00:00:00.000Z' },
  to: { version: '2.0.0', status: 'unavailable' },
} as const;

describe('publication times boundary', () => {
  it('rejects non-exact and excess requests before binding selection', async () => {
    for (const invalid of [
      { ...request, from: 'v1.0.0' },
      { ...request, to: ' 2.0.0' },
      { ...request, extra: true },
    ]) {
      await expect(getPackagePublicationTimes(undefined, invalid)).rejects.toMatchObject({ reason: 'protocol' });
    }
  });

  it('accepts a partial response and equal or reversed identities', async () => {
    await expect(
      getPackagePublicationTimes(
        binding(async () => response(publication)),
        request,
      ),
    ).resolves.toEqual(publication);
    const reverse = { packageName: request.packageName, from: publication.to, to: publication.from };
    await expect(
      getPackagePublicationTimes(
        binding(async () => response(reverse)),
        { ...request, from: request.to, to: request.from },
      ),
    ).resolves.toEqual(reverse);
    const equal = { ...publication, to: publication.from };
    await expect(
      getPackagePublicationTimes(
        binding(async () => response(equal)),
        { ...request, to: request.from },
      ),
    ).resolves.toEqual(equal);
  });

  it.each([
    { ...publication, packageName: 'other' },
    { ...publication, from: { ...publication.from, version: '3.0.0' } },
    { ...publication, to: { ...publication.to, version: '3.0.0' } },
    { ...publication, from: { ...publication.from, publishedAt: 'not a date' } },
    { ...publication, from: { ...publication.from, publishedAt: '2020-01-02T00:00:00Z' } },
    { ...publication, publishedAtByVersion: {} },
    { ...publication, from: { ...publication.from, privateField: true } },
    { ...publication, to: { ...publication.to, publishedAt: '2020-01-02T00:00:00.000Z' } },
  ])('rejects malformed, extra, or mismatched private data', async (value) => {
    await expect(
      getPackagePublicationTimes(
        binding(async () => response(value)),
        request,
      ),
    ).rejects.toMatchObject({ reason: 'protocol' });
  });

  it('rejects declared and streamed bodies over 16 KiB and cancels them', async () => {
    let cancelled = 0;

    const oversized = (declared: boolean): PackageEvidenceResponse => ({
      ok: true,
      status: 200,
      headers: new Headers(declared ? { 'content-length': '16385' } : {}),
      body: {
        cancel: async () => {
          cancelled++;
        },
        getReader: () => ({
          read: async () => ({ done: false, value: new Uint8Array(16385) }),
          cancel: async () => {
            cancelled++;
          },
          releaseLock: () => {},
        }),
      },
    });

    for (const declared of [true, false]) {
      await expect(
        getPackagePublicationTimes(
          binding(async () => oversized(declared)),
          request,
        ),
      ).rejects.toMatchObject({ reason: 'protocol' });
    }

    expect(cancelled).toBe(2);
  });

  it('sanitizes transport and upstream failures', async () => {
    const failed = await getPackagePublicationTimes(
      binding(async () => {
        throw new Error('private marker');
      }),
      request,
    ).catch((cause: unknown) => cause);

    expect(failed).toMatchObject({ reason: 'transport', message: 'Package evidence service unavailable' });
    await expect(
      getPackagePublicationTimes(
        binding(async () => response({ error: 'private marker' }, 503)),
        request,
      ),
    ).rejects.toMatchObject({ reason: 'upstream', statusCode: 503, message: 'Package evidence service unavailable' });
  });

  it('releases after a failed read even when cancellation fails', async () => {
    let released = false;

    const broken: PackageEvidenceResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: {
        cancel: async () => {},
        getReader: () => ({
          read: async () => {
            throw new Error('read');
          },
          cancel: async () => {
            throw new Error('cancel');
          },
          releaseLock: () => {
            released = true;
          },
        }),
      },
    };

    await expect(
      getPackagePublicationTimes(
        binding(async () => broken),
        request,
      ),
    ).rejects.toMatchObject({ reason: 'transport' });
    expect(released).toBe(true);
  });

  it('keeps release failure precedence when read and cancellation fail', async () => {
    const broken: PackageEvidenceResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: {
        cancel: async () => {},
        getReader: () => ({
          read: async () => {
            throw new Error('read');
          },
          cancel: async () => {
            throw new Error('cancel');
          },
          releaseLock: () => {
            throw new Error('release');
          },
        }),
      },
    };

    await expect(
      getPackagePublicationTimes(
        binding(async () => broken),
        request,
      ),
    ).rejects.toMatchObject({ reason: 'transport', message: 'Package evidence service unavailable' });
  });
});

describe('package evidence client failures', () => {
  it('rejects invalid comparison input before selecting a missing binding', async () => {
    const invalid = { ...request, from: '' };

    expect(() => decodePackageEvidenceRequest(invalid)).toThrow(PackageEvidenceClientError);

    for (const getter of [getBriefingEvidence, getPackageMeasurements]) {
      const result = getter(undefined, invalid);

      expect(result).toBeInstanceOf(Promise);
      await expect(result).rejects.toMatchObject({ reason: 'protocol' });
    }
  });

  it('rejects invalid metadata input with its raw schema error before selecting a missing binding', async () => {
    const result = getPackageMetadata(undefined, 'invalid/package/name');

    expect(result).toBeInstanceOf(Promise);
    await expect(result).rejects.toBeInstanceOf(Schema.SchemaError);
  });

  it('distinguishes a missing binding from a malformed remote response', async () => {
    await expect(getBriefingEvidence(undefined, request)).rejects.toMatchObject({ reason: 'binding-unavailable' });
    await expect(
      getBriefingEvidence(
        binding(async () => response({})),
        request,
      ),
    ).rejects.toMatchObject({
      reason: 'protocol',
    });
  });

  it('distinguishes a binding transport failure from an upstream rejection', async () => {
    await expect(
      getBriefingEvidence(
        binding(async () => {
          throw new Error('private binding failed');
        }),
        request,
      ),
    ).rejects.toMatchObject({ reason: 'transport' });

    await expect(
      getBriefingEvidence(
        binding(async () => response({ error: 'private details' }, 429)),
        request,
      ),
    ).rejects.toMatchObject({ reason: 'upstream', statusCode: 429 });
  });

  it('classifies response-stream failures as transport for bounded and unbounded payloads', async () => {
    const responseWithBrokenBody: PackageEvidenceResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: {
        cancel: async () => {},
        getReader: () => ({
          read: async () => {
            throw new Error('response stream failed');
          },
          cancel: async () => {},
          releaseLock: () => {},
        }),
      },
    };

    const bindingWithBrokenBody = binding(async () => responseWithBrokenBody);

    await expect(getBriefingEvidence(bindingWithBrokenBody, request)).rejects.toMatchObject({ reason: 'transport' });
    await expect(getPackageMeasurements(bindingWithBrokenBody, request)).rejects.toMatchObject({ reason: 'transport' });
  });

  it('classifies malformed JSON as a protocol failure', async () => {
    await expect(
      getBriefingEvidence(
        binding(async () => new Response('{')),
        request,
      ),
    ).rejects.toMatchObject({
      reason: 'protocol',
    });
    await expect(
      getPackageMeasurements(
        binding(async () => new Response('{')),
        request,
      ),
    ).rejects.toMatchObject({
      reason: 'protocol',
    });
  });

  it.each([
    { name: 'measurements', read: (namespace: PackageEvidenceNamespace) => getPackageMeasurements(namespace, request) },
    { name: 'briefing', read: (namespace: PackageEvidenceNamespace) => getBriefingEvidence(namespace, request) },
    {
      name: 'metadata',
      read: (namespace: PackageEvidenceNamespace) => getPackageMetadata(namespace, request.packageName),
    },
  ])('creates independent protocol errors for separate $name decodes', async ({ read }) => {
    const namespace = binding(async () => new Response('{'));
    const first = await read(namespace).catch((cause: unknown) => cause);
    const second = await read(namespace).catch((cause: unknown) => cause);

    expect(first).toBeInstanceOf(PackageEvidenceClientError);
    expect(second).toMatchObject({ reason: 'protocol' });
    expect(first).not.toBe(second);
  });

  it('preserves a lock-release failure over a read failure and failed best-effort cancellation', async () => {
    const releaseFailure = new PackageEvidenceClientError('upstream', 418);

    const brokenResponse: PackageEvidenceResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: {
        cancel: async () => {},
        getReader: () => ({
          read: async () => {
            throw new Error('read failed');
          },
          cancel: async () => {
            throw new Error('cancel failed');
          },
          releaseLock: () => {
            throw releaseFailure;
          },
        }),
      },
    };

    await expect(
      getPackageMeasurements(
        binding(async () => brokenResponse),
        request,
      ),
    ).rejects.toBe(releaseFailure);
  });

  it('rejects a structurally incomplete measurements envelope as a protocol failure', async () => {
    await expect(
      getPackageMeasurements(
        binding(async () =>
          response({
            packageName: 'minimist',
            comparison: {},
            from: { version: '1.0.0', tarball: {} },
            to: { version: '2.0.0', tarball: {} },
          }),
        ),
        request,
      ),
    ).rejects.toMatchObject({ reason: 'protocol' });
  });

  it('returns validated evidence unchanged on a successful response', async () => {
    await expect(
      getBriefingEvidence(
        binding(async () => response(evidence)),
        request,
      ),
    ).resolves.toEqual(evidence);
  });
});
